export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(
  /\/$/,
  "",
);

const TOKEN_KEY = "modelgate.admin.token";
const EXPIRY_KEY = "modelgate.admin.expiry";
const ROLE_KEY = "modelgate.admin.role";

export type DashboardRole = "admin" | "viewer";

export const SESSION_EVENT = "modelgate:session-changed";

export function notifySessionChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SESSION_EVENT));
}

export class ApiError extends Error {
  status: number;
  code: string | null;
  requestId: string | null;
  detail: unknown;

  constructor(
    message: string,
    status: number,
    code: string | null = null,
    requestId: string | null = null,
    detail: unknown = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.detail = detail;
  }
}

export function getAdminToken(): string | null {
  if (typeof window === "undefined") return null;
  const token = window.sessionStorage.getItem(TOKEN_KEY);
  const expiry = window.sessionStorage.getItem(EXPIRY_KEY);
  if (token && expiry && new Date(expiry).getTime() < Date.now()) {
    window.sessionStorage.removeItem(TOKEN_KEY);
    window.sessionStorage.removeItem(EXPIRY_KEY);
    window.sessionStorage.removeItem(ROLE_KEY);
    return null;
  }
  return token;
}

export function getAdminRole(): DashboardRole | null {
  if (typeof window === "undefined") return null;
  if (!getAdminToken()) return null;
  const role = window.sessionStorage.getItem(ROLE_KEY);
  return role === "viewer" ? "viewer" : "admin";
}

export function setAdminSession(
  token: string,
  expiresAt: string,
  role: DashboardRole = "admin",
) {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(TOKEN_KEY, token);
  window.sessionStorage.setItem(EXPIRY_KEY, expiresAt);
  window.sessionStorage.setItem(ROLE_KEY, role === "viewer" ? "viewer" : "admin");
  notifySessionChanged();
}

export function clearAdminSession() {
  if (typeof window === "undefined") return;
  window.sessionStorage.removeItem(TOKEN_KEY);
  window.sessionStorage.removeItem(EXPIRY_KEY);
  window.sessionStorage.removeItem(ROLE_KEY);
  notifySessionChanged();
}

export function getAdminExpiry(): string | null {
  if (typeof window === "undefined") return null;
  return window.sessionStorage.getItem(EXPIRY_KEY);
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function api<T>(
  path: string,
  init: RequestInit = {},
  options: { admin?: boolean; signal?: AbortSignal } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) headers.set("Content-Type", "application/json");
  const token = getAdminToken();
  // Dashboard read and write endpoints require the dashboard session. Attach it
  // to every API call when present; the login endpoint simply ignores it.
  if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers,
    cache: "no-store",
    signal: options.signal,
  });
  if (response.status === 401 && token && path !== "/api/admin/login") {
    clearAdminSession();
    notifySessionChanged();
  }
  const body = await parseBody(response);
  if (!response.ok) {
    const errorObj =
      body && typeof body === "object" && "error" in body
        ? (body as { error: { message?: string; code?: string }; request_id?: string }).error
        : null;
    const detail =
      body && typeof body === "object" && "detail" in body
        ? String((body as { detail: unknown }).detail)
        : null;
    throw new ApiError(
      errorObj?.message || detail || `Request failed with HTTP ${response.status}`,
      response.status,
      errorObj?.code ?? null,
      body && typeof body === "object" && "request_id" in body
        ? String((body as { request_id: unknown }).request_id)
        : null,
      body,
    );
  }
  return body as T;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}
