"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy, X } from "lucide-react";

import { cn } from "@/lib/format";

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  meta,
}: {
  eyebrow?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow ? <div className="mb-2 flex flex-wrap items-center gap-2">{eyebrow}</div> : null}
        <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-fg sm:text-[24px]">{title}</h1>
        {description ? (
          <p className="mt-1.5 max-w-3xl text-[12.5px] leading-relaxed text-muted">{description}</p>
        ) : null}
        {meta ? <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">{meta}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function Card({
  children,
  className,
  as: Tag = "div",
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "section" | "article";
}) {
  return <Tag className={cn("panel", className)}>{children}</Tag>;
}

export function CardHeader({
  title,
  subtitle,
  action,
  icon,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-4 border-b border-line px-4 py-3.5", className)}>
      <div className="flex min-w-0 items-start gap-2.5">
        {icon ? <span className="mt-0.5 text-faint">{icon}</span> : null}
        <div className="min-w-0">
          <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-fg">{title}</h2>
          {subtitle ? <p className="mt-0.5 text-[12px] leading-relaxed text-faint">{subtitle}</p> : null}
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

const badgeTones = {
  neutral: "border-line-strong/70 bg-elevated/70 text-muted",
  accent: "border-accent/25 bg-accent/10 text-accent",
  info: "border-info/25 bg-info/10 text-info",
  warn: "border-warn/25 bg-warn/10 text-warn",
  danger: "border-danger/25 bg-danger/10 text-danger",
  violet: "border-violet/25 bg-violet/10 text-violet",
} as const;

export type BadgeTone = keyof typeof badgeTones;

export function Badge({
  children,
  tone = "neutral",
  className,
  dot,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
  dot?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] font-medium tracking-[0.04em] whitespace-nowrap",
        badgeTones[tone],
        className,
      )}
    >
      {dot ? <span className="h-1.5 w-1.5 rounded-full bg-current" /> : null}
      {children}
    </span>
  );
}

export function Button({
  children,
  variant = "ghost",
  size = "md",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "danger" | "bare";
  size?: "md" | "sm";
}) {
  return (
    <button
      className={cn(
        "btn",
        variant === "primary" && "btn-primary",
        variant === "ghost" && "btn-ghost",
        variant === "danger" && "btn-danger",
        variant === "bare" && "border-transparent bg-transparent text-muted hover:text-fg",
        size === "sm" && "btn-sm",
        "focus-ring",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon,
  delta,
  deltaLabel,
  tone = "neutral",
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  delta?: number | null;
  deltaLabel?: string;
  tone?: "neutral" | "accent" | "warn" | "danger";
}) {
  const valueTone =
    tone === "accent"
      ? "text-accent"
      : tone === "warn"
        ? "text-warn"
        : tone === "danger"
          ? "text-danger"
          : "text-fg";
  const positive = delta !== null && delta !== undefined && delta > 0;
  return (
    <div className="panel group relative overflow-hidden px-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <span className="label-mono">{label}</span>
        {icon ? <span className="text-faint transition-colors group-hover:text-muted">{icon}</span> : null}
      </div>
      <div className={cn("mt-2.5 text-[26px] leading-none font-semibold tracking-[-0.02em] tabular", valueTone)}>
        {value}
      </div>
      <div className="mt-2 flex items-center gap-2 text-[11.5px] text-faint">
        {delta !== null && delta !== undefined ? (
          <span
            className={cn(
              "font-mono text-[10.5px] font-medium",
              delta === 0 ? "text-faint" : positive ? "text-accent" : "text-danger",
            )}
          >
            {positive ? "+" : ""}
            {(delta * 100).toFixed(1)}%
          </span>
        ) : null}
        {deltaLabel ? <span>{deltaLabel}</span> : null}
        {!deltaLabel && delta === null ? <span>—</span> : null}
      </div>
      {hint ? <div className="mt-1.5 text-[11px] text-faint/80">{hint}</div> : null}
    </div>
  );
}

export function ProgressBar({
  value,
  tone = "accent",
  className,
  height = "h-1.5",
}: {
  value: number;
  tone?: "accent" | "warn" | "danger" | "info";
  className?: string;
  height?: string;
}) {
  const colors = {
    accent: "bg-accent",
    warn: "bg-warn",
    danger: "bg-danger",
    info: "bg-info",
  } as const;
  return (
    <div className={cn("w-full overflow-hidden rounded-full bg-line", height, className)}>
      <div
        className={cn("h-full rounded-full transition-[width] duration-500", colors[tone])}
        style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }}
      />
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton rounded-md", className)} />;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-block h-3.5 w-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent",
        className,
      )}
    />
  );
}

export function EmptyState({
  title,
  description,
  icon,
  action,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      {icon ? <div className="mb-3 text-faint/70">{icon}</div> : null}
      <p className="text-[13px] font-medium text-muted">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-[12px] leading-relaxed text-faint">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function CopyButton({
  value,
  label = "Copy",
  className,
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard
          .writeText(value)
          .then(() => setCopied(true))
          .catch(() => setCopied(false));
      }}
      className={cn(
        "focus-ring inline-flex items-center gap-1 rounded-md border border-line-strong/60 bg-raised px-1.5 py-1 font-mono text-[10.5px] text-muted transition hover:text-fg",
        className,
      )}
      title={label}
    >
      {copied ? <Check className="h-3 w-3 text-accent" /> : <Copy className="h-3 w-3" />}
      {copied ? "copied" : "copy"}
    </button>
  );
}

export function ModeBadge({ mode, className }: { mode: "demo" | "live" | null | undefined; className?: string }) {
  if (mode === "live") {
    return (
      <Badge tone="accent" dot className={className}>
        LIVE · GEMINI
      </Badge>
    );
  }
  if (mode === "demo") {
    return (
      <Badge tone="warn" dot className={className}>
        DEMO MODE
      </Badge>
    );
  }
  return (
    <Badge tone="neutral" dot className={className}>
      CONNECTING
    </Badge>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  id,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  id?: string;
  disabled?: boolean;
}) {
  return (
    <label
      htmlFor={id}
      className={cn("flex cursor-pointer items-center justify-between gap-3", disabled && "cursor-not-allowed opacity-50")}
    >
      <span className="text-[12.5px] text-muted">{label}</span>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "focus-ring relative h-[22px] w-[38px] shrink-0 rounded-full border transition-colors",
          checked ? "border-accent/40 bg-accent/25" : "border-line-strong bg-elevated",
        )}
      >
        <span
          className={cn(
            "absolute top-[2px] h-[16px] w-[16px] rounded-full transition-all",
            checked ? "left-[18px] bg-accent" : "left-[2px] bg-faint",
          )}
        />
      </button>
    </label>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div className={cn("inline-flex rounded-lg border border-line-strong/60 bg-base/60 p-0.5", className)}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={cn(
            "focus-ring rounded-[6px] px-2.5 py-1 font-mono text-[10.5px] font-medium tracking-[0.04em] transition",
            value === option.value
              ? "bg-elevated text-fg shadow-[0_1px_0_rgb(255_255_255/0.05)_inset]"
              : "text-faint hover:text-muted",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = "max-w-lg",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6">
      <div className="absolute inset-0 bg-base/80 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          "panel fade-up relative z-10 max-h-[92vh] w-full overflow-y-auto rounded-b-none sm:rounded-xl",
          width,
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <h2 className="text-[14px] font-semibold text-fg">{title}</h2>
            {description ? <p className="mt-1 text-[12px] leading-relaxed text-faint">{description}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="focus-ring rounded-md p-1 text-faint transition hover:bg-elevated hover:text-fg"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer ? <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">{footer}</div> : null}
      </div>
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
  htmlFor,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[11.5px] font-medium text-muted">
        {label}
      </label>
      {children}
      {hint ? <p className="text-[11px] leading-relaxed text-faint">{hint}</p> : null}
    </div>
  );
}
