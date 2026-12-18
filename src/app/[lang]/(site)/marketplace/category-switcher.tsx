"use client";

import Link from "next/link";
import { ChevronRightIcon, LayoutGridIcon } from "lucide-react";
import { ProductImage } from "@/components/shop/product-image";
import { useI18n } from "@/i18n/client";
import { plural } from "@/i18n/dictionaries";
import type { CategoryWithCount } from "@/lib/catalog";
import { cn } from "@/lib/utils";

/** Games as a grid of menu cards (icon, name, product count, arrow); the selected one is outlined. */
export function CategorySwitcher({ categories, active }: { categories: CategoryWithCount[]; active?: string }) {
  const { locale, dict, href } = useI18n();
  const total = categories.reduce((sum, c) => sum + Number(c.offers), 0);

  const items = [
    { key: "all", url: href("/marketplace"), name: dict.marketplace.allGames, count: total, image: null, on: !active },
    ...categories.map((c) => ({
      key: c.slug,
      url: href(`/marketplace?category=${c.slug}`),
      name: c.name,
      count: Number(c.offers),
      image: c.thumbUrl ?? c.imageUrl,
      on: active === c.slug,
    })),
  ];

  return (
    <nav aria-label={dict.marketplace.gamesLabel}>
      <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
        {items.map((item) => (
          <li key={item.key}>
            <Link
              href={item.url}
              scroll={false}
              aria-current={item.on ? "page" : undefined}
              className={cn(
                "group flex h-full items-center gap-3 rounded-xl border p-2.5 transition-colors sm:p-3",
                item.on
                  ? "border-primary bg-primary/[0.06]"
                  : "border-white/[0.06] bg-card hover:border-white/15 hover:bg-white/[0.03]",
              )}
            >
              <span
                className={cn(
                  "relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg sm:size-11",
                  item.image ? "bg-white/[0.06]" : item.on ? "bg-primary text-primary-foreground" : "bg-primary/15 text-primary",
                )}
              >
                {item.image ? (
                  <ProductImage src={item.image} alt="" fill sizes="44px" className="object-cover" />
                ) : (
                  <LayoutGridIcon className="size-5" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm leading-tight font-semibold break-words">{item.name}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                  {plural(locale, item.count, dict.marketplace.productCount)}
                </span>
              </span>
              <ChevronRightIcon
                className={cn(
                  "hidden size-4 shrink-0 transition-transform group-hover:translate-x-0.5 sm:block",
                  item.on ? "text-primary" : "text-muted-foreground",
                )}
              />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
