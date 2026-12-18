"use client";

import { useAuth } from "@clerk/nextjs";
import { useState, useTransition } from "react";
import { Loader2Icon, ZapIcon } from "lucide-react";
import { startCheckout, type CheckoutState } from "@/app/actions/checkout";
import { AddToCartButton } from "@/components/shop/add-to-cart-button";
import { CheckoutDialog, type CheckoutDetails } from "@/components/shop/checkout-dialog";
import { OfficialPrice } from "@/components/shop/official-price";
import { Price } from "@/components/shop/price";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/client";
import type { ProductVariantOption } from "@/lib/catalog";
import type { ContactField } from "@/lib/format";
import { cn } from "@/lib/utils";

export function BuyBox({
  productId,
  productName,
  priceMinor,
  officialPriceMinor,
  officialPriceLabel,
  currency,
  inStock,
  variants = [],
  optionsLabel,
  contactFields,
}: {
  productId: number;
  productName: string;
  priceMinor: number;
  officialPriceMinor: number | null;
  /** What the compared price is called (e.g. "Steam Market price" for CS2 skins). */
  officialPriceLabel?: string;
  currency: string;
  inStock: boolean;
  /** Options to pick from (e.g. Standard / Ultimate); each has its own price and stock. */
  variants?: ProductVariantOption[];
  /** Heading above the options (e.g. "Izaberi iznos"); defaults to "Izaberi opciju". */
  optionsLabel?: string | null;
  /** Manual delivery: preferred contact channels, asked before payment. Null for automatic products. */
  contactFields: ContactField[] | null;
}) {
  const { locale, dict } = useI18n();
  const [state, setState] = useState<CheckoutState>({});
  const [pending, startTransition] = useTransition();
  const { isSignedIn } = useAuth();
  const [dialogOpen, setDialogOpen] = useState(false);
  // Guests give an email, manual products need contact details — both before Stripe.
  const needsDialog = !isSignedIn || contactFields !== null;

  // Start on the first option that can be bought.
  const [variantId, setVariantId] = useState(() => (variants.find((v) => v.inStock) ?? variants[0])?.id ?? null);
  const selected = variants.find((v) => v.id === variantId);
  const price = selected?.priceMinor ?? priceMinor;
  const official = selected ? selected.officialPriceMinor : officialPriceMinor;
  const available = selected ? selected.inStock : inStock;
  const lineName = selected ? `${productName} — ${selected.name}` : productName;

  // "Buy now" skips the cart and checks out just this product.
  const buyNow = (details: CheckoutDetails = {}) =>
    startTransition(async () => {
      setState({});
      setState(await startCheckout({ items: [{ productId, variantId, quantity: 1 }], locale, ...details }));
    });

  return (
    <div className="mt-8 rounded-2xl border border-white/[0.06] bg-card p-5">
      {variants.length > 0 && (
        // A tile per option (e.g. an amount with its price below), so they compare at a glance.
        <fieldset className="mb-5 border-b border-white/[0.06] pb-5">
          <legend className="mb-3 text-sm font-semibold">{optionsLabel || dict.product.chooseOption}</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {variants.map((v) => {
              const checked = v.id === variantId;
              return (
                <label
                  key={v.id}
                  className={cn(
                    "flex min-h-18 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 px-3 py-3 text-center transition-colors",
                    "has-focus-visible:ring-2 has-focus-visible:ring-primary/60",
                    checked
                      ? "border-primary bg-primary/[0.08]"
                      : "border-white/10 bg-background/40 hover:border-white/25 hover:bg-white/[0.03]",
                    !v.inStock && "opacity-60",
                  )}
                >
                  <input
                    type="radio"
                    name="variant"
                    value={v.id}
                    checked={checked}
                    onChange={() => {
                      setVariantId(v.id);
                      setState({});
                    }}
                    className="sr-only"
                  />
                  <span className="text-base leading-tight font-bold break-words">{v.name}</span>
                  {v.inStock ? (
                    <Price
                      minor={v.priceMinor}
                      currency={currency}
                      className={cn("text-xs font-medium tabular-nums", checked ? "text-primary" : "text-muted-foreground")}
                    />
                  ) : (
                    <span className="text-xs font-medium text-destructive">{dict.product.outOfStock}</span>
                  )}
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs text-muted-foreground">{dict.product.price}</p>
          <Price minor={price} currency={currency} className="text-3xl font-bold tracking-tight text-primary" />
          <OfficialPrice
            priceMinor={price}
            officialPriceMinor={official}
            currency={currency}
            label={officialPriceLabel}
            size="lg"
            className="mt-2"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <AddToCartButton productId={productId} variantId={variantId} productName={lineName} disabled={!available} />
          <Button
            type="button"
            size="lg"
            onClick={() => (needsDialog ? setDialogOpen(true) : buyNow())}
            disabled={!available || pending}
            className="h-12 min-w-40 rounded-xl px-6 text-base font-semibold"
          >
            {pending ? <Loader2Icon className="animate-spin" /> : <ZapIcon />}
            {available ? dict.product.buyNow : dict.product.outOfStock}
          </Button>

        </div>
      </div>
      {state.error && !dialogOpen && (
        <Alert variant="destructive" className="mt-4">
          <AlertDescription>{dict.checkout[state.error]}</AlertDescription>
        </Alert>
      )}
      <CheckoutDialog
        open={dialogOpen}
        onOpenChange={(next) => {
          setDialogOpen(next);
          setState({});
        }}
        guest={!isSignedIn}
        contactFields={contactFields}
        onContinue={buyNow}
        pending={pending}
        error={state.error && dict.checkout[state.error]}
      />
    </div>
  );
}
