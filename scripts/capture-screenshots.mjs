#!/usr/bin/env node
/**
 * Capture dashboard screenshots from a running ModelGate stack.
 *
 * Uses headless Chrome over the DevTools protocol. No Playwright/Puppeteer
 * dependency and no extra account. Node 22+ is required for the global
 * WebSocket client.
 *
 * Usage:
 *   ./scripts/capture-screenshots.mjs
 *   BASE_URL=https://your-dashboard.vercel.app ./scripts/capture-screenshots.mjs
 *   CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
 *     ./scripts/capture-screenshots.mjs
 *
 * The demo build has no dashboard sign-in, so no password is needed.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.env.OUT_DIR
  ? resolve(process.env.OUT_DIR)
  : join(ROOT, "docs", "screenshots");
const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const PORT = Number(process.env.CDP_PORT || 9333);

const CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const CHROME = CANDIDATES.find((candidate) => existsSync(candidate));

function envValue(name) {
  if (process.env[name]) return process.env[name];
  const envFile = join(ROOT, ".env");
  if (!existsSync(envFile)) return undefined;
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const match = line.match(new RegExp(`^${name}=(.*)$`));
    if (match) return match[1].trim().replace(/^["']|["']$/g, "");
  }
  return undefined;
}

const API_BASE = (
  process.env.API_URL ||
  envValue("NEXT_PUBLIC_API_URL") ||
  "http://localhost:8000"
).replace(/\/$/, "");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

if (!CHROME) {
  console.error(
    "Chrome/Chromium was not found. Set CHROME_PATH to the browser binary.",
  );
  process.exit(2);
}

mkdirSync(OUT, { recursive: true });

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    "--user-data-dir=/tmp/modelgate-screenshot-chrome",
    "about:blank",
  ],
  { stdio: "ignore" },
);

async function waitForChrome() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (response.ok) return;
    } catch {
      // Chrome is still starting.
    }
    await sleep(150);
  }
  throw new Error("Chrome did not expose the debugging port");
}

await waitForChrome();

const target = await (
  await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })
).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((done, fail) => {
  ws.addEventListener("open", done, { once: true });
  ws.addEventListener("error", fail, { once: true });
});

let nextId = 0;
const pending = new Map();
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (!message.id || !pending.has(message.id)) return;
  const { resolve, reject } = pending.get(message.id);
  pending.delete(message.id);
  if (message.error) reject(new Error(JSON.stringify(message.error)));
  else resolve(message.result);
});

function send(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression, awaitPromise = false) {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue: true,
  });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result?.value;
}

async function setViewport(height) {
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
}

async function navigate(path, settleMs = 4500) {
  await send("Page.navigate", { url: `${BASE}${path}` });
  await sleep(settleMs);
}

async function capture(name, fullPage = true) {
  const metrics = await send("Page.getLayoutMetrics");
  const height = fullPage ? Math.ceil(metrics.cssContentSize.height) : 1050;
  const width = Math.max(1440, Math.ceil(metrics.cssContentSize.width));
  await setViewport(Math.min(height, 4000));
  await sleep(400);
  const shot = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height, scale: 1 },
  });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(shot.data, "base64"));
  console.log(`${name}.png ${width}x${height}`);
  await setViewport(1000);
}

try {
  await send("Page.enable");
  await send("Runtime.enable");
  await setViewport(1000);

  await navigate("/", 5000);

  const pages = [
    ["overview", "/", 5000],
    ["playground", "/playground", 4500],
    ["models", "/models", 4500],
    ["teams", "/teams", 4500],
    ["usage", "/usage", 5000],
    ["logs", "/logs", 5000],
    ["settings", "/settings", 4500],
  ];
  for (const [name, path, wait] of pages) {
    await navigate(path, wait);
    await capture(name);
  }

  await navigate("/", 4500);
  await evaluate(
    `(() => { const button = [...document.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === "Switch to light theme"); if (button) button.click(); return Boolean(button); })()`,
  );
  await sleep(600);
  await capture("light-overview");
  await evaluate(
    `(() => { const button = [...document.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === "Switch to dark theme"); if (button) button.click(); return Boolean(button); })()`,
  );
  await sleep(400);

  await navigate("/playground", 4000);
  await evaluate(
    `(() => { const button = [...document.querySelectorAll("button")].find((item) => item.textContent.includes("Send request")); if (!button) throw new Error("send button missing"); button.click(); return true; })()`,
  );
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(500);
    const done = await evaluate(
      `document.body.innerText.includes("Wait time") && !document.body.innerText.includes("Streaming…")`,
    );
    if (done) break;
  }
  await sleep(1200);
  await capture("playground-response");

  await evaluate(
    `(() => { const button = [...document.querySelectorAll("button")].find((item) => item.textContent.includes("Backup demo")); if (!button) throw new Error("backup button missing"); button.click(); return true; })()`,
  );
  await sleep(500);
  await evaluate(
    `(() => { const button = [...document.querySelectorAll("button")].find((item) => item.textContent.includes("Send request")); if (!button) throw new Error("send button missing"); button.click(); return true; })()`,
  );
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await sleep(500);
    const done = await evaluate(
      `document.body.innerText.includes("Wait time") && !document.body.innerText.includes("Waiting for gateway")`,
    );
    if (done) break;
  }
  await sleep(1500);
  await capture("playground-fallback");

  await navigate("/logs", 5000);
  await evaluate(
    `(() => { const row = document.querySelector("tbody tr"); if (!row) throw new Error("no log rows"); row.click(); return true; })()`,
  );
  await sleep(1000);
  await capture("logs-detail", false);

  await navigate("/teams", 5000);
  await capture("teams-admin");

  console.log(`Screenshots written to ${OUT}`);
} finally {
  ws.close();
  chrome.kill("SIGTERM");
}
