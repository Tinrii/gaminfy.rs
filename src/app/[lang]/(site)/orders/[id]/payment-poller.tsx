"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Loader2Icon } from "lucide-react";
import { checkOrderPayment } from "@/app/actions/payment";
import { useI18n } from "@/i18n/client";

/**
 * Right after the Stripe redirect the webhook may not have landed yet, so ask Stripe
 * directly (and re-render) every few seconds for up to a minute.
 */
export function PaymentPoller({ orderId, token }: { orderId: number; token: string | null }) {
  const { dict } = useI18n();
  const router = useRouter();

  useEffect(() => {
    let ticks = 0;
    let cancelled = false;
    const check = async () => {
      await checkOrderPayment(orderId, token).catch(() => {});
      if (!cancelled) router.refresh();
    };
    void check();
    const timer = setInterval(() => {
      if (++ticks >= 20) clearInterval(timer);
      void check();
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [orderId, token, router]);

  return (
    <p className="mt-6 flex items-center gap-2 rounded-2xl bg-gold/10 px-4 py-3 text-sm text-gold">
      <Loader2Icon className="size-4 animate-spin" />
      {dict.order.waiting}
    </p>
  );
}
