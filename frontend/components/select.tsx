"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

import { cn } from "@/lib/format";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** Second line inside the menu: what the option actually maps to. */
  hint?: string;
  /** Right-aligned monospace note, e.g. a status or model count. */
  meta?: string;
  /** Leading glyph shown on the trigger and in the menu. */
  icon?: ReactNode;
}

interface SelectProps<T extends string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  /** Screen-reader name for the trigger. */
  label: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  menuWidth?: number;
  size?: "sm" | "md";
  placeholder?: string;
}

const MENU_GAP = 6;
const VIEWPORT_MARGIN = 12;
const PREFERRED_MAX_HEIGHT = 380;

/**
 * A listbox-style select that renders its menu in a portal, so it is never
 * clipped by an `overflow-hidden` card and can flip above the trigger.
 *
 * Keyboard: Enter/Space/Arrow opens, Up/Down moves, Home/End jump, Enter
 * selects, Escape closes, Tab closes.
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  id,
  disabled = false,
  className,
  menuWidth,
  size = "md",
  placeholder = "Select…",
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [position, setPosition] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedIndex = useMemo(
    () => options.findIndex((option) => option.value === value),
    [options, value],
  );
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const measure = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - MENU_GAP - VIEWPORT_MARGIN;
    const above = rect.top - MENU_GAP - VIEWPORT_MARGIN;
    const openUp = below < 180 && above > below;
    const available = Math.max(140, openUp ? above : below);
    const maxWidth = Math.max(160, window.innerWidth - VIEWPORT_MARGIN * 2);
    const width = Math.min(Math.max(menuWidth ?? rect.width, 240), maxWidth);
    setPosition({
      top: openUp ? undefined : rect.bottom + MENU_GAP,
      bottom: openUp ? window.innerHeight - rect.top + MENU_GAP : undefined,
      left: Math.min(
        Math.max(VIEWPORT_MARGIN, rect.left),
        window.innerWidth - width - VIEWPORT_MARGIN,
      ),
      width,
      maxHeight: Math.min(PREFERRED_MAX_HEIGHT, available),
    });
  }, [menuWidth]);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    measure();
    const onChange2 = () => measure();
    window.addEventListener("resize", onChange2);
    window.addEventListener("scroll", onChange2, true);
    return () => {
      window.removeEventListener("resize", onChange2);
      window.removeEventListener("scroll", onChange2, true);
    };
  }, [open, measure]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    const frame = window.requestAnimationFrame(() => listRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const listboxId = id ? `${id}-listbox` : undefined;

  useEffect(() => {
    if (!open) return;
    const activeOption = options[activeIndex];
    if (!activeOption) return;
    const node = document.getElementById(
      `${listboxId ?? "select"}-opt-${activeOption.value}`,
    );
    node?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, options, listboxId]);

  const choose = useCallback(
    (option: SelectOption<T>) => {
      onChange(option.value);
      close(true);
    },
    [close, onChange],
  );

  function onTriggerKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setOpen(true);
    }
  }

  function onListKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      close(false);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((index) => (index + delta + options.length) % options.length);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(options.length - 1);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const option = options[activeIndex];
      if (option) choose(option);
    }
  }

  const compact = size === "sm";

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={label}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={onTriggerKeyDown}
        className={cn(
          "focus-ring group relative flex w-full items-center gap-2 rounded-lg border text-left transition-all duration-150",
          compact ? "px-2.5 py-[7px] text-[12px]" : "px-3 py-2 text-[13px]",
          open
            ? "border-accent/50 bg-base/90 shadow-[0_0_0_3px_rgb(94_234_212/0.10),inset_0_1px_0_rgb(255_255_255/0.04)]"
            : "border-line-strong/70 bg-gradient-to-b from-raised/80 to-base/70 shadow-[inset_0_1px_0_rgb(255_255_255/0.03)] hover:border-line-strong hover:from-elevated/70 hover:to-base/80",
          disabled && "cursor-not-allowed opacity-50",
          className,
        )}
      >
        {selected?.icon ? (
          <span
            className={cn(
              "grid shrink-0 place-items-center rounded-md border transition-colors",
              compact ? "h-[18px] w-[18px]" : "h-5 w-5",
              open
                ? "border-accent/35 bg-accent/10 text-accent"
                : "border-line/70 bg-base/40 text-faint group-hover:text-muted",
            )}
          >
            {selected.icon}
          </span>
        ) : null}
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            selected ? "text-fg" : "text-faint",
            selected && !compact ? "font-mono text-[12px]" : "",
          )}
        >
          {selected?.label ?? placeholder}
        </span>
        {selected?.meta ? (
          <span className="hidden shrink-0 rounded border border-line-strong/60 bg-base/50 px-1 py-px font-mono text-[9px] tracking-wide text-faint sm:inline">
            {selected.meta}
          </span>
        ) : null}
        <span
          className={cn(
            "grid shrink-0 place-items-center rounded-md border transition-all duration-150",
            compact ? "h-[18px] w-[18px]" : "h-5 w-5",
            open
              ? "border-accent/40 bg-accent/10 text-accent"
              : "border-line/70 bg-base/40 text-faint group-hover:border-line-strong group-hover:text-muted",
          )}
        >
          <ChevronDown
            className={cn(
              "h-3 w-3 transition-transform duration-200",
              open && "rotate-180",
            )}
          />
        </span>
      </button>

      {open && position && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              className="select-menu fixed z-[80] overflow-hidden rounded-xl border border-line-strong/80 bg-panel/95 shadow-[0_30px_70px_-20px_rgb(0_0_0/0.95),0_8px_20px_-12px_rgb(0_0_0/0.7),0_1px_0_rgb(255_255_255/0.06)_inset] backdrop-blur-xl"
              style={{
                top: position.top,
                bottom: position.bottom,
                left: position.left,
                width: position.width,
              }}
            >
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-accent/50 to-transparent"
              />
              <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
                <span className="font-mono text-[9px] font-medium tracking-[0.14em] text-faint uppercase">
                  {label}
                </span>
                <span className="font-mono text-[9px] text-faint/80">
                  {options.length} {options.length === 1 ? "option" : "options"}
                </span>
              </div>
              <div className="px-1.5 pb-1.5">
                <div
                  ref={listRef}
                  role="listbox"
                  id={listboxId}
                  aria-label={label}
                  aria-activedescendant={
                    options[activeIndex] ? `${listboxId ?? "select"}-opt-${options[activeIndex].value}` : undefined
                  }
                  tabIndex={-1}
                  onKeyDown={onListKeyDown}
                  className="no-scrollbar overflow-y-auto pr-0.5 outline-none"
                  style={{ maxHeight: Math.max(72, position.maxHeight - 40) }}
                >
                  {options.map((option, index) => {
                    const isSelected = option.value === value;
                    const isActive = index === activeIndex;
                    return (
                      <div
                        key={option.value}
                        id={`${listboxId ?? "select"}-opt-${option.value}`}
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => choose(option)}
                        className={cn(
                          "group/option relative flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 transition-colors duration-100",
                          isActive
                            ? "bg-elevated/90 shadow-[0_1px_0_rgb(255_255_255/0.04)_inset]"
                            : "bg-transparent",
                          isSelected && "bg-accent/[0.08]",
                          isSelected && isActive && "bg-accent/[0.12]",
                        )}
                      >
                        {isSelected ? (
                          <span className="absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-full bg-accent" />
                        ) : null}
                        {option.icon ? (
                          <span
                            className={cn(
                              "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border transition-colors",
                              isSelected
                                ? "border-accent/35 bg-accent/10 text-accent"
                                : "border-line/70 bg-base/50 text-faint group-hover/option:border-line-strong group-hover/option:text-muted",
                            )}
                          >
                            {option.icon}
                          </span>
                        ) : null}
                        <div className="min-w-0 flex-1">
                          <p
                            className={cn(
                              "truncate font-mono text-[12px]",
                              isSelected ? "text-accent" : "text-fg",
                            )}
                          >
                            {option.label}
                          </p>
                          {option.hint ? (
                            <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug text-faint">{option.hint}</p>
                          ) : null}
                        </div>
                        {option.meta ? (
                          <span className="mt-0.5 shrink-0 rounded border border-line-strong/60 bg-base/50 px-1 py-px font-mono text-[9px] tracking-wide text-faint">
                            {option.meta}
                          </span>
                        ) : null}
                        <span
                          className={cn(
                            "mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border transition-colors",
                            isSelected
                              ? "border-accent/50 bg-accent/15 text-accent"
                              : "border-line/80 text-transparent group-hover/option:border-line-strong",
                          )}
                        >
                          <Check className="h-2.5 w-2.5" strokeWidth={3} />
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
