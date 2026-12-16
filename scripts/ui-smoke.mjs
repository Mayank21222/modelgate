#!/usr/bin/env node
/**
 * Headless-Chrome UI smoke test for the ModelGate dashboard.
 *
 * No Playwright/Puppeteer dependency and no extra account. Node 22+ is required
 * for the global WebSocket client.
 *
 * It checks:
 *  - every dashboard page renders, has a skip link and a main landmark
 *  - no horizontal overflow at desktop and mobile widths
 *  - the custom select opens by mouse and keyboard, selects an option and closes
 *  - the logs "Clear filters" action resets the team filter
 *  - the playground Reset action restores the sample prompt
 *  - the request detail modal traps focus and closes with Escape
 *  - the mobile navigation opens, closes with Escape and stays in the viewport
 *  - no uncaught browser exceptions or console errors
 *
 * It also writes UI screenshots to docs/screenshots (or OUT_DIR).
 *
 * Usage:
 *   ./scripts/ui-smoke.mjs
 *   BASE_URL=https://your-dashboard.vercel.app ./scripts/ui-smoke.mjs
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = process.env.OUT_DIR ? resolve(process.env.OUT_DIR) : join(ROOT, "docs", "screenshots");
const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const PORT = Number(process.env.CDP_PORT || 9334);
const SCREENSHOTS = process.env.SKIP_SCREENSHOTS !== "1";

const CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const CHROME = CANDIDATES.find((candidate) => existsSync(candidate));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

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

const ADMIN_PASSWORD = envValue("ADMIN_PASSWORD");
const VIEWER_PASSWORD = envValue("VIEWER_PASSWORD");

if (!CHROME) {
  console.error("Chrome/Chromium was not found. Set CHROME_PATH to the browser binary.");
  process.exit(2);
}

if (SCREENSHOTS) mkdirSync(OUT, { recursive: true });

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    "--user-data-dir=/tmp/modelgate-smoke-chrome",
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
const exceptions = [];
const consoleErrors = [];

ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.exceptionThrown") {
    const detail = message.params?.exceptionDetails;
    exceptions.push(detail?.exception?.description || detail?.text || "Unknown exception");
  }
  if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
    const text = (message.params.args || [])
      .map((arg) => arg.value ?? arg.description ?? "")
      .join(" ")
      .trim();
    if (text && !/Failed to load resource/i.test(text)) consoleErrors.push(text);
  }
  if (!message.id || !pending.has(message.id)) return;
  const { resolve: done, reject } = pending.get(message.id);
  pending.delete(message.id);
  if (message.error) reject(new Error(JSON.stringify(message.error)));
  else done(message.result);
});

function send(method, params = {}) {
  const id = ++nextId;
  return new Promise((done, reject) => {
    pending.set(id, { resolve: done, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression, awaitPromise = false) {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || JSON.stringify(result.exceptionDetails));
  }
  return result.result?.value;
}

async function setViewport(width, height, mobile = false) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
  });
  await sleep(200);
}

async function navigate(path, settleMs = 3500) {
  await send("Page.navigate", { url: `${BASE}${path}` });
  await sleep(settleMs);
}

async function waitFor(expression, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evaluate(expression)) return true;
    await sleep(150);
  }
  return false;
}

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function capture(name, fullPage = false) {
  if (!SCREENSHOTS) return;
  const metrics = await send("Page.getLayoutMetrics");
  const clientWidth = Math.ceil(metrics.cssLayoutViewport?.clientWidth || 1440);
  const viewportHeight = Math.ceil(metrics.cssLayoutViewport?.clientHeight || 900);
  const height = fullPage
    ? Math.min(4000, Math.ceil(metrics.cssContentSize.height))
    : Math.min(viewportHeight, Math.ceil(metrics.cssContentSize.height));
  const shot = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: fullPage,
    clip: { x: 0, y: 0, width: clientWidth, height, scale: 1 },
  });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(shot.data, "base64"));
  console.log(`screenshot ${name}.png ${clientWidth}x${height}`);
}

async function clickByLabel(label) {
  return evaluate(
    `(() => {
      const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim().includes(${JSON.stringify(label)}));
      if (!button) return false;
      button.click();
      return true;
    })()`,
  );
}

async function pressKeyOn(selector, key) {
  return evaluate(
    `(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return false;
      node.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));
      return true;
    })()`,
  );
}

try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await setViewport(1440, 1000);

  await navigate("/", 1800);
  const loginScreen = await evaluate(
    `Boolean(document.getElementById("admin-password")) && document.body.innerText.includes("Dashboard sign-in")`,
  );
  check("Dashboard requires sign-in", loginScreen);

  const unauthPlayground = await evaluate(
    `(async () => {
      const response = await fetch("/api/playground", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "modelgate-fast", messages: [{ role: "user", content: "hello" }] }),
      });
      return response.status;
    })()`,
    true,
  );
  check(
    "Playground route rejects calls without an admin session",
    unauthPlayground === 401,
    `status=${unauthPlayground}`,
  );

  if (!ADMIN_PASSWORD) {
    throw new Error("ADMIN_PASSWORD is required for the signed-in smoke checks.");
  }
  await evaluate(
    `(() => {
      const input = document.getElementById("admin-password");
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, ${JSON.stringify(ADMIN_PASSWORD)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`,
  );
  await sleep(250);
  await clickByLabel("Sign in");
  const signedIn = await waitFor(
    `!document.getElementById("admin-password") && Boolean(document.querySelector("main h1")) && !document.body.innerText.includes("Dashboard sign-in")`,
    10000,
  );
  check("Administrator sign-in opens the dashboard", signedIn);
  if (!signedIn) {
    throw new Error("Administrator sign-in failed. Check ADMIN_PASSWORD and the API URL.");
  }

  const pages = [
    ["/", "Overview"],
    ["/playground", "Playground"],
    ["/models", "Models"],
    ["/teams", "Teams"],
    ["/usage", "Usage"],
    ["/logs", "Request logs"],
    ["/settings", "Settings"],
  ];

  for (const [path, label] of pages) {
    await navigate(path, path === "/" || path === "/usage" || path === "/logs" ? 4500 : 3500);
    const state = await evaluate(
      `(() => {
        const body = document.body.innerText || "";
        return {
          hasMain: Boolean(document.querySelector("main#main-content")),
          hasSkip: Boolean(document.querySelector("a.skip-link")),
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          errorPage: body.includes("Application error") || body.includes("Something went wrong on this page"),
          hasHeading: Boolean(document.querySelector("main h1")),
        };
      })()`,
    );
    check(`${label} renders`, state.hasMain && state.hasHeading && !state.errorPage, `main=${state.hasMain} h1=${state.hasHeading}`);
    check(`${label} has skip link`, state.hasSkip);
    check(`${label} has no desktop overflow`, state.overflow <= 1, `overflow=${state.overflow}px`);
  }

  await navigate("/", 4500);
  const themeClicked = await evaluate(
    `(() => { const button = document.querySelector('button[aria-label="Switch to light theme"]'); if (!button) return false; button.click(); return true; })()`,
  );
  await sleep(500);
  const lightTheme = await evaluate(
    `(() => ({ theme: document.documentElement.dataset.theme, background: getComputedStyle(document.body).backgroundColor }))()`,
  );
  check(
    "Theme toggle switches to the light theme",
    themeClicked && lightTheme.theme === "light" && lightTheme.background !== "rgb(7, 9, 14)",
    `theme=${lightTheme.theme} background=${lightTheme.background}`,
  );
  await capture("ui-light-overview");
  await evaluate(
    `(() => { const button = document.querySelector('button[aria-label="Switch to dark theme"]'); if (!button) return false; button.click(); return true; })()`,
  );
  await sleep(400);
  const darkTheme = await evaluate(`document.documentElement.dataset.theme === "dark"`);
  check("Theme toggle returns to the dark theme", darkTheme);

  await navigate("/does-not-exist", 2500);
  const notFound = await evaluate(
    `document.body.innerText.includes("This page does not exist")`,
  );
  check("Unknown URL shows the custom 404 page", notFound);

  // Fail the overview API call, check the retry state, then recover.
  await send("Network.setBlockedURLs", { urls: ["*api/overview*"] });
  await navigate("/", 3500);
  const offline = await evaluate(
    `(() => ({
      title: document.body.innerText.includes("Could not load the overview"),
      retry: [...document.querySelectorAll("button")].some((item) => item.textContent.trim().includes("Retry")),
    }))()`,
  );
  check("Overview shows a retry state when its API fails", offline.title && offline.retry, JSON.stringify(offline));
  await send("Network.setBlockedURLs", { urls: [] });
  await clickByLabel("Retry");
  await waitFor(
    `!document.body.innerText.includes("Could not load the overview") && document.body.innerText.includes("Recent requests")`,
    8000,
  );
  const recovered = await evaluate(
    `!document.body.innerText.includes("Could not load the overview") && document.body.innerText.includes("Recent requests")`,
  );
  check("Overview Retry recovers after the API returns", recovered);

  // Logs: dropdown by mouse, filter clear, keyboard open/close.
  await navigate("/logs", 4500);
  const logsTriggerClicked = await evaluate(
    `(() => {
      const trigger = document.getElementById("filter-team");
      if (!trigger) return false;
      trigger.click();
      return true;
    })()`,
  );
  await sleep(400);
  const logsMenuState = await evaluate(
    `(() => {
      const list = document.querySelector('[role="listbox"]');
      const trigger = document.getElementById("filter-team");
      return {
        open: Boolean(list),
        options: list ? list.querySelectorAll('[role="option"]').length : 0,
        expanded: trigger?.getAttribute("aria-expanded") === "true",
      };
    })()`,
  );
  check("Logs team dropdown opens on click", logsTriggerClicked && logsMenuState.open && logsMenuState.expanded, `options=${logsMenuState.options}`);
  await capture("ui-dropdown-logs");

  if (logsMenuState.options > 1) {
    await evaluate(
      `(() => {
        const options = [...document.querySelectorAll('[role="option"]')];
        options[1].click();
        return true;
      })()`,
    );
    await sleep(300);
    const afterSelect = await evaluate(
      `(() => {
        const trigger = document.getElementById("filter-team");
        return {
          label: trigger?.textContent?.trim() || "",
          open: Boolean(document.querySelector('[role="listbox"]')),
          clearVisible: [...document.querySelectorAll("button")].some((item) => item.textContent.includes("Clear filters")),
        };
      })()`,
    );
    check(
      "Logs dropdown selects an option and closes",
      !afterSelect.open && !afterSelect.label.startsWith("All teams") && afterSelect.expanded !== true,
      `selected="${afterSelect.label.slice(0, 40)}"`,
    );
    check("Logs shows Clear filters when a filter is active", afterSelect.clearVisible);
    if (afterSelect.clearVisible) {
      await clickByLabel("Clear filters");
      await sleep(400);
      const cleared = await evaluate(
        `(() => {
          const trigger = document.getElementById("filter-team");
          const clearGone = ![...document.querySelectorAll("button")].some((item) => item.textContent.includes("Clear filters"));
          return { label: trigger?.textContent?.trim() || "", clearGone };
        })()`,
      );
      check("Clear filters resets the team filter", cleared.label.startsWith("All teams") && cleared.clearGone, `label="${cleared.label.slice(0, 30)}"`);
    }
  } else {
    check("Logs has at least one team option", false, "API returned no teams");
    await pressKeyOn('[role="listbox"]', "Escape");
    await sleep(200);
  }

  const keyboardOpened = await evaluate(
    `(() => {
      const trigger = document.getElementById("filter-model");
      if (!trigger) return false;
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      return true;
    })()`,
  );
  await sleep(350);
  const openedByKey = await evaluate(`Boolean(document.querySelector('[role="listbox"]'))`);
  check("Logs dropdown opens with Enter", keyboardOpened && openedByKey);
  await pressKeyOn('[role="listbox"]', "Escape");
  await sleep(300);
  const closedByKey = await evaluate(`!document.querySelector('[role="listbox"]')`);
  check("Logs dropdown closes with Escape", closedByKey);

  // Request detail modal: focus goes inside and Escape closes.
  const rowClicked = await evaluate(
    `(() => {
      const row = document.querySelector('tbody tr[role="button"]') || document.querySelector("tbody tr");
      if (!row) return false;
      row.click();
      return true;
    })()`,
  );
  if (rowClicked) {
    await sleep(500);
    const modalState = await evaluate(
      `(() => {
        const dialog = document.querySelector('[role="dialog"]');
        return {
          open: Boolean(dialog),
          focusInside: Boolean(dialog && dialog.contains(document.activeElement)),
          labelled: Boolean(dialog && dialog.getAttribute("aria-labelledby")),
        };
      })()`,
    );
    check("Request modal opens with focus inside", modalState.open && modalState.focusInside && modalState.labelled, JSON.stringify(modalState));
    await pressKeyOn('[role="dialog"]', "Escape");
    await sleep(400);
    const closed = await evaluate(`!document.querySelector('[role="dialog"]')`);
    check("Request modal closes with Escape", closed);
  } else {
    console.log("SKIP request modal — no log rows on this dashboard");
  }

  // Playground: model dropdown and Reset restoring the prompt.
  await navigate("/playground", 4000);
  await evaluate(
    `(() => {
      const trigger = document.getElementById("playground-model");
      if (trigger) trigger.click();
      return Boolean(trigger);
    })()`,
  );
  await sleep(450);
  const playgroundMenu = await evaluate(
    `(() => {
      const list = document.querySelector('[role="listbox"]');
      const options = list ? [...list.querySelectorAll('[role="option"]')].map((item) => item.textContent.trim()) : [];
      return { open: Boolean(list), hasPro: options.some((text) => text.includes("modelgate-pro")) };
    })()`,
  );
  check("Playground model dropdown opens", playgroundMenu.open);
  check("Playground model dropdown lists models", playgroundMenu.hasPro);
  await capture("ui-dropdown-playground");
  if (playgroundMenu.hasPro) {
    await evaluate(
      `(() => {
        const options = [...document.querySelectorAll('[role="option"]')];
        const target = options.find((item) => item.textContent.includes("modelgate-pro"));
        if (target) target.click();
        return Boolean(target);
      })()`,
    );
    await sleep(400);
    const selected = await evaluate(
      `document.getElementById("playground-model")?.textContent?.trim() || ""`,
    );
    check("Playground selects the chosen model", selected.includes("modelgate-pro"), `trigger="${selected.slice(0, 40)}"`);
  }

  await clickByLabel("Reset");
  await sleep(400);
  const promptAfterReset = await evaluate(`document.getElementById("playground-input")?.value || ""`);
  check(
    "Playground Reset restores the sample prompt",
    promptAfterReset.startsWith("Explain why an LLM gateway"),
    `chars=${promptAfterReset.length}`,
  );

  // Mobile: no overflow, nav opens/closes, dropdown stays in the viewport.
  await setViewport(390, 844, true);
  await navigate("/", 4500);
  const mobileHome = await evaluate(
    `(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      navButton: Boolean(document.querySelector('[aria-label="Open navigation"]')),
    }))()`,
  );
  check("Mobile Overview has no horizontal overflow", mobileHome.overflow <= 1, `overflow=${mobileHome.overflow}px`);
  check("Mobile header shows the navigation button", mobileHome.navButton);
  await capture("ui-mobile-overview", true);

  await evaluate(`document.querySelector('[aria-label="Open navigation"]')?.click()`);
  await sleep(450);
  const mobileNavOpen = await evaluate(`Boolean(document.getElementById("mobile-navigation"))`);
  check("Mobile navigation opens", mobileNavOpen);
  await capture("ui-mobile-nav");
  await evaluate(
    `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`,
  );
  await sleep(350);
  const mobileNavClosed = await evaluate(`!document.getElementById("mobile-navigation")`);
  check("Mobile navigation closes with Escape", mobileNavClosed);

  await navigate("/logs", 4500);
  await evaluate(
    `(() => {
      const trigger = document.getElementById("filter-team");
      if (trigger) trigger.click();
      return Boolean(trigger);
    })()`,
  );
  await sleep(450);
  const mobileMenu = await evaluate(
    `(() => {
      const menu = document.querySelector(".select-menu");
      if (!menu) return { open: false, fits: false };
      const rect = menu.getBoundingClientRect();
      return { open: true, fits: rect.left >= 0 && rect.right <= window.innerWidth, left: Math.round(rect.left), right: Math.round(rect.right) };
    })()`,
  );
  check("Mobile dropdown stays in the viewport", mobileMenu.open && mobileMenu.fits, `left=${mobileMenu.left} right=${mobileMenu.right}`);
  await capture("ui-dropdown-mobile");
  await pressKeyOn('[role="listbox"]', "Escape");

  await setViewport(1440, 1000, false);

  if (VIEWER_PASSWORD) {
    await navigate("/", 4000);
    await clickByLabel("sign out");
    const loggedOut = await waitFor(`Boolean(document.getElementById("admin-password"))`, 6000);
    check("Sign out returns to the sign-in gate", loggedOut);
    if (loggedOut) {
      await evaluate(
        `(() => {
          const input = document.getElementById("admin-password");
          if (!input) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setter.call(input, ${JSON.stringify(VIEWER_PASSWORD)});
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        })()`,
      );
      await sleep(250);
      await clickByLabel("Sign in");
      const viewerSignedIn = await waitFor(
        `document.body.innerText.includes("READ-ONLY VIEWER") && !document.getElementById("admin-password")`,
        10000,
      );
      check("Viewer sign-in opens a read-only dashboard", viewerSignedIn);
      if (viewerSignedIn) {
        const navState = await evaluate(
          `({ hasPlayground: Boolean(document.querySelector('nav a[href="/playground"]')) })`,
        );
        check("Viewer navigation hides the Playground", !navState.hasPlayground);
        await navigate("/teams", 4000);
        const teamsReadOnly = await evaluate(
          `(() => ({
            viewer: document.body.innerText.includes("Read-only viewer session active"),
            newTeamDisabled: [...document.querySelectorAll("button")].find((b) => b.textContent.includes("New team"))?.disabled === true,
          }))()`,
        );
        check(
          "Teams page is read-only for viewers",
          teamsReadOnly.viewer && teamsReadOnly.newTeamDisabled,
          JSON.stringify(teamsReadOnly),
        );
        await navigate("/playground", 3500);
        const pgBlocked = await evaluate(
          `document.body.innerText.includes("Administrator access required")`,
        );
        check("Playground is blocked for viewer sessions", pgBlocked);
        const viewerApiStatus = await evaluate(
          `(async () => {
            const token = sessionStorage.getItem("modelgate.admin.token");
            const response = await fetch("/api/playground", {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
              body: JSON.stringify({ model: "modelgate-fast", messages: [{ role: "user", content: "hi" }] }),
            });
            return response.status;
          })()`,
          true,
        );
        check("Playground route rejects viewer sessions", viewerApiStatus === 403, `status=${viewerApiStatus}`);
      }
    }
  }
} finally {
  ws.close();
  chrome.kill("SIGTERM");
}

const failed = results.filter((item) => !item.pass);
if (exceptions.length) {
  console.error(`Uncaught browser exceptions: ${exceptions.length}`);
  for (const line of exceptions) console.error(`  ${line.split("\n")[0]}`);
}
if (consoleErrors.length) {
  console.error(`Console errors: ${consoleErrors.length}`);
  for (const line of consoleErrors.slice(0, 8)) console.error(`  ${line.split("\n")[0]}`);
}
check("No uncaught browser exceptions", exceptions.length === 0, `${exceptions.length}`);
check("No browser console errors", consoleErrors.length === 0, `${consoleErrors.length}`);

console.log(`\n${results.length - results.filter((item) => !item.pass).length}/${results.length} UI checks passed`);
if (failed.length || exceptions.length || consoleErrors.length) {
  process.exit(1);
}
