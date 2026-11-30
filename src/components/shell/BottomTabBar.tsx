"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell } from "lucide-react";
import { cn } from "@/lib/utils";
import { MOBILE_NAV_ITEMS } from "./nav-items";

/**
 * Bottom tab bar — mobile-only navigation. Fixed to the bottom of the
 * viewport, shows the first 4-5 nav items with an icon + short label.
 *
 * Hidden on sm+ screens where the sidebar takes over.
 */
export function BottomTabBar() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Mobile navigation"
      className="fixed bottom-0 inset-x-0 z-30 border-t border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:hidden"
    >
      <div className="grid h-14 grid-cols-6">
        {MOBILE_NAV_ITEMS.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 text-[11px] font-medium leading-none",
                active
                  ? "text-primary"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <Icon className="size-5 shrink-0" aria-hidden="true" />
              <span className="w-full truncate text-center">{item.shortLabel ?? item.label}</span>
            </Link>
          );
        })}
        {/* Final slot: notifications (always visible on mobile bottom bar) */}
        <Link
          href="/app/notifications"
          aria-label="Notifications"
          className="flex min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 text-[11px] font-medium leading-none text-muted-foreground hover:bg-accent/60 hover:text-foreground"
        >
          <Bell className="size-5 shrink-0" aria-hidden="true" />
          <span className="w-full truncate text-center">Alerts</span>
        </Link>
      </div>
    </nav>
  );
}
