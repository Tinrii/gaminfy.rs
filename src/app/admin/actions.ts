"use server";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { refresh, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { CATALOG_TAG } from "@/lib/catalog";
import { db, schema } from "@/lib/db";
import { CONTACT_FIELD_KEYS, formatCodeFields, parseCodeFieldLabels } from "@/lib/format";
import { fillMissingCodes, notifyDelivered } from "@/lib/orders";
import { putPublicObject } from "@/lib/storage";
import sharp from "sharp";

const {
  products,
  productVariants,
  productFaqs,
  productCodes,
  categories,
  subcategories,
  orders,
  orderItems,
  contactMessages,
  coupons,
} = schema;

export type AdminState = { ok?: boolean; error?: string; message?: string };

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 110);

const isDuplicate = (err: unknown) =>
  typeof err === "object" && err !== null && "cause" in err && (err.cause as { code?: string })?.code === "ER_DUP_ENTRY";

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) =>
  text(max).transform((v) => v || null);
const imagePath = z
  .string()
  .trim()
  .max(512)
  .refine((v) => v === "" || v.startsWith("/") || /^https:\/\//.test(v), "Image must be a /path or an https:// URL.")
  .transform((v) => v || null);

const optionalPrice = (label: string) =>
  z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : Number(v)))
    .refine((v) => v === null || (Number.isFinite(v) && v > 0 && v <= 10_000_000), `${label} must be a positive number or empty.`);
const optionalStock = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : Number(v)))
  .refine((v) => v === null || (Number.isInteger(v) && v >= 0), "Stock must be a whole number or empty.");

const variantSchema = z.object({
  id: z.coerce.number().int().positive().nullable(),
  name: text(120).min(1, "Every option needs a Serbian name."),
  nameEn: optionalText(120),
  price: z.coerce.number().positive("Every option needs a price greater than 0.").max(10_000_000),
  officialPrice: optionalPrice("An option's official price"),
  manualStock: optionalStock,
});

/** The options editor posts parallel arrays; fully empty rows are ignored. */
function parseVariants(formData: FormData) {
  const col = (name: string) => formData.getAll(name).map((v) => String(v));
  const [ids, names, namesEn, prices, officials, stocks] = [
    col("variantId"),
    col("variantName"),
    col("variantNameEn"),
    col("variantPrice"),
    col("variantOfficialPrice"),
    col("variantStock"),
  ];
  const rows = names
    .map((name, i) => ({
      id: ids[i] || null,
      name,
      nameEn: namesEn[i] ?? "",
      price: prices[i] ?? "",
      officialPrice: officials[i] ?? "",
      manualStock: stocks[i] ?? "",
    }))
    .filter((r) => [r.name, r.nameEn, r.price, r.officialPrice, r.manualStock].some((v) => v.trim() !== ""));
  return z.array(variantSchema).max(30, "Up to 30 options per product.").safeParse(rows);
}

const faqSchema = z.object({
  question: text(255).min(1, "Every FAQ needs a Serbian question."),
  questionEn: optionalText(255),
  answer: text(5000).min(1, "Every FAQ needs a Serbian answer."),
  answerEn: optionalText(5000),
});

/** The FAQ editor posts parallel arrays; fully empty rows are ignored. */
function parseFaqs(formData: FormData) {
  const col = (name: string) => formData.getAll(name).map((v) => String(v));
  const [questions, questionsEn, answers, answersEn] = [
    col("faqQuestion"),
    col("faqQuestionEn"),
    col("faqAnswer"),
    col("faqAnswerEn"),
  ];
  const rows = questions
    .map((question, i) => ({
      question,
      questionEn: questionsEn[i] ?? "",
      answer: answers[i] ?? "",
      answerEn: answersEn[i] ?? "",
    }))
    .filter((r) => [r.question, r.questionEn, r.answer, r.answerEn].some((v) => v.trim() !== ""));
  return z.array(faqSchema).max(30, "Up to 30 questions per product.").safeParse(rows);
}

type Tx = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0];

/**
 * Makes the product's active options match the form: updates kept ones, inserts new
 * ones, and removes the rest — or only switches them off if orders or codes use them.
 */
async function syncVariants(
  tx: Tx,
  productId: number,
  rows: z.infer<typeof variantSchema>[],
  deliveryType: "automatic" | "manual",
) {
  const existing = await tx
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(and(eq(productVariants.productId, productId), eq(productVariants.isActive, true)));
  const existingIds = new Set(existing.map((e) => e.id));

  for (const [sortOrder, row] of rows.entries()) {
    const values = {
      name: row.name,
      nameEn: row.nameEn,
      priceMinor: Math.round(row.price * 100),
      officialPriceMinor: row.officialPrice === null ? null : Math.round(row.officialPrice * 100),
      manualStock: deliveryType === "manual" ? row.manualStock : null,
      sortOrder,
    };
    // productId in the WHERE so a forged id can't edit another product's option.
    if (row.id && existingIds.has(row.id)) {
      await tx
        .update(productVariants)
        .set(values)
        .where(and(eq(productVariants.id, row.id), eq(productVariants.productId, productId)));
    } else {
      await tx.insert(productVariants).values({ ...values, productId });
    }
  }

  const kept = new Set(rows.map((r) => r.id));
  for (const { id } of existing.filter((e) => !kept.has(e.id))) {
    const [[used], [codes]] = await Promise.all([
      tx.select({ n: sql<number>`count(*)` }).from(orderItems).where(eq(orderItems.variantId, id)),
      tx.select({ n: sql<number>`count(*)` }).from(productCodes).where(eq(productCodes.variantId, id)),
    ]);
    if (Number(used.n) > 0 || Number(codes.n) > 0) {
      await tx.update(productVariants).set({ isActive: false }).where(eq(productVariants.id, id));
    } else {
      await tx.delete(productVariants).where(eq(productVariants.id, id));
    }
  }
}

const productSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  name: text(200).min(2, "Serbian name is required."),
  nameEn: optionalText(200),
  slug: text(120),
  categoryId: z.coerce.number().int().positive("Pick a category."),
  subcategoryId: z.coerce.number().int().positive().nullable(),
  price: z.coerce.number().positive("Price must be greater than 0.").max(10_000_000),
  officialPrice: optionalPrice("Official price"),
  currency: z.string().trim().length(3).toUpperCase().default("RSD"),
  deliveryType: z.enum(["automatic", "manual"]),
  description: optionalText(5000),
  descriptionEn: optionalText(5000),
  instructions: optionalText(5000),
  instructionsEn: optionalText(5000),
  imageUrl: imagePath,
  warranty: optionalText(120),
  warrantyEn: optionalText(120),
  optionsLabel: optionalText(80),
  optionsLabelEn: optionalText(80),
  manualStock: optionalStock,
  sortOrder: z.coerce.number().int().default(0),
  isActive: z.boolean(),
  contactFields: z.array(z.enum(CONTACT_FIELD_KEYS)),
});

export async function saveProduct(_prev: AdminState, formData: FormData): Promise<AdminState> {
  await requireAdmin();

  const variants = parseVariants(formData);
  if (!variants.success) return { error: variants.error.issues[0]?.message ?? "Check the options." };
  const faqs = parseFaqs(formData);
  if (!faqs.success) return { error: faqs.error.issues[0]?.message ?? "Check the FAQ." };
  const codeFields = formData
    .getAll("codeField")
    .map((f) => String(f).trim())
    .filter(Boolean);
  if (codeFields.some((f) => f.includes(":") || f.length > 60)) {
    return { error: "Code field names can't contain a colon (max 60 characters)." };
  }
  if (new Set(codeFields.map((f) => f.toLowerCase())).size !== codeFields.length) {
    return { error: "Code field names must be different." };
  }
  if (codeFields.length > 20) return { error: "At most 20 code fields." };
  // With options, the product's own price mirrors the cheapest one, so listings, sorting
  // and price filters show "from" that price.
  const cheapest = variants.data.reduce<(typeof variants.data)[number] | null>(
    (min, v) => (min === null || v.price < min.price ? v : min),
    null,
  );

  const parsed = productSchema.safeParse({
    id: formData.get("id") || undefined,
    name: formData.get("name"),
    nameEn: formData.get("nameEn") ?? "",
    slug: formData.get("slug") ?? "",
    categoryId: formData.get("categoryId"),
    subcategoryId: formData.get("subcategoryId") || null,
    price: cheapest ? cheapest.price : formData.get("price"),
    officialPrice: cheapest ? String(cheapest.officialPrice ?? "") : (formData.get("officialPrice") ?? ""),
    currency: formData.get("currency") || "RSD",
    deliveryType: formData.get("deliveryType"),
    description: formData.get("description") ?? "",
    descriptionEn: formData.get("descriptionEn") ?? "",
    instructions: formData.get("instructions") ?? "",
    instructionsEn: formData.get("instructionsEn") ?? "",
    imageUrl: formData.get("imageUrl") ?? "",
    warranty: formData.get("warranty") ?? "",
    warrantyEn: formData.get("warrantyEn") ?? "",
    // The picker heading only exists while the product has options.
    optionsLabel: cheapest ? (formData.get("optionsLabel") ?? "") : "",
    optionsLabelEn: cheapest ? (formData.get("optionsLabelEn") ?? "") : "",
    manualStock: formData.get("manualStock") ?? "",
    sortOrder: formData.get("sortOrder") || 0,
    isActive: formData.get("isActive") === "on",
    contactFields: formData.getAll("contactFields"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };

  const { id, price, officialPrice, contactFields, slug, ...data } = parsed.data;
  if (data.subcategoryId) {
    const [sub] = await db()
      .select({ categoryId: subcategories.categoryId })
      .from(subcategories)
      .where(eq(subcategories.id, data.subcategoryId));
    if (sub?.categoryId !== data.categoryId) return { error: "That subcategory belongs to a different category." };
  }
  const values = {
    ...data,
    slug: slugify(slug || data.nameEn || data.name),
    priceMinor: Math.round(price * 100),
    officialPriceMinor: officialPrice === null ? null : Math.round(officialPrice * 100),
    requiredContactFields: data.deliveryType === "manual" && contactFields.length ? contactFields.join(",") : null,
    // Accounts (several fields per code) only apply to automatic delivery.
    codeFields: data.deliveryType === "automatic" && codeFields.length ? codeFields.join("\n") : null,
    // With options, stock lives on each option.
    manualStock: data.deliveryType === "manual" && !cheapest ? data.manualStock : null,
  };

  let productId = id;
  try {
    productId = await db().transaction(async (tx) => {
      let pid = id;
      if (pid) {
        await tx.update(products).set(values).where(eq(products.id, pid));
      } else {
        const [res] = await tx.insert(products).values(values);
        pid = res.insertId;
      }
      await syncVariants(tx, pid, variants.data, data.deliveryType);
      // Nothing references FAQ rows, so they are simply replaced in form order.
      await tx.delete(productFaqs).where(eq(productFaqs.productId, pid));
      if (faqs.data.length) {
        await tx.insert(productFaqs).values(faqs.data.map((f, sortOrder) => ({ ...f, productId: pid, sortOrder })));
      }
      return pid;
    });
  } catch (err) {
    if (isDuplicate(err)) return { error: "Another product already uses that slug." };
    throw err;
  }

  updateTag(CATALOG_TAG);
  if (!id) redirect(`/admin/products/${productId}?created=1`);
  refresh();
  return { ok: true, message: "Product saved." };
}

export async function updateProductPrice(_prev: AdminState, formData: FormData): Promise<AdminState> {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const price = Number(formData.get("price"));
  if (!Number.isInteger(id) || !Number.isFinite(price) || price <= 0 || price > 10_000_000) {
    return { error: "Enter a valid price." };
  }
  const [withOptions] = await db()
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(and(eq(productVariants.productId, id), eq(productVariants.isActive, true)))
    .limit(1);
  if (withOptions) return { error: "This product has options — set their prices on the product page." };
  await db().update(products).set({ priceMinor: Math.round(price * 100) }).where(eq(products.id, id));
  updateTag(CATALOG_TAG);
  refresh();
  return { ok: true, message: "Price updated." };
}

export async function toggleProductActive(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  await db()
    .update(products)
    .set({ isActive: sql`not ${products.isActive}` })
    .where(eq(products.id, id));
  updateTag(CATALOG_TAG);
  refresh();
}

export async function deleteProduct(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  if (!Number.isInteger(id)) return;

  const [{ n }] = await db()
    .select({ n: sql<number>`count(*)` })
    .from(orderItems)
    .where(eq(orderItems.productId, id));

  if (Number(n) > 0) {
    // Keep history intact: products with orders are hidden, not deleted.
    await db().update(products).set({ isActive: false }).where(eq(products.id, id));
  } else {
    await db().transaction(async (tx) => {
      await tx.delete(productCodes).where(eq(productCodes.productId, id));
      await tx.delete(productVariants).where(eq(productVariants.productId, id));
      await tx.delete(productFaqs).where(eq(productFaqs.productId, id));

      await tx.delete(products).where(eq(products.id, id));
    });
  }
  updateTag(CATALOG_TAG);
  redirect("/admin/products");
}

export async function addCodes(_prev: AdminState, formData: FormData): Promise<AdminState> {
  await requireAdmin();
  const productId = Number(formData.get("productId"));
  if (!Number.isInteger(productId)) return { error: "Unknown product." };
  const [product] = await db()
    .select({ codeFields: products.codeFields })
    .from(products)
    .where(eq(products.id, productId));
  if (!product) return { error: "Unknown product." };

  // Account products post one input per field per account ("field-0", "field-1", …) and
  // each account is stored as "Label: value" lines. Others paste one code per line.
  const labels = parseCodeFieldLabels(product.codeFields);
  if (String(formData.get("codeFields") ?? "") !== labels.join("\n")) {
    return { error: "The product's code fields changed — refresh the page and try again." };
  }
  let lines: string[];
  if (labels.length) {
    const columns = labels.map((_, i) => formData.getAll(`field-${i}`).map(String));
    const accounts = Math.max(...columns.map((c) => c.length));
    lines = Array.from({ length: accounts }, (_, a) =>
      formatCodeFields(
        labels,
        columns.map((c) => c[a] ?? ""),
      ),
    ).filter(Boolean);
  } else {
    lines = String(formData.get("codes") ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }
  const unique = [...new Set(lines)];
  if (unique.length === 0) {
    return { error: labels.length ? "Fill in at least one account." : "Paste at least one code (one per line)." };
  }
  if (unique.some((c) => c.length > 4000)) return { error: "One of the codes is too long." };

  // Products with options take codes per option, so each buyer gets a key for what they chose.
  const options = await db()
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(and(eq(productVariants.productId, productId), eq(productVariants.isActive, true)));
  const variantId = Number(formData.get("variantId")) || null;
  if (options.length && !options.some((o) => o.id === variantId)) return { error: "Pick which option these codes are for." };
  if (!options.length && variantId) return { error: "This product has no options — refresh the page." };

  const existing = await db()
    .select({ code: productCodes.code })
    .from(productCodes)
    .where(and(eq(productCodes.productId, productId), inArray(productCodes.code, unique)));
  const known = new Set(existing.map((e) => e.code));
  const fresh = unique.filter((c) => !known.has(c));

  if (fresh.length) await db().insert(productCodes).values(fresh.map((code) => ({ productId, variantId, code })));


  updateTag(CATALOG_TAG);
  refresh();
  const skipped = lines.length - fresh.length;
  return {
    ok: true,
    message: `Added ${fresh.length} code${fresh.length === 1 ? "" : "s"}${skipped ? ` (${skipped} duplicate${skipped === 1 ? "" : "s"} skipped)` : ""}.`,
  };
}

export async function deleteCode(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  // Assigned codes are part of an order's history and can't be removed.
  await db().delete(productCodes).where(and(eq(productCodes.id, id), isNull(productCodes.orderId)));
  updateTag(CATALOG_TAG);
  refresh();
}

const ADMIN_STATUSES = ["paid", "processing", "delivered", "cancelled", "refunded"] as const;

export async function updateOrderStatus(_prev: AdminState, formData: FormData): Promise<AdminState> {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const status = z.enum(ADMIN_STATUSES).safeParse(formData.get("status"));
  if (!Number.isInteger(id) || !status.success) return { error: "Invalid status." };

  const [order] = await db().select().from(orders).where(eq(orders.id, id));
  if (!order) return { error: "Order not found." };
  if (order.status === status.data) return { ok: true, message: "No change." };
  if (order.status === "pending" && status.data !== "cancelled") {
    return { error: "Unpaid orders can only be cancelled — payment status comes from Stripe." };
  }

  await db()
    .update(orders)
    .set({ status: status.data, deliveredAt: status.data === "delivered" ? new Date() : order.deliveredAt })
    .where(eq(orders.id, id));

  // The customer is only told "delivered" once an admin actually marks it so.
  if (status.data === "delivered") await notifyDelivered(id);

  refresh();
  return { ok: true, message: status.data === "delivered" ? "Marked delivered — customer notified." : "Status updated." };
}

/** For paid orders that came in while a product was out of codes. */
export async function assignCodeToOrder(_prev: AdminState, formData: FormData): Promise<AdminState> {
  await requireAdmin();
  const id = Number(formData.get("id"));
  if (!Number.isInteger(id)) return { error: "Invalid order." };

  const result = await fillMissingCodes(id);
  if (result === "bad-status") return { error: "Only paid orders can receive codes." };

  updateTag(CATALOG_TAG);
  refresh();
  const [order] = await db().select({ status: orders.status }).from(orders).where(eq(orders.id, id));
  if (order?.status === "delivered") {
    await notifyDelivered(id);
    return { ok: true, message: "All codes assigned and emailed to the customer." };
  }
  if (result === "partial") return { error: "Still missing codes — add more codes to the product(s) first." };
  return { ok: true, message: "Codes assigned. Manual items still need to be delivered." };
}

const categorySchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  name: text(120).min(2, "Name is required."),
  nameEn: optionalText(120),
  slug: text(80),
  description: optionalText(255),
  descriptionEn: optionalText(255),
  imageUrl: imagePath,
  thumbUrl: imagePath,
  sortOrder: z.coerce.number().int().default(0),
  isActive: z.boolean(),
});

export async function saveCategory(_prev: AdminState, formData: FormData): Promise<AdminState> {
  await requireAdmin();
  const parsed = categorySchema.safeParse({
    id: formData.get("id") || undefined,
    name: formData.get("name"),
    nameEn: formData.get("nameEn") ?? "",
    slug: formData.get("slug") ?? "",
    description: formData.get("description") ?? "",
    descriptionEn: formData.get("descriptionEn") ?? "",
    imageUrl: formData.get("imageUrl") ?? "",
    thumbUrl: formData.get("thumbUrl") ?? "",
    sortOrder: formData.get("sortOrder") || 0,
    isActive: formData.get("isActive") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };

  const { id, slug, ...data } = parsed.data;
  const values = { ...data, slug: slugify(slug || data.name) };
  try {
    if (id) await db().update(categories).set(values).where(eq(categories.id, id));
    else await db().insert(categories).values(values);
  } catch (err) {
    if (isDuplicate(err)) return { error: "Another category already uses that slug." };
    throw err;
  }
  updateTag(CATALOG_TAG);
  refresh();
  return { ok: true, message: id ? "Category saved." : "Category created." };
}

export async function deleteCategory(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const [{ n }] = await db()
    .select({ n: sql<number>`count(*)` })
    .from(products)
    .where(eq(products.categoryId, id));
  // Categories with products are only hidden, so product history stays intact.
  if (Number(n) > 0) await db().update(categories).set({ isActive: false }).where(eq(categories.id, id));
  else await db().delete(categories).where(eq(categories.id, id));
  updateTag(CATALOG_TAG);
  refresh();
}

const subcategorySchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  categoryId: z.coerce.number().int().positive(),
  name: text(120).min(2, "Serbian name is required."),
  nameEn: optionalText(120),
  slug: text(80),
  imageUrl: imagePath,
  sortOrder: z.coerce.number().int().default(0),
  isActive: z.boolean(),
});

export async function saveSubcategory(_prev: AdminState, formData: FormData): Promise<AdminState> {
  await requireAdmin();
  const parsed = subcategorySchema.safeParse({
    id: formData.get("id") || undefined,
    categoryId: formData.get("categoryId"),
    name: formData.get("name"),
    nameEn: formData.get("nameEn") ?? "",
    slug: formData.get("slug") ?? "",
    imageUrl: formData.get("imageUrl") ?? "",
    sortOrder: formData.get("sortOrder") || 0,
    isActive: formData.get("isActive") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };

  const { id, slug, ...data } = parsed.data;
  const values = { ...data, slug: slugify(slug || data.nameEn || data.name) };
  try {
    // categoryId is part of the WHERE so a forged id can't move another game's subcategory.
    if (id) await db().update(subcategories).set(values).where(and(eq(subcategories.id, id), eq(subcategories.categoryId, data.categoryId)));
    else await db().insert(subcategories).values(values);
  } catch (err) {
    if (isDuplicate(err)) return { error: "This category already has a subcategory with that slug." };
    throw err;
  }
  updateTag(CATALOG_TAG);
  refresh();
  return { ok: true, message: id ? "Subcategory saved." : "Subcategory added." };
}

export async function deleteSubcategory(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  if (!Number.isInteger(id)) return;
  const [{ n }] = await db()
    .select({ n: sql<number>`count(*)` })
    .from(products)
    .where(eq(products.subcategoryId, id));
  // Subcategories with products are only hidden, so those products keep their grouping.
  if (Number(n) > 0) await db().update(subcategories).set({ isActive: false }).where(eq(subcategories.id, id));
  else await db().delete(subcategories).where(eq(subcategories.id, id));
  updateTag(CATALOG_TAG);
  refresh();
}

export async function toggleMessageHandled(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  await db()
    .update(contactMessages)
    .set({ isHandled: sql`not ${contactMessages.isHandled}` })
    .where(eq(contactMessages.id, id));
  refresh();
}

const couponSchema = z
  .object({
    id: z.coerce.number().int().positive().optional(),
    code: z
      .string()
      .trim()
      .toUpperCase()
      .transform((v) => v.replace(/\s+/g, ""))
      .pipe(z.string().regex(/^[A-Z0-9_-]{3,40}$/, "Code must be 3–40 letters, digits, - or _.")),
    type: z.enum(["fixed", "percent"]),
    value: z.coerce.number().positive("Value must be greater than 0."),
    minSubtotal: z
      .string()
      .trim()
      .transform((v) => (v === "" ? null : Number(v)))
      .refine((v) => v === null || (Number.isFinite(v) && v >= 0), "Minimum order must be a number or empty."),
    maxUses: z
      .string()
      .trim()
      .transform((v) => (v === "" ? null : Number(v)))
      .refine((v) => v === null || (Number.isInteger(v) && v > 0), "Max uses must be a whole number or empty."),
    expiresOn: z
      .string()
      .trim()
      .refine((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v), "Pick a valid date.")
      .transform((v) => (v ? new Date(`${v}T23:59:59`) : null)),
    isActive: z.boolean(),
  })
  .refine((c) => c.type === "fixed" || (Number.isInteger(c.value) && c.value <= 99), {
    message: "Percent must be a whole number from 1 to 99.",
  })
  .refine((c) => c.type === "percent" || c.value <= 10_000_000, { message: "Amount is too large." });

export async function saveCoupon(_prev: AdminState, formData: FormData): Promise<AdminState> {
  await requireAdmin();
  const parsed = couponSchema.safeParse({
    id: formData.get("id") || undefined,
    code: formData.get("code") ?? "",
    type: formData.get("type"),
    value: formData.get("value"),
    minSubtotal: formData.get("minSubtotal") ?? "",
    maxUses: formData.get("maxUses") ?? "",
    expiresOn: formData.get("expiresOn") ?? "",
    isActive: formData.get("isActive") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };

  const { id, type, value, minSubtotal, expiresOn, ...rest } = parsed.data;
  const values = {
    ...rest,
    type,
    // Fixed amounts are typed in dinars and stored in para; percent is a whole number.
    value: type === "fixed" ? Math.round(value * 100) : value,
    minSubtotalMinor: minSubtotal === null ? null : Math.round(minSubtotal * 100),
    expiresAt: expiresOn,
  };
  try {
    if (id) await db().update(coupons).set(values).where(eq(coupons.id, id));
    else await db().insert(coupons).values(values);
  } catch (err) {
    if (isDuplicate(err)) return { error: "A coupon with that code already exists." };
    throw err;
  }
  refresh();
  return { ok: true, message: id ? "Coupon saved." : "Coupon created." };
}

export async function toggleCouponActive(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  await db()
    .update(coupons)
    .set({ isActive: sql`not ${coupons.isActive}` })
    .where(eq(coupons.id, id));
  refresh();
}

export async function deleteCoupon(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  if (!Number.isInteger(id)) return;
  const [{ n }] = await db()
    .select({ n: sql<number>`count(*)` })
    .from(orders)
    .where(eq(orders.couponId, id));
  // Coupons used on orders are only switched off, so order history keeps its link.
  if (Number(n) > 0) await db().update(coupons).set({ isActive: false }).where(eq(coupons.id, id));
  else await db().delete(coupons).where(eq(coupons.id, id));
  refresh();
}

export type UploadKind = "product" | "categoryCover" | "categoryThumb" | "subcategory";
export type UploadResult = { url?: string; error?: string };

const UPLOAD_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/** Re-encodes an admin-uploaded image to WebP sized for its slot and stores it in R2. */
export async function uploadImage(formData: FormData): Promise<UploadResult> {
  await requireAdmin();
  const file = formData.get("file");
  const kind = formData.get("kind") as UploadKind;
  if (!(file instanceof File) || file.size === 0) return { error: "Choose an image to upload." };
  if (!UPLOAD_TYPES.has(file.type)) return { error: "Use a JPG, PNG, WEBP or AVIF image." };
  if (file.size > MAX_UPLOAD_BYTES) return { error: "Image is too large (max 4 MB)." };
  if (!["product", "categoryCover", "categoryThumb", "subcategory"].includes(kind)) return { error: "Unknown image slot." };

  let output: Buffer;
  try {
    // Decoding with sharp also rejects files that only pretend to be images.
    const image = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 40_000_000 }).rotate();
    const sized =
      kind === "categoryCover"
        ? image.resize(864, 1080, { fit: "cover", position: "attention" })
        : kind === "categoryThumb"
          ? image.resize(256, 256, { fit: "cover", position: "attention" })
          : kind === "subcategory"
            ? // Icons (V-Bucks, a pickaxe…) are shown whole, so pad instead of cropping and keep transparency.
              image.trim().resize(256, 256, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
            : image.resize(1200, 1200, { fit: "inside", withoutEnlargement: true });
    output = await sized.webp({ quality: 82 }).toBuffer();
  } catch {
    return { error: "That file couldn't be read as an image." };
  }

  try {
    const url = await putPublicObject(kind === "product" ? "products" : "categories", output, "image/webp", "webp");
    return { url };
  } catch (err) {
    console.error("[upload] R2 upload failed", err);
    return { error: err instanceof Error && err.message.includes("not configured") ? err.message : "Upload failed — try again." };
  }
}
