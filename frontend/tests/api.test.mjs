import assert from "node:assert/strict";
import test from "node:test";

class FakeStorage {
  constructor() {
    this.values = new Map();
  }
  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }
  setItem(key, value) {
    this.values.set(key, String(value));
  }
  removeItem(key) {
    this.values.delete(key);
  }
}

class FakeWindow extends EventTarget {
  constructor() {
    super();
    this.sessionStorage = new FakeStorage();
  }
}

globalThis.window = new FakeWindow();
globalThis.fetch = async () => new Response("{}", { status: 200 });

const {
  api,
  clearAdminSession,
  getAdminRole,
  getAdminToken,
  setAdminSession,
  SESSION_EVENT,
} = await import("../lib/api.ts");

test("admin session is stored and read from session storage", () => {
  clearAdminSession();
  setAdminSession("token-123", "2099-01-01T00:00:00Z");
  assert.equal(getAdminToken(), "token-123");
  clearAdminSession();
  assert.equal(getAdminToken(), null);
});

test("expired admin sessions are ignored", () => {
  clearAdminSession();
  setAdminSession("expired-token", "2000-01-01T00:00:00Z", "viewer");
  assert.equal(getAdminToken(), null);
  assert.equal(getAdminRole(), null);
});

test("viewer sessions keep their read-only role", () => {
  clearAdminSession();
  setAdminSession("viewer-token", "2099-01-01T00:00:00Z", "viewer");
  assert.equal(getAdminToken(), "viewer-token");
  assert.equal(getAdminRole(), "viewer");
  clearAdminSession();
  assert.equal(getAdminRole(), null);
});

test("dashboard API calls attach the admin token automatically", async () => {
  clearAdminSession();
  setAdminSession("read-token", "2099-01-01T00:00:00Z");
  let seenAuthorization = null;
  globalThis.fetch = async (_url, init) => {
    seenAuthorization = new Headers(init.headers).get("Authorization");
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  await api("/api/teams");
  assert.equal(seenAuthorization, "Bearer read-token");
});

test("a 401 response clears the session and emits a session event", async () => {
  clearAdminSession();
  setAdminSession("stale-token", "2099-01-01T00:00:00Z");
  let events = 0;
  const listener = () => {
    events += 1;
  };
  window.addEventListener(SESSION_EVENT, listener);
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ detail: "Administrator sign-in required." }), { status: 401 });
  await assert.rejects(() => api("/api/overview"), /Administrator sign-in required/);
  window.removeEventListener(SESSION_EVENT, listener);
  assert.equal(getAdminToken(), null);
  assert.ok(events >= 1);
});
