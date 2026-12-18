import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import util from "node:util";
import { createUrlGuard, isBlockedAddress } from "./safe-url.js";
import { FLATTEN_STICKY } from "./flatten-sticky.js";

const MAX_HOPS = 5;

const LOCAL_SCHEMES = new Set(["data:", "blob:", "about:"]);

const GUARD_PRIORITY = 1;

const SETTLE_MS = 1000;

const debug = util.debuglog("screenshot");

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

export async function blockAds(
  page,
  { load = () => import("@ghostery/adblocker-puppeteer"), log = debug } = {},
) {
  try {
    const { PuppeteerBlocker } = await load();
    const cacheDir = path.join(os.tmpdir(), "capture-website");
    await fs.promises.mkdir(cacheDir, { recursive: true });

    const blocker = await PuppeteerBlocker.fromPrebuiltFull(fetch, {
      path: path.join(cacheDir, "engine.bin"),
      read: fs.promises.readFile,
      write: fs.promises.writeFile,
    });
    blocker.setRequestInterceptionPriority(0);
    await blocker.enableBlockingInPage(page);
  } catch (error) {
    log("ad blocking is off for this capture: %s", error?.stack ?? error);
  }
}

function bareIp(ip) {
  return ip.startsWith("[") && ip.endsWith("]") ? ip.slice(1, -1) : ip;
}

export async function guardRequests(
  page,
  guard,
  { onBlockedRequest = () => {}, onBlockedResponse = () => {} } = {},
) {
  const results = new Map();

  function check(href) {
    let key;
    try {
      const url = new URL(href);
      key = `${url.protocol}//${url.hostname}`;
    } catch {
      return guard.check(href);
    }
    if (!results.has(key)) results.set(key, guard.check(href));
    return results.get(key);
  }

  page.on("request", (request) => {
    if (request.isInterceptResolutionHandled?.()) return;

    const href = request.url();
    let scheme = "";
    try {
      scheme = new URL(href).protocol;
    } catch {}

    if (LOCAL_SCHEMES.has(scheme)) {
      request
        .continue(request.continueRequestOverrides?.(), 0)
        ?.catch?.(() => {});
      return;
    }

    request.enqueueInterceptAction(async () => {
      try {
        const verdict = await check(href);
        if (verdict?.ok) {
          await request.continue(request.continueRequestOverrides?.(), 0);
          return;
        }
        await request.abort("accessdenied", GUARD_PRIORITY);
        onBlockedRequest(request);
      } catch (error) {
        debug("request guard failed for %s: %s", href, error?.stack ?? error);
      }
    });
  });

  page.on("response", (response) => {
    const ip = response.remoteAddress?.()?.ip;
    if (ip && isBlockedAddress(bareIp(ip))) onBlockedResponse(response);
  });

  await page.setRequestInterception(true);
}

export function launchOptions(uid = process.getuid?.()) {
  return uid === 0
    ? { args: ["--no-sandbox", "--disable-setuid-sandbox"] }
    : {};
}

async function loadLazyContent(page, TimeoutError, height, timeoutMs) {
  const body = await page.$("body");
  if (!body) return;

  try {
    let pageHeight = (await body.boundingBox())?.height ?? 0;

    for (
      let scrolled = 0;
      scrolled + height <= pageHeight;
      scrolled += height
    ) {
      await page.evaluate((by) => window.scrollBy(0, by), height);
      try {
        await page.waitForNetworkIdle({ timeout: timeoutMs });
      } catch (error) {
        if (!(error instanceof TimeoutError)) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      pageHeight = Math.max(
        pageHeight,
        (await body.boundingBox())?.height ?? 0,
      );
    }

    await page.evaluate(() => window.scrollTo(0, 0));
  } finally {
    await body.dispose();
  }
}

export async function shootWithPuppeteer(
  { url, destDir, name, width, height, timeoutMs, fullPage, guard, signal },
  {
    load = () => import("puppeteer"),
    adBlock = blockAds,
    settleMs = SETTLE_MS,
  } = {},
) {
  const { default: puppeteer, TimeoutError } = await load();

  const file = path.join(destDir, name.endsWith(".png") ? name : `${name}.png`);

  signal?.throwIfAborted();
  const browser = await puppeteer.launch(launchOptions());

  let closing;
  const close = () =>
    (closing ??= Promise.resolve(browser.close()).catch(() => {}));
  signal?.addEventListener("abort", close, { once: true });

  try {
    signal?.throwIfAborted();
    const page = await browser.newPage();

    let refusal = null;
    await guardRequests(page, guard, {
      onBlockedRequest: (request) => {
        const topLevel =
          request.isNavigationRequest?.() && !request.frame?.()?.parentFrame();
        if (topLevel) refusal ??= `navigation to ${request.url()} refused`;
      },
      onBlockedResponse: (response) => {
        refusal ??= `${response.url()} was served from a blocked address`;
      },
    });
    const refuseIfNeeded = () => {
      if (refusal) throw fail("redirect-private", refusal);
    };

    await adBlock(page);
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "light" },
    ]);
    try {
      await page.goto(url, { timeout: timeoutMs, waitUntil: "networkidle2" });
    } catch (error) {
      refuseIfNeeded();
      throw error;
    }

    if (fullPage) await page.addScriptTag({ content: FLATTEN_STICKY });
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    if (fullPage) await loadLazyContent(page, TimeoutError, height, timeoutMs);

    await fs.promises.mkdir(destDir, { recursive: true });
    const png = await page.screenshot({ type: "png", fullPage });
    refuseIfNeeded();
    if (!png?.length) throw new Error("the browser returned no image");

    signal?.throwIfAborted();
    fs.writeFileSync(file, png);
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
  }
}

export function createCapture({
  width,
  height,
  timeoutMs,
  fetchImpl = fetch,
  shoot = shootWithPuppeteer,
  guard = createUrlGuard(),
}) {
  async function settle(start, signal) {
    let current = start;

    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      let response;
      try {
        response = await fetchImpl(current, { redirect: "manual", signal });
      } catch {
        if (signal.aborted) throw fail("timeout", "the capture took too long");
        throw fail("unreachable", `could not reach ${current}`);
      }

      Promise.resolve(response.body?.cancel()).catch(() => {});

      const location = response.headers.get("location");
      if (response.status < 300 || response.status > 399 || !location)
        return current;

      let next;
      try {
        next = new URL(location, current);
      } catch {
        throw fail("unreachable", `redirect to ${location} could not be read`);
      }

      const checked = await guard.check(next.href);
      if (!checked.ok) {
        throw fail(
          checked.reason === "unresolvable"
            ? "unreachable"
            : "redirect-private",
          `redirect to ${next.href} refused`,
        );
      }

      current = next.href;
    }

    throw fail("unreachable", "too many redirects");
  }

  return async function capture(url, destDir, name, { fullPage = true } = {}) {
    const deadline = Date.now() + timeoutMs;
    const controller = new AbortController();

    let timer;
    const givesUp = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        const error = fail("timeout", "the capture took too long");
        reject(error);
        controller.abort(error);
      }, timeoutMs);
    });

    try {
      const landing = await Promise.race([
        settle(url, controller.signal),
        givesUp,
      ]);

      try {
        await Promise.race([
          shoot({
            url: landing,
            destDir,
            name,
            width,
            height,
            timeoutMs: Math.max(1, deadline - Date.now()),
            fullPage,
            guard,
            signal: controller.signal,
          }),
          givesUp,
        ]);
      } catch (error) {
        if (error.code === "timeout" || error.code === "redirect-private")
          throw error;
        throw fail("engine", error.message);
      }
    } finally {
      clearTimeout(timer);
    }
  };
}
