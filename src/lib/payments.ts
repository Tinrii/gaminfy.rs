import "server-only";
import { revalidateTag } from "next/cache";
import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { CATALOG_TAG } from "@/lib/catalog";
import { db, schema } from "@/lib/db";
import { applyStripeEvent, markOrderPaid, markOrderUnpaid, notifyPayment, type PaymentOutcome } from "@/lib/orders";
import { stripe } from "@/lib/stripe";

const { orders } = schema;

const orderIdOf = (session: Stripe.Checkout.Session) => {
  const id = Number(session.metadata?.orderId);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const paymentIntentOf = (session: Stripe.Checkout.Session) =>
  typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent?.id ?? null);

async function afterPaid(outcome: PaymentOutcome | null) {
  if (!outcome) return;
  revalidateTag(CATALOG_TAG, "max"); // stock changed
  await notifyPayment(outcome);
}

/**
 * Applies a checkout.session.* event (type without any "v1." prefix) once per event id.
 * Shared by snapshot and thin webhook payloads.
 */
export async function applyCheckoutSessionEvent(eventId: string, type: string, session: Stripe.Checkout.Session) {
  const orderId = orderIdOf(session);
  if (!orderId) return;
  const paymentIntent = paymentIntentOf(session);

  const applied = await applyStripeEvent({ id: eventId, type }, async (tx) => {
    switch (type) {
      case "checkout.session.completed":
        // Delayed methods (bank transfers) complete unpaid and succeed later.
        return session.payment_status === "paid" ? markOrderPaid(tx, orderId, paymentIntent) : null;
      case "checkout.session.async_payment_succeeded":
        return markOrderPaid(tx, orderId, paymentIntent);
      case "checkout.session.async_payment_failed":
        await markOrderUnpaid(tx, orderId, "failed");
        return null;
      case "checkout.session.expired":
        await markOrderUnpaid(tx, orderId, "cancelled");
        return null;
      default:
        return null;
    }
  });

  if (!applied.duplicate) await afterPaid(applied.result);
}

/**
 * Asks Stripe directly whether a pending order's Checkout Session was paid, so the
 * order page doesn't depend on the webhook arriving. Safe to race the webhook:
 * markOrderPaid locks the order row and only acts while it is still pending.
 */
export async function syncOrderPayment(orderId: number): Promise<void> {
  const [order] = await db()
    .select({ status: orders.status, sessionId: orders.stripeCheckoutSessionId })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!order || order.status !== "pending" || !order.sessionId) return;

  const session = await stripe().checkout.sessions.retrieve(order.sessionId);
  if (session.payment_status !== "paid" || orderIdOf(session) !== orderId) return;

  const outcome = await db().transaction((tx) => markOrderPaid(tx, orderId, paymentIntentOf(session)));
  await afterPaid(outcome);
}
