"use server";

import { auth } from "@clerk/nextjs/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { isAdmin } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { canAccessOrder } from "@/lib/orders";
import { syncOrderPayment } from "@/lib/payments";
import { paymentsEnabled } from "@/lib/stripe";

const { orders } = schema;

/** Called by the order page while a payment is pending: confirms it with Stripe directly. */
export async function checkOrderPayment(orderId: number, token: string | null): Promise<void> {
  const id = z.number().int().positive().safeParse(orderId);
  if (!id.success || !paymentsEnabled()) return;

  const { userId } = await auth();
  const [order] = await db()
    .select({ userId: orders.userId, accessToken: orders.accessToken })
    .from(orders)
    .where(eq(orders.id, id.data));
  if (!order || !canAccessOrder(order, { userId, isAdmin: isAdmin(userId), token: typeof token === "string" ? token : null }))
    return;

  try {
    await syncOrderPayment(id.data);
  } catch (err) {
    console.error("[payment] sync with Stripe failed", err);
  }
}
