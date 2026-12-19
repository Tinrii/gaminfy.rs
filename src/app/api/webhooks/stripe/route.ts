import type Stripe from "stripe";
import { env } from "@/lib/env";
import { applyCheckoutSessionEvent } from "@/lib/payments";
import { stripe } from "@/lib/stripe";

/** Thin payloads (event destinations) are `v2.core.event` notifications; snapshot payloads are classic events. */
function isThinPayload(body: string): boolean {
  try {
    return (JSON.parse(body) as { object?: unknown }).object === "v2.core.event";
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  const webhookSecret = env().STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret || !env().STRIPE_SECRET_KEY) {
    return new Response("Payments are not configured", { status: 503 });
  }

  const signature = req.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400 });

  // Must verify against the raw body, before any JSON parsing.
  const body = await req.text();
  const thin = isThinPayload(body);

  let eventId: string;
  let type: string;
  let session: Stripe.Checkout.Session | null = null;
  let relatedId: string | null = null;
  try {
    if (thin) {
      const notification = stripe().parseEventNotification(body, signature, webhookSecret);
      eventId = notification.id;
      type = notification.type.replace(/^v1\./, ""); // "v1.checkout.session.completed" → "checkout.session.completed"
      // Not every notification type declares related_object, but checkout.session.* ones always carry it.
      const related = "related_object" in notification ? notification.related_object : null;
      relatedId = related && "id" in related && typeof related.id === "string" ? related.id : null;
    } else {
      const event = stripe().webhooks.constructEvent(body, signature, webhookSecret);
      eventId = event.id;
      type = event.type;
      if (type.startsWith("checkout.session.")) session = event.data.object as Stripe.Checkout.Session;
    }
  } catch (err) {
    console.error("[stripe webhook] verification failed", err);
    return new Response("Invalid signature", { status: 400 });
  }

  if (!type.startsWith("checkout.session.")) return Response.json({ received: true });

  // Thin events carry only the session id; fetch its current state.
  if (!session) {
    if (!relatedId) return Response.json({ received: true });
    session = await stripe().checkout.sessions.retrieve(relatedId);
  }

  await applyCheckoutSessionEvent(eventId, type, session);
  return Response.json({ received: true });
}
