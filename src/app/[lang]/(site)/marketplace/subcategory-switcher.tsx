"use client";

import Link from "next/link";
import { ChevronRightIcon, LayoutGridIcon } from "lucide-react";
import { ProductImage } from "@/components/shop/product-image";
import { useI18n } from "@/i18n/client";
import { plural, t } from "@/i18n/dictionaries";
import type { CategoryWithCount, SubcategoryWithCount } from "@/lib/catalog";
import { cn } from "@/lib/utils";

/** "Fortnite random nalozi" inside the Fortnite panel reads as "Random nalozi". */
function shortName(name: string, categoryName: string) {
  const rest = name.toLowerCase().startsWith(categoryName.toLowerCase() + " ") ? name.slice(categoryName.length + 1) : name;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** Subcategory cards in the same style as the game grid, shown only for games that have subcategories (e.g. Fortnite). */
export function SubcategorySwitcher({
  category,
  subcategories,
  active,
}: {
  category: CategoryWithCount;
  subcategories: SubcategoryWithCount[];
  active?: string;
}) {
  const { locale, dict, href } = useI18n();
  const m = dict.marketplace;
  const base = `/marketplace?category=${encodeURIComponent(category.slug)}`;
  const categoryThumb = category.thumbUrl ?? category.imageUrl;

  const tiles = [
    {
      key: "all",
      name: m.allInCategory,
      offers: category.offers,
      // No picture: "All offers" gets the grid icon, like "All games" in the game grid.
      icon: null,
      to: base,
      on: !active,
    },
    ...subcategories.map((s) => ({
      key: s.slug,
      name: shortName(s.name, category.name),
      offers: s.offers,
      icon: s.imageUrl,
      to: `${base}&sub=${encodeURIComponent(s.slug)}`,
      on: active === s.slug,
    })),
  ];

  return (
    <nav aria-label={m.subcategoriesLabel} className="mt-6">
      <div className="mb-3 flex items-center gap-3">
        <span className="relative size-9 shrink-0 overflow-hidden rounded-lg bg-white/[0.06]">
          <ProductImage src={categoryThumb} alt="" fill sizes="36px" className="object-cover" />
        </span>
        <div className="min-w-0">
          <p className="text-sm leading-tight font-semibold sm:text-base">{t(m.subcategoriesTitle, { category: category.name })}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{m.subcategoriesHint}</p>
        </div>
      </div>

      <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
        {tiles.map((x) => (
          <li key={x.key}>
            <Link
              href={href(x.to)}
              scroll={false}
              aria-current={x.on ? "page" : undefined}
              className={cn(
                "group flex h-full items-center gap-3 rounded-xl border p-2.5 transition-colors sm:p-3",
                x.on
                  ? "border-primary bg-primary/[0.06]"
                  : "border-white/[0.06] bg-card hover:border-white/15 hover:bg-white/[0.03]",
              )}
            >
              <span
                className={cn(
                  "relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg sm:size-11",
                  x.icon ? "bg-white/[0.06]" : x.on ? "bg-primary text-primary-foreground" : "bg-primary/15 text-primary",
                )}
              >
                {x.icon ? (
                  <ProductImage src={x.icon} alt="" fill sizes="44px" className="object-cover" />
                ) : (
                  <LayoutGridIcon className="size-5" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm leading-tight font-semibold break-words">{x.name}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
                  {plural(locale, x.offers, dict.category.offers)}
                </span>
              </span>
              <ChevronRightIcon
                className={cn(
                  "hidden size-4 shrink-0 transition-transform group-hover:translate-x-0.5 sm:block",
                  x.on ? "text-primary" : "text-muted-foreground",
                )}
              />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
