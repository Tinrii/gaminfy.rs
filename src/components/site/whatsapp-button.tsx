"use client";

import { usePathname } from "next/navigation";
import { useI18n } from "@/i18n/client";
import { stripLocale } from "@/i18n/config";
import { WhatsAppIcon, whatsappUrl } from "./whatsapp";

/** Pages where the floating chat button would get in the way. */
const HIDDEN_ON = ["/profile"];

/**
 * Floating "chat on WhatsApp" button. Opens the WhatsApp app on phones and
 * WhatsApp Web on desktop, with a short greeting already typed in.
 * Reads the URL, so it must render inside <Suspense>.
 */
export function WhatsAppButton() {
  const { dict } = useI18n();
  const pathname = stripLocale(usePathname());
  if (HIDDEN_ON.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return null;

  const href = whatsappUrl(dict.whatsapp.message);

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={dict.whatsapp.label}
      className="group fixed right-4 bottom-4 z-40 flex h-14 items-center gap-0 rounded-full border border-[#25D366]/25 bg-card/90 px-4 text-[#25D366] shadow-[0_12px_32px_-12px_rgba(0,0,0,0.7)] backdrop-blur-md transition-[gap,transform,border-color,background-color] duration-300 hover:-translate-y-0.5 hover:gap-2.5 hover:border-[#25D366]/50 hover:bg-card focus-visible:gap-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#25D366] sm:right-6 sm:bottom-6"
    >
      <WhatsAppIcon className="size-6 shrink-0" />
      <span className="max-w-0 overflow-hidden text-sm font-semibold whitespace-nowrap text-foreground transition-[max-width] duration-300 group-hover:max-w-56 group-focus-visible:max-w-56">
        {dict.whatsapp.label}
      </span>
    </a>
  );
}
