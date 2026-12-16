"use client";

import Link from "next/link";
import { ArrowRight, Info, Sparkles, TriangleAlert } from "lucide-react";

import { cn } from "@/lib/format";
import type { PublicSettings } from "@/lib/types";

export function DemoBanner({ settings }: { settings: PublicSettings | null }) {
  if (!settings) return null;
  if (settings.mode === "live") {
    return (
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-accent/20 bg-accent/[0.045] px-3.5 py-2.5">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
        <p className="text-[12px] text-muted">
          <span className="font-medium text-accent">Live mode.</span> Requests are sent to Google Gemini through
          the model service. Cost figures are estimates, not invoices.
        </p>
      </div>
    );
  }
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warn/20 bg-warn/[0.045] px-3.5 py-2.5">
      <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-warn" />
      <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-muted">
        <span className="font-medium text-warn">Demo mode.</span> No Gemini request is made. Replies are
        written locally and clearly labelled. Sign-in checks, request limits, budgets and logging still run for
        real. Set <code className="rounded bg-base/70 px-1 py-0.5 font-mono text-[10.5px] text-fg">GEMINI_API_KEY</code>{" "}
        to switch to live.
      </p>
      <Link
        href="/playground"
        className="focus-ring inline-flex items-center gap-1 font-mono text-[10.5px] text-warn hover:text-fg"
      >
        try it <ArrowRight className="h-3 w-3" />
      </Link>
    </div>
  );
}

export function InfoNote({
  children,
  tone = "neutral",
  className,
}: {
  children: React.ReactNode;
  tone?: "neutral" | "warn" | "info";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[11.5px] leading-relaxed",
        tone === "warn" && "border-warn/20 bg-warn/[0.035] text-muted",
        tone === "info" && "border-info/20 bg-info/[0.035] text-muted",
        tone === "neutral" && "border-line/80 bg-raised/40 text-faint",
        className,
      )}
    >
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
      <div>{children}</div>
    </div>
  );
}
