"use client";

import "./historyGuard";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import Link from "next/link";
import { Settings } from "lucide-react";
import { usePathname } from "next/navigation";
import { Fragment, type ReactNode, useEffect, useRef } from "react";
import { NAV_TOOLS } from "./navTools";

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  // On a phone the sidebar is a strip that scrolls sideways: bring the current page's link into view.
  const sidebarRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const strip = sidebarRef.current;
    const link = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!strip || !link || strip.scrollWidth <= strip.clientWidth) return;
    const box = strip.getBoundingClientRect();
    const at = link.getBoundingClientRect();
    strip.scrollLeft += at.left + at.width / 2 - (box.left + box.width / 2);
  }, [pathname]);

  // A file dropped just outside an upload box would otherwise make the browser open it,
  // replacing the page and losing unsaved work. Upload boxes still receive their own drops.
  useEffect(() => {
    const blockStrayFileDrop = (event: DragEvent) => {
      if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", blockStrayFileDrop);
    window.addEventListener("drop", blockStrayFileDrop);
    return () => {
      window.removeEventListener("dragover", blockStrayFileDrop);
      window.removeEventListener("drop", blockStrayFileDrop);
    };
  }, []);

  // A TV showing a digital sign gets the bare page: no sidebar, nothing to click, and no analytics
  // (their scripts would ask a TV that can't sign in for the app's password, and would count a
  // screen left on all day as visits).
  if (pathname?.startsWith("/screen/")) return <>{children}</>;

  return (
    <div className="shell">
      <aside className="sidebar" ref={sidebarRef}>
        <Link href="/" className="sidebar-brand">
          <span className="sidebar-brand-mark" aria-hidden>
            EC
          </span>
          <span>Event Collateral</span>
        </Link>
        <nav className="sidebar-nav" aria-label="Tools">
          {NAV_TOOLS.map((tool) => {
            const inChild = tool.children?.some((c) => pathname === c.href || pathname?.startsWith(`${c.href}/`));
            const active = !inChild && (pathname === tool.href || pathname?.startsWith(`${tool.href}/`));
            const Icon = tool.icon;
            return (
              <Fragment key={tool.href}>
                <Link
                  href={tool.href}
                  className={active ? "sidebar-link sidebar-link--active" : "sidebar-link"}
                  aria-current={active ? "page" : undefined}
                  style={{ ["--tool-color" as string]: tool.color }}
                >
                  <Icon size={18} className="sidebar-link-icon" aria-hidden />
                  <span>{tool.shortName}</span>
                </Link>
                {tool.children?.map((child) => {
                  const childActive = pathname === child.href || pathname?.startsWith(`${child.href}/`);
                  return (
                    <Link
                      key={child.href}
                      href={child.href}
                      className={childActive ? "sidebar-link sidebar-sublink sidebar-link--active" : "sidebar-link sidebar-sublink"}
                      aria-current={childActive ? "page" : undefined}
                      style={{ ["--tool-color" as string]: tool.color }}
                    >
                      <span>{child.name}</span>
                    </Link>
                  );
                })}
              </Fragment>
            );
          })}
        </nav>
        <nav className="sidebar-nav sidebar-foot" aria-label="Settings">
          <Link
            href="/settings"
            className={pathname?.startsWith("/settings") ? "sidebar-link sidebar-link--active" : "sidebar-link"}
            aria-current={pathname?.startsWith("/settings") ? "page" : undefined}
          >
            <Settings size={18} className="sidebar-link-icon" aria-hidden />
            <span>Settings</span>
          </Link>
        </nav>
      </aside>
      <div className="shell-main">{children}</div>
      <Analytics />
      <SpeedInsights />
    </div>
  );
}
