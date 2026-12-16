"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

const THEME_KEY = "modelgate.theme";

type Theme = "dark" | "light";

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const [theme, setTheme] = useState<Theme>("dark");

  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
  }, []);

  function toggle() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    window.localStorage.setItem(THEME_KEY, next);
    setTheme(next);
  }

  const label = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className={
        compact
          ? "focus-ring rounded-lg border border-line-strong/60 bg-raised/50 p-2 text-muted transition hover:text-fg"
          : "focus-ring flex w-full items-center gap-2 rounded-lg border border-line/80 bg-raised/50 px-2.5 py-2 text-[11px] font-medium text-muted transition hover:text-fg"
      }
    >
      {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
      {compact ? null : <span>{theme === "dark" ? "Light theme" : "Dark theme"}</span>}
    </button>
  );
}
