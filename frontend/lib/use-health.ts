"use client";

import { useCallback, useEffect, useState } from "react";

import { api } from "./api";
import type { Health } from "./types";

export interface HealthState {
  health: Health | null;
  reachable: boolean;
  refresh: () => void;
}

/**
 * Shared health poll. `reachable` is false when the API itself cannot be
 * reached (network/CORS/5xx), which is different from a reachable API that
 * reports a degraded dependency.
 */
export function useHealth(intervalMs = 30_000): HealthState {
  const [health, setHealth] = useState<Health | null>(null);
  const [reachable, setReachable] = useState(true);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    api<Health>("/api/health")
      .then((value) => {
        if (!active) return;
        setHealth(value);
        setReachable(true);
      })
      .catch(() => {
        if (active) setReachable(false);
      });
    const interval = window.setInterval(() => setTick((value) => value + 1), intervalMs);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [intervalMs, tick]);

  return { health, reachable, refresh };
}
