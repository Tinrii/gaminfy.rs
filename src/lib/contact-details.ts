import { z } from "zod";
import { CONTACT_FIELD_KEYS, type ContactField } from "@/lib/format";

/**
 * Contact details for manually delivered orders, asked for before payment at
 * checkout and editable on the order page afterwards. Never passwords.
 */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null);

export const contactDetailsSchema = z.object({
  discordUsername: optionalText(100),
  email: z
    .string()
    .trim()
    .max(255)
    .transform((v) => v || null)
    .refine((v) => v === null || z.email().safeParse(v).success, "email"),
  phone: optionalText(40),
  instagram: optionalText(100),
  notes: optionalText(1000),
});

export type ContactDetails = z.output<typeof contactDetailsSchema>;
export type ContactDetailsInput = Partial<Record<keyof ContactDetails, string>>;

/** Form/column name of each contact channel. */
export const CONTACT_FIELD_NAME: Record<ContactField, Exclude<keyof ContactDetails, "notes">> = {
  discord: "discordUsername",
  email: "email",
  phone: "phone",
  instagram: "instagram",
};

/**
 * Channels to ask for: the ones the products prefer (admin "Preferred contact
 * channels"), or all of them when none is set.
 */
export function channelsToAsk(preferred: readonly ContactField[]): ContactField[] {
  const set = new Set(preferred);
  return set.size ? CONTACT_FIELD_KEYS.filter((f) => set.has(f)) : [...CONTACT_FIELD_KEYS];
}

/** True when at least one of the given channels is filled in. */
export function hasAnyChannel(details: ContactDetails, channels: readonly ContactField[]): boolean {
  return channels.some((f) => Boolean(details[CONTACT_FIELD_NAME[f]]));
}
