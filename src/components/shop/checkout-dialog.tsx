"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Loader2Icon, LockIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n/client";
import { CONTACT_FIELD_NAME, channelsToAsk, type ContactDetailsInput } from "@/lib/contact-details";
import type { ContactField } from "@/lib/format";

const EMAIL_KEY = "gaminfy:guest-email";
const CONTACT_KEY = "gaminfy:contact";

const load = <T,>(key: string, fallback: T, parse: (raw: string) => T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : parse(raw);
  } catch {
    return fallback;
  }
};

const save = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};

export type CheckoutDetails = { guestEmail?: string; contact?: ContactDetailsInput };

/**
 * Shown before Stripe when checkout needs something from the buyer: an email for
 * guests, and contact details when the team delivers part of the order by hand.
 * The server checks both again — this only collects them.
 */
export function CheckoutDialog({
  open,
  onOpenChange,
  guest,
  contactFields,
  onContinue,
  pending,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Signed out: ask for an email and offer sign-in instead. */
  guest: boolean;
  /** Preferred channels of the manual products in the order; null when nothing is delivered by hand. */
  contactFields: ContactField[] | null;
  onContinue: (details: CheckoutDetails) => void;
  pending: boolean;
  error?: string;
}) {
  const { dict, href } = useI18n();
  const g = dict.guestCheckout;
  const d = dict.checkoutDetails;
  const o = dict.order;
  const pathname = usePathname();
  const [email, setEmail] = useState(() => load(EMAIL_KEY, "", (raw) => raw));
  const [contact, setContact] = useState<ContactDetailsInput>(() =>
    load(CONTACT_KEY, {}, (raw) => JSON.parse(raw) as ContactDetailsInput),
  );

  const manual = contactFields !== null;
  const channels = channelsToAsk(contactFields ?? []);
  const setField = (name: keyof ContactDetailsInput, value: string) => setContact((c) => ({ ...c, [name]: value }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const guestEmail = guest ? email.trim() : undefined;
    if (guestEmail !== undefined) save(EMAIL_KEY, guestEmail);
    if (manual) save(CONTACT_KEY, JSON.stringify(contact));
    onContinue({ guestEmail, contact: manual ? contact : undefined });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{guest ? g.title : d.title}</DialogTitle>
          <DialogDescription>{guest ? g.text : d.text}</DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          {guest && (
            <div className="space-y-2">
              <Label htmlFor="guest-email">{g.email}</Label>
              <Input
                id="guest-email"
                type="email"
                required
                autoComplete="email"
                maxLength={255}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={g.emailPlaceholder}
                className="h-11 rounded-xl"
              />
            </div>
          )}

          {manual && (
            <fieldset className="space-y-3 rounded-2xl border border-white/[0.06] bg-background/40 p-4">
              <legend className="px-1 text-sm font-semibold">{o.howReach}</legend>
              {guest && <p className="text-xs text-muted-foreground">{d.text}</p>}
              <p className="text-xs text-muted-foreground">{o.atLeastOne}</p>
              {channels.map((f) => {
                const name = CONTACT_FIELD_NAME[f];
                return (
                  <div key={f} className="space-y-2">
                    <Label htmlFor={`checkout-${f}`}>{dict.contactFields[f].label}</Label>
                    <Input
                      id={`checkout-${f}`}
                      type={f === "email" ? "email" : f === "phone" ? "tel" : "text"}
                      autoComplete={f === "email" ? "email" : f === "phone" ? "tel" : "off"}
                      maxLength={f === "email" ? 255 : f === "phone" ? 40 : 100}
                      value={contact[name] ?? ""}
                      onChange={(e) => setField(name, e.target.value)}
                      placeholder={dict.contactFields[f].placeholder}
                      className="h-11 rounded-xl"
                    />
                  </div>
                );
              })}
              <div className="space-y-2">
                <Label htmlFor="checkout-notes">{o.details}</Label>
                <Textarea
                  id="checkout-notes"
                  rows={2}
                  maxLength={1000}
                  value={contact.notes ?? ""}
                  onChange={(e) => setField("notes", e.target.value)}
                  placeholder={o.detailsPlaceholder}
                  className="rounded-xl"
                />
              </div>
            </fieldset>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" size="lg" disabled={pending} className="h-12 w-full rounded-xl text-base font-semibold">
            {pending ? <Loader2Icon className="animate-spin" /> : <LockIcon />}
            {guest ? g.continue : d.toPayment}
          </Button>
        </form>

        {guest && (
          <>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="h-px flex-1 bg-white/10" />
              {g.or}
              <span className="h-px flex-1 bg-white/10" />
            </div>

            <div className="space-y-2 text-center">
              <Button asChild variant="outline" className="h-11 w-full rounded-xl">
                <Link href={`${href("/sign-in")}?redirect_url=${encodeURIComponent(pathname)}`}>{g.signIn}</Link>
              </Button>
              <p className="text-xs text-muted-foreground">{g.signInText}</p>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
