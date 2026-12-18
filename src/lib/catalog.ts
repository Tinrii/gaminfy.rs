import "server-only";
import { and, asc, desc, eq, gte, like, lte, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { cacheLife, cacheTag } from "next/cache";
import type { Locale } from "@/i18n/config";
import { db, schema } from "@/lib/db";

const { categories, subcategories, products, productVariants, productFaqs, orders } = schema;

export const CATALOG_TAG = "catalog";
export const PAGE_SIZE = 10;

/**
 * Unassigned codes for this product (correlated subquery). Written as raw, fully
 * qualified SQL because drizzle drops table prefixes in single-table selects.
 */
export const AVAILABLE_CODES_SQL = sql.raw(
  "(select count(*) from `product_codes` pc where pc.`product_id` = `products`.`id` and pc.`order_id` is null)",
);
/** Unassigned codes not tied to an option — the stock of a product sold without options. */
export const PLAIN_CODES_SQL = sql.raw(
  "(select count(*) from `product_codes` pc where pc.`product_id` = `products`.`id` and pc.`variant_id` is null and pc.`order_id` is null)",
);
const plainCodes = sql<number>`${PLAIN_CODES_SQL}`;

/** Unassigned codes of one option (correlated to `product_variants`). */
export const VARIANT_CODES_SQL = sql.raw(
  "(select count(*) from `product_codes` pc where pc.`variant_id` = `product_variants`.`id` and pc.`order_id` is null)",
);

/** Products with at least one active option are bought through that option. */
const hasVariantsExpr = sql<boolean>`${sql.raw(
  "exists (select 1 from `product_variants` v where v.`product_id` = `products`.`id` and v.`is_active` = true)",
)}`;

/** Any active option still has stock: codes for automatic products, manual stock otherwise. */
const variantInStockExpr = sql<boolean>`${sql.raw(
  "exists (select 1 from `product_variants` v where v.`product_id` = `products`.`id` and v.`is_active` = true and (" +
    "(`products`.`delivery_type` = 'automatic' and exists (select 1 from `product_codes` pc where pc.`variant_id` = v.`id` and pc.`order_id` is null))" +
    " or (`products`.`delivery_type` = 'manual' and (v.`manual_stock` is null or v.`manual_stock` > 0))))",
)}`;

const inStockExpr = sql<boolean>`(
  case when ${hasVariantsExpr} then ${variantInStockExpr} else (
    (${products.deliveryType} = 'automatic' and ${plainCodes} > 0)
    or (${products.deliveryType} = 'manual' and (${products.manualStock} is null or ${products.manualStock} > 0))
  ) end
)`;

/** English falls back to the Serbian copy when a translation is missing. */
const tr = <T>(sr: AnyColumn, en: AnyColumn, locale: Locale) =>
  locale === "en" ? sql<T>`coalesce(${en}, ${sr})` : sql<T>`${sr}`;

/** The product's subcategory (correlated subqueries, so any products query can select them). */
const subcategorySlug = sql<string | null>`${sql.raw(
  "(select s.`slug` from `subcategories` s where s.`id` = `products`.`subcategory_id` and s.`is_active` = true)",
)}`;
const subcategoryName = (locale: Locale) => {
  const name = locale === "en" ? "coalesce(s.`name_en`, s.`name`)" : "s.`name`";
  return sql<string | null>`${sql.raw(
    `(select ${name} from \`subcategories\` s where s.\`id\` = \`products\`.\`subcategory_id\` and s.\`is_active\` = true)`,
  )}`;
};

/** Category name in the visitor's language. */
export const categoryName = (locale: Locale) => tr<string>(categories.name, categories.nameEn, locale);

/** What a product is listed under: its subcategory (e.g. "Brawl Stars" in Mobile Games), else its category. */
export const productGroupName = (locale: Locale) =>
  sql<string>`coalesce(${subcategoryName(locale)}, ${categoryName(locale)})`;

const productCard = (locale: Locale) => ({
  id: products.id,
  slug: products.slug,
  name: tr<string>(products.name, products.nameEn, locale),
  priceMinor: products.priceMinor,
  officialPriceMinor: products.officialPriceMinor,
  currency: products.currency,
  deliveryType: products.deliveryType,
  imageUrl: sql<string | null>`coalesce(${products.imageUrl}, ${categories.imageUrl})`,
  categorySlug: categories.slug,
  categoryName: categoryName(locale),
  subcategorySlug,
  subcategoryName: subcategoryName(locale),
  inStock: inStockExpr,
  hasVariants: hasVariantsExpr,
});

export type ProductCard = {
  id: number;
  slug: string;
  name: string;
  priceMinor: number;
  /** Price in the official in-game store, if set — shown as a comparison. */
  officialPriceMinor: number | null;
  currency: string;
  deliveryType: "automatic" | "manual";
  imageUrl: string | null;
  categorySlug: string;
  categoryName: string;
  subcategorySlug: string | null;
  subcategoryName: string | null;
  inStock: boolean;
  /** Sold through options (e.g. Standard / Ultimate): priceMinor is the cheapest one's, shown as "from". */
  hasVariants: boolean;
};

const toCard = (
  row: Omit<ProductCard, "inStock" | "hasVariants"> & { inStock: unknown; hasVariants: unknown },
): ProductCard => ({
  ...row,
  inStock: Boolean(Number(row.inStock)),
  hasVariants: Boolean(Number(row.hasVariants)),
});

export type CategoryWithCount = {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  thumbUrl: string | null;
  offers: number;
};

export async function getCategories(locale: Locale): Promise<CategoryWithCount[]> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");

  const rows = await db()
    .select({
      id: categories.id,
      slug: categories.slug,
      name: categoryName(locale),
      description: tr<string | null>(categories.description, categories.descriptionEn, locale),
      imageUrl: categories.imageUrl,
      thumbUrl: categories.thumbUrl,
      offers: sql<number>`count(${products.id})`,
    })
    .from(categories)
    .leftJoin(products, and(eq(products.categoryId, categories.id), eq(products.isActive, true)))
    .where(eq(categories.isActive, true))
    .groupBy(categories.id)
    .orderBy(asc(categories.sortOrder), asc(categories.name));

  return rows.map((r) => ({ ...r, offers: Number(r.offers) }));
}

export type SubcategoryWithCount = { id: number; slug: string; name: string; imageUrl: string | null; offers: number };

/** Active subcategories of one category (empty for categories without any). */
export async function getSubcategories(categorySlug: string, locale: Locale): Promise<SubcategoryWithCount[]> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");

  const rows = await db()
    .select({
      id: subcategories.id,
      slug: subcategories.slug,
      name: tr<string>(subcategories.name, subcategories.nameEn, locale),
      imageUrl: subcategories.imageUrl,
      offers: sql<number>`count(${products.id})`,
    })
    .from(subcategories)
    .innerJoin(categories, eq(subcategories.categoryId, categories.id))
    .leftJoin(products, and(eq(products.subcategoryId, subcategories.id), eq(products.isActive, true)))
    .where(and(eq(categories.slug, categorySlug), eq(subcategories.isActive, true)))
    .groupBy(subcategories.id)
    .orderBy(asc(subcategories.sortOrder), asc(subcategories.name));

  return rows.map((r) => ({ ...r, offers: Number(r.offers) }));
}

/**
 * What the search box suggests before products: active games, then subcategories
 * (e.g. "Brawl Stars" inside Mobile Games), which open with their `sub` selected.
 */
export type SearchTarget = {
  slug: string;
  sub?: string;
  name: string;
  /** Category name, for subcategories. */
  parent?: string;
  imageUrl: string | null;
  offers: number;
};

export async function getSearchTargets(locale: Locale): Promise<SearchTarget[]> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");

  const [cats, subs] = await Promise.all([
    getCategories(locale),
    db()
      .select({
        categorySlug: categories.slug,
        slug: subcategories.slug,
        name: tr<string>(subcategories.name, subcategories.nameEn, locale),
        imageUrl: subcategories.imageUrl,
        offers: sql<number>`count(${products.id})`,
      })
      .from(subcategories)
      .innerJoin(categories, eq(subcategories.categoryId, categories.id))
      .leftJoin(products, and(eq(products.subcategoryId, subcategories.id), eq(products.isActive, true)))
      .where(and(eq(categories.isActive, true), eq(subcategories.isActive, true)))
      .groupBy(subcategories.id, categories.slug, categories.sortOrder)
      .orderBy(asc(categories.sortOrder), asc(subcategories.sortOrder)),
  ]);

  const parents = new Map(cats.map((c) => [c.slug, c]));
  return [
    ...cats.map((c) => ({ slug: c.slug, name: c.name, imageUrl: c.thumbUrl ?? c.imageUrl, offers: c.offers })),
    ...subs.flatMap((s) => {
      const parent = parents.get(s.categorySlug);
      if (!parent) return [];
      return [
        {
          slug: parent.slug,
          sub: s.slug,
          name: s.name,
          parent: parent.name,
          imageUrl: s.imageUrl ?? parent.thumbUrl ?? parent.imageUrl,
          offers: Number(s.offers),
        },
      ];
    }),
  ];
}

export type ProductSort = "featured" | "price-asc" | "price-desc" | "name";

export type ProductQuery = {
  locale: Locale;
  category?: string;
  /** Subcategory slug; only applies together with `category`. */
  sub?: string;
  q?: string;
  min?: number;
  max?: number;
  sort?: ProductSort;
  inStock?: boolean;
  limit?: number;
  /** Leave out a category when none is selected (CS2 skins have their own page). */
  excludeCategory?: string;
};

export async function getProducts(query: ProductQuery): Promise<{ items: ProductCard[]; total: number }> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");

  const filters: SQL[] = [eq(products.isActive, true), eq(categories.isActive, true)];
  if (query.category) filters.push(eq(categories.slug, query.category));
  else if (query.excludeCategory) filters.push(ne(categories.slug, query.excludeCategory));
  if (query.category && query.sub) {
    filters.push(
      sql`${products.subcategoryId} in (select s.\`id\` from \`subcategories\` s where s.\`slug\` = ${query.sub} and s.\`category_id\` = ${categories.id})`,
    );
  }
  if (query.q) {
    const term = `%${query.q.replace(/[%_\\]/g, "\\$&")}%`;
    filters.push(
      or(
        like(products.name, term),
        like(products.nameEn, term),
        like(categories.name, term),
        like(categories.nameEn, term),
        // So "brawl" still finds Brawl Stars products listed under Mobile Games.
        sql`exists (select 1 from \`subcategories\` s where s.\`id\` = ${products.subcategoryId} and (s.\`name\` like ${term} or s.\`name_en\` like ${term}))`,
      )!,
    );
  }
  if (query.min !== undefined) filters.push(gte(products.priceMinor, query.min * 100));
  if (query.max !== undefined) filters.push(lte(products.priceMinor, query.max * 100));
  if (query.inStock) filters.push(sql`${inStockExpr}`);

  const order = {
    featured: [asc(categories.sortOrder), asc(products.sortOrder)],
    "price-asc": [asc(products.priceMinor)],
    "price-desc": [desc(products.priceMinor)],
    name: [asc(query.locale === "en" ? sql`coalesce(${products.nameEn}, ${products.name})` : products.name)],
  }[query.sort ?? "featured"];

  const where = and(...filters);
  const [rows, [{ total }]] = await Promise.all([
    db()
      .select(productCard(query.locale))
      .from(products)
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(where)
      .orderBy(...order, asc(products.id))
      .limit(query.limit ?? PAGE_SIZE),
    db()
      .select({ total: sql<number>`count(*)` })
      .from(products)
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(where),
  ]);

  return { items: rows.map(toCard), total: Number(total) };
}

export type ProductVariantOption = {
  id: number;
  name: string;
  priceMinor: number;
  officialPriceMinor: number | null;
  /** Units left: codes for automatic, manual stock (null = unlimited) for manual. */
  stock: number | null;
  inStock: boolean;
};

export type ProductDetail = ProductCard & {
  description: string | null;
  instructions: string | null;
  categoryId: number;
  requiredContactFields: string | null;
  /** Units left: codes for automatic, manual stock (null = unlimited) for manual. Null with options (see `variants`). */
  stock: number | null;
  /** Active options in admin order; empty when the product is sold as itself. */
  variants: ProductVariantOption[];
  /** FAQ shown at the bottom of the product page, in admin order. */
  faqs: { question: string; answer: string }[];
  /** Warranty text for the product page pill (e.g. "3 meseca"); null = none. */
  warranty: string | null;
  /** Heading above the option picker (e.g. "Izaberi iznos"); null = the default. */
  optionsLabel: string | null;
  /** Automatic product delivered as an account (it has code fields), not a single key. */
  accountDelivery: boolean;
};

export async function getProduct(slug: string, locale: Locale): Promise<ProductDetail | null> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");

  const [row] = await db()
    .select({
      ...productCard(locale),
      description: tr<string | null>(products.description, products.descriptionEn, locale),
      instructions: tr<string | null>(products.instructions, products.instructionsEn, locale),
      categoryId: products.categoryId,
      requiredContactFields: products.requiredContactFields,
      manualStock: products.manualStock,
      codes: plainCodes,
      codeFields: products.codeFields,
      warranty: tr<string | null>(products.warranty, products.warrantyEn, locale),
      optionsLabel: tr<string | null>(products.optionsLabel, products.optionsLabelEn, locale),
    })
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .where(and(eq(products.slug, slug), eq(products.isActive, true)))
    .limit(1);

  if (!row) return null;
  const { manualStock, codes, codeFields, warranty, optionsLabel, ...rest } = row;
  const card = toCard(rest);
  const [variants, faqs] = await Promise.all([
    card.hasVariants ? getVariantOptions(card.id, card.deliveryType, locale) : [],
    db()
      .select({
        question: tr<string>(productFaqs.question, productFaqs.questionEn, locale),
        answer: tr<string>(productFaqs.answer, productFaqs.answerEn, locale),
      })
      .from(productFaqs)
      .where(eq(productFaqs.productId, card.id))
      .orderBy(asc(productFaqs.sortOrder), asc(productFaqs.id)),
  ]);
  return {
    ...card,
    description: rest.description,
    instructions: rest.instructions,
    categoryId: rest.categoryId,
    requiredContactFields: rest.requiredContactFields,
    stock: variants.length ? null : rest.deliveryType === "automatic" ? Number(codes) : manualStock,
    variants,
    faqs,
    warranty,
    optionsLabel,
    accountDelivery: rest.deliveryType === "automatic" && Boolean(codeFields?.trim()),
  };
}

/** A product's active options with live stock, in admin sort order. */
export async function getVariantOptions(
  productId: number,
  deliveryType: "automatic" | "manual",
  locale: Locale,
): Promise<ProductVariantOption[]> {
  const rows = await db()
    .select({
      id: productVariants.id,
      name: tr<string>(productVariants.name, productVariants.nameEn, locale),
      priceMinor: productVariants.priceMinor,
      officialPriceMinor: productVariants.officialPriceMinor,
      manualStock: productVariants.manualStock,
      codes: sql<number>`${VARIANT_CODES_SQL}`,
    })
    .from(productVariants)
    .where(and(eq(productVariants.productId, productId), eq(productVariants.isActive, true)))
    .orderBy(asc(productVariants.sortOrder), asc(productVariants.id));

  return rows.map(({ manualStock, codes, ...v }) => {
    const stock = deliveryType === "automatic" ? Number(codes) : manualStock;
    return { ...v, stock, inStock: stock === null || stock > 0 };
  });
}

export async function getProductSlugs(): Promise<string[]> {
  "use cache";
  cacheTag(CATALOG_TAG);
  const rows = await db()
    .select({ slug: products.slug })
    .from(products)
    .where(eq(products.isActive, true));
  return rows.map((r) => r.slug);
}

export async function getRelatedProducts(categoryId: number, excludeId: number, locale: Locale): Promise<ProductCard[]> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");

  const rows = await db()
    .select(productCard(locale))
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .where(
      and(
        eq(products.categoryId, categoryId),
        eq(products.isActive, true),
        sql`${products.id} <> ${excludeId}`,
      ),
    )
    .orderBy(asc(products.sortOrder))
    .limit(5);
  return rows.map(toCard);
}

export type SiteStats = {
  categories: number;
  products: number;
  deliveredOrders: number;
};

export async function getSiteStats(): Promise<SiteStats> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");

  const [[c], [p], [o]] = await Promise.all([
    db().select({ n: sql<number>`count(*)` }).from(categories).where(eq(categories.isActive, true)),
    db().select({ n: sql<number>`count(*)` }).from(products).where(eq(products.isActive, true)),
    db().select({ n: sql<number>`count(*)` }).from(orders).where(eq(orders.status, "delivered")),
  ]);
  return { categories: Number(c.n), products: Number(p.n), deliveredOrders: Number(o.n) };
}

/** Everything the sitemap and llms.txt list: active categories (English copy) and products with update times. */
export async function getSitemapData() {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");

  const [cats, prods] = await Promise.all([
    db()
      .select({
        slug: categories.slug,
        name: categoryName("en"),
        description: sql<string | null>`coalesce(${categories.descriptionEn}, ${categories.description})`,
        updatedAt: categories.updatedAt,
      })
      .from(categories)
      .where(eq(categories.isActive, true))
      .orderBy(asc(categories.sortOrder)),
    db()
      .select({ slug: products.slug, name: products.name, updatedAt: products.updatedAt, category: categories.slug })
      .from(products)
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(and(eq(products.isActive, true), eq(categories.isActive, true)))
      .orderBy(asc(categories.sortOrder), asc(products.sortOrder)),
  ]);
  return { categories: cats, products: prods };
}
