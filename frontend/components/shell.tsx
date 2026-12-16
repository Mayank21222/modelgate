"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Activity,
  Boxes,
  ChartColumn,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  ScrollText,
  Settings,
  ShieldCheck,
  SquareTerminal,
  TriangleAlert,
  X,
} from "lucide-react";

import { API_URL } from "@/lib/api";
import { cn } from "@/lib/format";
import { useHealth } from "@/lib/use-health";
import { AdminLoginCard, useAdminSession } from "@/components/admin";
import { ThemeToggle } from "@/components/theme";

type NavItem = {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  adminOnly?: boolean;
};

const NAV: { label: string; items: NavItem[] }[] = [
  {
    label: "Monitor",
    items: [
      { href: "/", label: "Overview", icon: LayoutDashboard },
      { href: "/playground", label: "Playground", icon: SquareTerminal, adminOnly: true },
      { href: "/logs", label: "Request logs", icon: ScrollText },
    ],
  },
  {
    label: "Manage",
    items: [
      { href: "/models", label: "Models", icon: Boxes },
      { href: "/teams", label: "Teams & keys", icon: KeyRound },
    ],
  },
  {
    label: "Usage",
    items: [{ href: "/usage", label: "Usage", icon: ChartColumn }],
  },
];

const UTILITY = { href: "/settings", label: "Settings", icon: Settings };

function LogoMark() {
  return (
    <span className="relative grid h-8 w-8 place-items-center rounded-lg border border-accent/25 bg-gradient-to-br from-accent/25 to-accent/5 text-accent shadow-[0_0_24px_-8px_rgb(94_234_212/0.55)]">
      <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" aria-hidden>
        <path d="M4 18V9.5a3.5 3.5 0 0 1 3.5-3.5H12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <path d="M20 6v8.5a3.5 3.5 0 0 1-3.5 3.5H12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <path d="M8.5 12h7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <circle cx="12" cy="12" r="1.4" fill="currentColor" />
      </svg>
    </span>
  );
}

function NavLink({
  href,
  label,
  icon: Icon,
  active,
  onClick,
}: {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  active: boolean;
  onClick?: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "focus-ring group relative flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[12.5px] transition-colors",
        active
          ? "bg-accent/[0.07] text-fg"
          : "text-muted hover:bg-white/[0.03] hover:text-fg",
      )}
    >
      {active ? (
        <span className="absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-full bg-accent" />
      ) : null}
      <Icon
        className={cn(
          "h-[15px] w-[15px] shrink-0 transition-colors",
          active ? "text-accent" : "text-faint group-hover:text-muted",
        )}
        strokeWidth={1.7}
      />
      {label}
    </Link>
  );
}

function HealthPill() {
  const { health, reachable } = useHealth();

  const ok = health?.status === "ok" && reachable;
  const label = !reachable ? "API unreachable" : ok ? "All systems nominal" : "Degraded";
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line/80 bg-raised/50 px-2.5 py-2">
      <span
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          !reachable ? "bg-danger" : ok ? "bg-accent live-dot" : "bg-warn",
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[11px] font-medium text-muted">{label}</p>
        <p className="mt-0.5 flex items-center gap-1 font-mono text-[9.5px] tracking-wide text-faint">
          {health ? (
            <>
              <span>{health.mode === "demo" ? "DEMO" : "LIVE"}</span>
              <span className="text-line-strong">/</span>
              <span>{health.checks.litellm.status === "reachable" ? "MODEL SERVICE OK" : "MODEL SERVICE OFF"}</span>
            </>
          ) : (
            <span>{reachable ? "CHECKING…" : "NO RESPONSE"}</span>
          )}
        </p>
      </div>
      {health?.mode === "demo" ? (
        <span className="rounded border border-warn/25 bg-warn/10 px-1 font-mono text-[9px] text-warn">SIM</span>
      ) : null}
    </div>
  );
}

const DOCS_URL = "https://github.com/Mayank21222/modelgate/blob/main/docs/DEPLOYMENT.md";

export function ConnectionBanner() {
  const { reachable, refresh } = useHealth(20_000);
  if (reachable) return null;
  return (
    <div className="mb-4 flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border border-danger/25 bg-danger/[0.05] px-3.5 py-2.5">
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />
      <div className="min-w-0 flex-1">
        <p className="text-[12px] text-muted">
          <span className="font-medium text-danger">Dashboard cannot reach the gateway API.</span> Every panel needs
          the FastAPI service plus PostgreSQL, Redis and the model proxy. The browser is calling{" "}
          <code className="rounded bg-base/70 px-1 py-0.5 font-mono text-[10.5px] text-fg">{API_URL}</code>.
        </p>
        <p className="mt-1 text-[11px] text-faint">
          Operator fix: deploy the API (see the deployment guide), then set{" "}
          <code className="rounded bg-base/70 px-1 py-0.5 font-mono text-[10.5px]">NEXT_PUBLIC_API_URL</code> to its
          public HTTPS URL, add this dashboard origin to the API&apos;s{" "}
          <code className="rounded bg-base/70 px-1 py-0.5 font-mono text-[10.5px]">CORS_ORIGINS</code> and redeploy.
        </p>
      </div>
      <div className="flex items-center gap-3">
        <a
          href={DOCS_URL}
          target="_blank"
          rel="noreferrer"
          className="focus-ring font-mono text-[10.5px] text-faint underline decoration-line-strong underline-offset-2 hover:text-fg"
        >
          deployment guide
        </a>
        <button
          type="button"
          onClick={refresh}
          className="focus-ring rounded-md border border-line-strong/60 px-2 py-1 font-mono text-[10.5px] text-muted hover:text-fg"
        >
          retry
        </button>
      </div>
    </div>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const admin = useAdminSession();
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
  const navGroups = NAV.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.adminOnly || admin.isAdmin),
  }));

  const renderSidebar = (mobile = false) => (
    <div className="flex h-full flex-col">
      <div className={cn("flex items-center gap-2.5 px-4 py-4", mobile && "pr-11")}>
        <LogoMark />
        <div className="leading-tight">
          <p className="text-[13.5px] font-semibold tracking-[-0.01em] text-fg">ModelGate</p>
          <p className="font-mono text-[9px] tracking-[0.16em] text-faint uppercase">AI Gateway</p>
        </div>
        <span className="ml-auto rounded border border-line-strong/60 px-1 py-0.5 font-mono text-[9px] text-faint">
          v0.1
        </span>
      </div>

      <nav aria-label="Main navigation" className="flex-1 space-y-5 overflow-y-auto px-2.5 pt-2 pb-4">
        {navGroups.map((group) => (
          <div key={group.label}>
            <p className="px-2.5 pb-1.5 font-mono text-[9px] font-medium tracking-[0.16em] text-faint/80 uppercase">
              {group.label}
            </p>
            <div className="space-y-0.5">
              {group.items.map((item) => (
                <NavLink
                  key={item.href}
                  {...item}
                  active={isActive(item.href)}
                  onClick={() => setMobileOpen(false)}
                />
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="space-y-2 border-t border-line p-2.5">
        <NavLink {...UTILITY} active={isActive(UTILITY.href)} onClick={() => setMobileOpen(false)} />
        <div className="flex items-center justify-between gap-2 rounded-lg border border-line/80 bg-raised/50 px-2.5 py-1.5">
          <span className="font-mono text-[9px] tracking-[0.1em] text-faint uppercase">
            {admin.isAdmin ? "ADMIN SESSION" : "READ-ONLY VIEWER"}
          </span>
          <button
            type="button"
            onClick={admin.logout}
            className="focus-ring inline-flex items-center gap-1 rounded border border-line-strong/60 px-1.5 py-0.5 font-mono text-[9.5px] text-muted transition hover:text-danger"
          >
            <LogOut className="h-2.5 w-2.5" /> sign out
          </button>
        </div>
        <ThemeToggle />
        <HealthPill />
        <p className="px-1 font-mono text-[9px] leading-relaxed tracking-wide text-faint/70">
          ModelGate · Gemini
          <br />
          <span className="flex items-center gap-1 pt-1">
            <ShieldCheck className="h-2.5 w-2.5" /> keys hidden · messages not stored
          </span>
        </p>
      </div>
    </div>
  );

  if (!admin.ready) {
    return (
      <div className="grid min-h-screen place-items-center px-4 text-[12px] text-faint">
        Checking dashboard session…
      </div>
    );
  }

  if (!admin.isAuthenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <main id="main-content" tabIndex={-1} className="w-full max-w-md outline-none">
          <div className="panel overflow-hidden">
            <div className="flex items-center gap-3 border-b border-line px-5 py-4">
              <LogoMark />
              <div className="leading-tight">
                <h1 className="text-[15px] font-semibold tracking-[-0.01em] text-fg">
                  Dashboard sign-in
                </h1>
                <p className="mt-0.5 font-mono text-[9px] tracking-[0.14em] text-faint uppercase">
                  ModelGate dashboard
                </p>
              </div>
              <div className="ml-auto">
                <ThemeToggle compact />
              </div>
            </div>
            <div className="space-y-3 px-5 py-5">
              <p className="text-[12px] leading-relaxed text-muted">
                Team budgets, key prefixes, request logs and analytics require a dashboard
                session. Sign in as administrator or read-only viewer.
              </p>
              <AdminLoginCard onLogin={admin.login} />
              <p className="font-mono text-[9.5px] leading-relaxed text-faint">
                ACCESS IS CHECKED ON THE SERVER · SESSION ENDS WHEN THE TAB CLOSES
              </p>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen lg:flex">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[228px] border-r border-line bg-panel/45 backdrop-blur-xl lg:block">
        {renderSidebar()}
      </aside>

      {mobileOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-base/80 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
          <aside
            id="mobile-navigation"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="absolute inset-y-0 left-0 w-[250px] border-r border-line bg-panel shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation"
              className="focus-ring absolute top-4 right-3 rounded-md p-1 text-faint hover:text-fg"
            >
              <X className="h-4 w-4" />
            </button>
            {renderSidebar(true)}
          </aside>
        </div>
      ) : null}

      <div className="min-w-0 flex-1 lg:pl-[228px]">
        <header className="sticky top-0 z-20 flex h-12 items-center gap-3 border-b border-line bg-base/75 px-4 backdrop-blur-xl lg:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
            aria-controls="mobile-navigation"
            className="focus-ring rounded-md p-1 text-muted hover:text-fg"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex items-center gap-2">
            <LogoMark />
            <span className="text-[13px] font-semibold">ModelGate</span>
          </div>
          <Activity className="ml-auto h-4 w-4 text-faint" />
        </header>
        <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[1500px] px-4 py-6 outline-none sm:px-6 lg:px-8 lg:py-8">
          <ConnectionBanner />
          {children}
        </main>
        <footer className="mx-auto flex w-full max-w-[1500px] flex-wrap items-center justify-between gap-2 border-t border-line/70 px-4 py-4 text-[10.5px] text-faint sm:px-6 lg:px-8">
          <span className="font-mono tracking-wide">MODELGATE · A SIMPLER WAY TO MANAGE AI REQUESTS</span>
          <span>
            Gemini is called on the server only. Demo replies are labelled and never shown as real model
            output.
          </span>
        </footer>
      </div>
    </div>
  );
}
