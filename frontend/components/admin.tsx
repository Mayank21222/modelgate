"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, LockKeyhole, LogOut, ShieldCheck } from "lucide-react";

import {
  api,
  clearAdminSession,
  errorMessage,
  getAdminExpiry,
  getAdminRole,
  getAdminToken,
  setAdminSession,
  SESSION_EVENT,
  type DashboardRole,
} from "@/lib/api";
import { formatDate } from "@/lib/format";
import { Badge, Button, Field } from "@/components/ui";

interface LoginResponse {
  access_token: string;
  token_type: string;
  expires_at: string;
  scope: string;
}

export function useAdminSession() {
  const [token, setToken] = useState<string | null>(null);
  const [expiry, setExpiry] = useState<string | null>(null);
  const [role, setRole] = useState<DashboardRole | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const sync = () => {
      setToken(getAdminToken());
      setExpiry(getAdminExpiry());
      setRole(getAdminRole());
    };
    sync();
    setReady(true);
    window.addEventListener(SESSION_EVENT, sync);
    return () => window.removeEventListener(SESSION_EVENT, sync);
  }, []);

  const login = useCallback(async (password: string) => {
    const response = await api<LoginResponse>("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    });
    const nextRole: DashboardRole = response.scope === "viewer" ? "viewer" : "admin";
    setAdminSession(response.access_token, response.expires_at, nextRole);
    setToken(response.access_token);
    setExpiry(response.expires_at);
    setRole(nextRole);
    return response;
  }, []);

  const logout = useCallback(() => {
    clearAdminSession();
    setToken(null);
    setExpiry(null);
    setRole(null);
  }, []);

  return {
    token,
    expiry,
    role,
    ready,
    isAdmin: role === "admin",
    isAuthenticated: Boolean(token && role),
    login,
    logout,
  };
}

export function AdminLoginCard({
  onLogin,
  compact,
}: {
  onLogin: (password: string) => Promise<unknown>;
  compact?: boolean;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!password || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onLogin(password);
      setPassword("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className={compact ? "flex flex-wrap items-end gap-2" : "space-y-3"}>
      <div className={compact ? "min-w-[200px] flex-1" : ""}>
        <Field label="Dashboard password" htmlFor="admin-password">
          <div className="relative">
            <LockKeyhole className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
            <input
              id="admin-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Admin or viewer password"
              className="input pl-8"
            />
          </div>
        </Field>
      </div>
      <Button type="submit" variant="primary" disabled={submitting || !password} className="h-[34px]">
        {submitting ? "Signing in…" : "Sign in"}
        <KeyRound className="h-3.5 w-3.5" />
      </Button>
      {error ? <p role="alert" className="w-full text-[11.5px] text-danger">{error}</p> : null}
    </form>
  );
}

export function AdminSessionBar({
  isAdmin,
  role,
  expiry,
  onLogout,
}: {
  isAdmin: boolean;
  role?: DashboardRole | null;
  expiry: string | null;
  onLogout: () => void;
}) {
  const viewer = role === "viewer";
  if (!isAdmin && !viewer) {
    return (
      <Badge tone="neutral" dot>
        READ-ONLY
      </Badge>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone={isAdmin ? "accent" : "neutral"} dot>
        {isAdmin ? "ADMIN SESSION" : "VIEWER · READ-ONLY"}
      </Badge>
      <span className="font-mono text-[10px] text-faint">expires {formatDate(expiry)}</span>
      <button
        type="button"
        onClick={onLogout}
        className="focus-ring inline-flex items-center gap-1 rounded border border-line-strong/60 px-1.5 py-0.5 font-mono text-[10px] text-muted transition hover:text-danger"
      >
        <LogOut className="h-2.5 w-2.5" /> sign out
      </button>
    </div>
  );
}

export function AdminGate({
  isAdmin,
  role,
  expiry,
  onLogin,
  onLogout,
  title = "Administrator access required",
  description = "Read-only viewer access needs the viewer password. Creating teams, issuing keys and changing budgets requires the administrator password configured on the backend.",
}: {
  isAdmin: boolean;
  role?: DashboardRole | null;
  expiry: string | null;
  onLogin: (password: string) => Promise<unknown>;
  onLogout: () => void;
  title?: string;
  description?: string;
}) {
  if (isAdmin) {
    return (
      <div className="panel mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-4 w-4 text-accent" />
          <div>
            <p className="text-[12.5px] font-medium text-fg">Administrator session active</p>
            <p className="text-[11px] text-faint">Mutations are enabled and audit-logged.</p>
          </div>
        </div>
        <AdminSessionBar isAdmin role={role} expiry={expiry} onLogout={onLogout} />
      </div>
    );
  }
  if (role === "viewer") {
    return (
      <div className="panel mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <LockKeyhole className="h-4 w-4 text-warn" />
          <div>
            <p className="text-[12.5px] font-medium text-fg">Read-only viewer session active</p>
            <p className="text-[11px] text-faint">
              You can view teams, budgets and keys. Creating, editing and revoking need an administrator session.
            </p>
          </div>
        </div>
        <AdminSessionBar isAdmin={false} role={role} expiry={expiry} onLogout={onLogout} />
      </div>
    );
  }
  return (
    <div className="panel mb-4 overflow-hidden">
      <div className="border-b border-line bg-warn/[0.04] px-4 py-3">
        <p className="flex items-center gap-2 text-[12.5px] font-medium text-fg">
          <LockKeyhole className="h-3.5 w-3.5 text-warn" /> {title}
        </p>
        <p className="mt-1 max-w-3xl text-[11.5px] leading-relaxed text-faint">{description}</p>
      </div>
      <div className="px-4 py-3.5">
        <AdminLoginCard onLogin={onLogin} compact />
        <p className="mt-2 font-mono text-[10px] text-faint/80">
          Access is checked on the server. Passwords are never stored in the browser or returned by the API.
        </p>
      </div>
    </div>
  );
}
