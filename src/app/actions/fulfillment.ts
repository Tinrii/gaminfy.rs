"use server";

import { auth } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import type { Dictionary } from "@/i18n/dictionaries";
import { db, schema } from "@/lib/db";
import { contactDetailsSchema, hasAnyChannel } from "@/lib/contact-details";
import { CONTACT_FIELD_KEYS } from "@/lib/format";
import { canAccessOrder } from "@/lib/orders";

const { orders, fulfillmentDetails } = schema;

/** Errors are dictionary keys (dict.order.errors) translated on the client. */
export type FulfillmentState = { error?: keyof Dictionary["order"]["errors"]; ok?: boolean };

const schemaIn = contactDetailsSchema.extend({ orderId: z.coerce.number().int().positive() });

export async function submitFulfillmentDetails(
  _prev: FulfillmentState,
  formData: FormData,
): Promise<FulfillmentState> {
  const { userId } = await auth();
  const token = formData.get("token");

  const parsed = schemaIn.safeParse({
    orderId: formData.get("orderId"),
    discordUsername: formData.get("discordUsername") ?? "",
    email: formData.get("email") ?? "",
    phone: formData.get("phone") ?? "",
    instagram: formData.get("instagram") ?? "",
    notes: formData.get("notes") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message === "email" ? "email" : "invalid" };

  const { orderId, ...details } = parsed.data;
  if (!hasAnyChannel(details, CONTACT_FIELD_KEYS)) {
    return { error: "atLeastOne" };
  }

  const [order] = await db().select().from(orders).where(eq(orders.id, orderId));
  // Ownership check on the server — never trust the orderId from the form alone.
  const viewer = { userId, isAdmin: false, token: typeof token === "string" ? token : null };
  if (!order || !canAccessOrder(order, viewer)) return { error: "notFound" };
  if (order.status !== "paid" && order.status !== "processing") {
    return { error: "locked" };
  }

  await db()
    .insert(fulfillmentDetails)
    .values({ orderId, ...details })
    .onDuplicateKeyUpdate({ set: { ...details, updatedAt: new Date() } });

  if (order.status === "paid") {
    await db().update(orders).set({ status: "processing" }).where(eq(orders.id, orderId));
  }

  refresh();
  return { ok: true };
}
