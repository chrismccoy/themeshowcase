import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import * as screenshot from "../lib/screenshot.js";
import { createUrlGuard } from "../lib/safe-url.js";

const {
  createCapture,
  guardRequests,
  blockAds,
  launchOptions,
  shootWithPuppeteer,
} = screenshot;

function replyWith(...steps) {
  const queue = [...steps];

  return async () => {
    const step = queue.shift();
    if (step instanceof Error) throw step;

    return {
      status: step.status ?? 200,
      headers: {
        get: (key) =>
          key.toLowerCase() === "location" ? (step.location ?? null) : null,
      },
    };
  };
}

const guard = createUrlGuard({
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
});

const settings = { width: 1280, height: 1024, timeoutMs: 1000, guard };

describe("createCapture", () => {
  it("shoots the address when nothing redirects", async () => {
    const seen = [];
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith({ status: 200 }),
      shoot: async (options) => seen.push(options),
    });

    await capture("https://example.test/", "/tmp/dest", "abc.png");

    assert.equal(seen.length, 1);
    const { timeoutMs, signal, guard: given, ...rest } = seen[0];
    assert.deepEqual(rest, {
      url: "https://example.test/",
      destDir: "/tmp/dest",
      name: "abc.png",
      width: 1280,
      height: 1024,
      fullPage: true,
    });
    assert.ok(timeoutMs > 0 && timeoutMs <= 1000);
    assert.ok(signal instanceof AbortSignal);
    assert.equal(given, guard);
  });

  it("follows a redirect and shoots where it lands", async () => {
    const seen = [];
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith(
        { status: 302, location: "https://elsewhere.test/final" },
        { status: 200 },
      ),
      shoot: async (options) => seen.push(options),
    });

    await capture("https://example.test/", "/tmp/dest", "abc.png");

    assert.equal(seen[0].url, "https://elsewhere.test/final");
  });

  it("stops a redirect that points inside this network", async () => {
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith({
        status: 302,
        location: "http://169.254.169.254/latest/meta-data/",
      }),
      shoot: async () => assert.fail("the browser should never be asked"),
    });

    await assert.rejects(
      capture("https://example.test/", "/tmp/dest", "abc.png"),
      (error) => {
        assert.equal(error.code, "redirect-private");
        return true;
      },
    );
  });

  it("stops a redirect into a scheme it cannot capture", async () => {
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith({ status: 302, location: "file:///etc/passwd" }),
      shoot: async () => assert.fail("the browser should never be asked"),
    });

    await assert.rejects(
      capture("https://example.test/", "/tmp/dest", "abc.png"),
      (error) => {
        assert.equal(error.code, "redirect-private");
        return true;
      },
    );
  });

  it("gives up after too many redirects", async () => {
    const capture = createCapture({
      ...settings,
      fetchImpl: async () => ({
        status: 302,
        headers: { get: () => "https://example.test/again" },
      }),
      shoot: async () => assert.fail("the browser should never be asked"),
    });

    await assert.rejects(
      capture("https://example.test/", "/tmp/dest", "abc.png"),
      (error) => {
        assert.equal(error.code, "unreachable");
        return true;
      },
    );
  });

  it("reports a host it cannot reach", async () => {
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith(new Error("getaddrinfo ENOTFOUND")),
      shoot: async () => assert.fail("the browser should never be asked"),
    });

    await assert.rejects(
      capture("https://missing.test/", "/tmp/dest", "abc.png"),
      (error) => {
        assert.equal(error.code, "unreachable");
        return true;
      },
    );
  });

  it("gives up on a capture that runs past the timeout", async () => {
    const capture = createCapture({
      ...settings,
      timeoutMs: 20,
      fetchImpl: replyWith({ status: 200 }),
      shoot: () => new Promise((resolve) => setTimeout(resolve, 200)),
    });

    await assert.rejects(
      capture("https://slow.test/", "/tmp/dest", "abc.png"),
      (error) => {
        assert.equal(error.code, "timeout");
        return true;
      },
    );
  });

  it("hands the capture timeout to the browser", async () => {
    const seen = [];
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith({ status: 200 }),
      shoot: async (options) => seen.push(options),
    });

    await capture("https://example.test/", "/tmp/dest", "abc.png");

    assert.ok(seen[0].timeoutMs > 0 && seen[0].timeoutMs <= 1000);
  });

  it("asks for the whole page unless told otherwise", async () => {
    const seen = [];
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith({ status: 200 }),
      shoot: async (options) => seen.push(options),
    });

    await capture("https://example.test/", "/tmp/dest", "abc.png");

    assert.equal(seen[0].fullPage, true);
  });

  it("crops to the viewport when the whole page is not wanted", async () => {
    const seen = [];
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith({ status: 200 }),
      shoot: async (options) => seen.push(options),
    });

    await capture("https://example.test/", "/tmp/dest", "abc.png", {
      fullPage: false,
    });

    assert.equal(seen[0].fullPage, false);
  });

  it("reports a browser that will not run", async () => {
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith({ status: 200 }),
      shoot: async () => {
        throw new Error("Could not find Chrome");
      },
    });

    await assert.rejects(
      capture("https://example.test/", "/tmp/dest", "abc.png"),
      (error) => {
        assert.equal(error.code, "engine");
        return true;
      },
    );
  });
});

describe("createCapture deadline", () => {
  it("shares one deadline between the redirects and the screenshot", async () => {
    let shot = false;
    const capture = createCapture({
      ...settings,
      timeoutMs: 60,
      fetchImpl: async () => {
        await new Promise((resolve) => setTimeout(resolve, 35));
        return {
          status: 302,
          headers: { get: () => "https://example.test/again" },
        };
      },
      shoot: async () => {
        shot = true;
      },
    });

    await assert.rejects(
      capture("https://slow.test/", "/tmp/dest", "abc.png"),
      (error) => {
        assert.equal(error.code, "timeout");
        return true;
      },
    );
    assert.equal(shot, false);
  });

  it("gives the browser only the time the redirects left", async () => {
    const seen = [];
    const capture = createCapture({
      ...settings,
      fetchImpl: async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { status: 200, headers: { get: () => null } };
      },
      shoot: async (options) => seen.push(options),
    });

    await capture("https://example.test/", "/tmp/dest", "abc.png");

    assert.ok(seen[0].timeoutMs <= 960, `got ${seen[0].timeoutMs}`);
  });

  it("aborts the browser when the capture runs past the timeout", async () => {
    let signal;
    const capture = createCapture({
      ...settings,
      timeoutMs: 20,
      fetchImpl: replyWith({ status: 200 }),
      shoot: (options) => {
        signal = options.signal;
        return new Promise((resolve, reject) => {
          options.signal.addEventListener("abort", () =>
            reject(options.signal.reason),
          );
        });
      },
    });

    await assert.rejects(
      capture("https://slow.test/", "/tmp/dest", "abc.png"),
      (error) => {
        assert.equal(error.code, "timeout");
        return true;
      },
    );
    assert.equal(signal?.aborted, true);
  });

  it("cancels the body of every response it only needed the headers of", async () => {
    let cancelled = 0;
    const body = () => ({
      cancel: async () => {
        cancelled += 1;
      },
    });
    const replies = [
      {
        status: 302,
        headers: { get: () => "https://elsewhere.test/" },
        body: body(),
      },
      { status: 200, headers: { get: () => null }, body: body() },
    ];
    const capture = createCapture({
      ...settings,
      fetchImpl: async () => replies.shift(),
      shoot: async () => {},
    });

    await capture("https://example.test/", "/tmp/dest", "abc.png");

    assert.equal(cancelled, 2);
  });

  it("passes a refused page request through instead of calling it an engine failure", async () => {
    const capture = createCapture({
      ...settings,
      fetchImpl: replyWith({ status: 200 }),
      shoot: async () => {
        throw Object.assign(new Error("navigation refused"), {
          code: "redirect-private",
        });
      },
    });

    await assert.rejects(
      capture("https://example.test/", "/tmp/dest", "abc.png"),
      (error) => {
        assert.equal(error.code, "redirect-private");
        return true;
      },
    );
  });
});

function fakeRequest(url, extra = {}) {
  const request = {
    actions: [],
    resolutions: [],
    url: () => url,
    isInterceptResolutionHandled: () => false,
    continueRequestOverrides: () => ({}),
    enqueueInterceptAction: (action) => request.actions.push(action),
    continue: async (overrides, priority) => {
      request.resolutions.push({ action: "continue", priority });
    },
    abort: async (code, priority) => {
      request.resolutions.push({ action: "abort", code, priority });
    },
    isNavigationRequest: () => false,
    frame: () => null,
    ...extra,
  };
  return request;
}

function fakePage() {
  const listeners = {};
  return {
    intercepting: false,
    listeners,
    on(event, fn) {
      (listeners[event] ??= []).push(fn);
    },
    emit(event, value) {
      for (const fn of listeners[event] ?? []) fn(value);
    },
    async setRequestInterception(value) {
      this.intercepting = value;
    },
  };
}

async function send(page, request) {
  page.emit("request", request);
  for (const action of request.actions) await action();
  return request;
}

describe("guardRequests", () => {
  const lookups = [];
  const lookup = async (host) => {
    lookups.push(host);
    return [
      { address: host.startsWith("inside") ? "10.0.0.7" : "93.184.216.34" },
    ];
  };

  afterEach(() => {
    lookups.length = 0;
  });

  it("turns on request interception", async () => {
    const page = fakePage();
    await guardRequests(page, createUrlGuard({ lookup }));
    assert.equal(page.intercepting, true);
  });

  it("lets a public request through at the lowest priority", async () => {
    const page = fakePage();
    await guardRequests(page, createUrlGuard({ lookup }));

    const request = await send(page, fakeRequest("https://cdn.test/app.js"));

    assert.deepEqual(request.resolutions, [
      { action: "continue", priority: 0 },
    ]);
  });

  it("aborts a subresource that resolves inside this network, above the ad blocker", async () => {
    const page = fakePage();
    const blocked = [];
    await guardRequests(page, createUrlGuard({ lookup }), {
      onBlockedRequest: (request) => blocked.push(request.url()),
    });

    const request = await send(
      page,
      fakeRequest("http://inside.test/secret.png"),
    );

    assert.equal(request.resolutions.length, 1);
    assert.equal(request.resolutions[0].action, "abort");
    assert.ok(request.resolutions[0].priority > 0);
    assert.deepEqual(blocked, ["http://inside.test/secret.png"]);
  });

  it("aborts literal private addresses, including IPv4-mapped ones", async () => {
    const page = fakePage();
    await guardRequests(page, createUrlGuard({ lookup }));

    for (const url of [
      "http://127.0.0.1:3000/",
      "http://[::ffff:127.0.0.1]/",
      "http://169.254.169.254/",
    ]) {
      const request = await send(page, fakeRequest(url));
      assert.equal(request.resolutions[0].action, "abort", url);
    }
  });

  it("aborts a scheme the guard does not allow", async () => {
    const page = fakePage();
    await guardRequests(page, createUrlGuard({ lookup }));

    const request = await send(page, fakeRequest("file:///etc/passwd"));

    assert.equal(request.resolutions[0].action, "abort");
  });

  it("lets data and blob addresses through without a lookup", async () => {
    const page = fakePage();
    await guardRequests(page, createUrlGuard({ lookup }));

    const request = await send(page, fakeRequest("data:image/png;base64,AAAA"));

    assert.deepEqual(request.resolutions, [
      { action: "continue", priority: 0 },
    ]);
    assert.equal(lookups.length, 0);
  });

  it("looks a host up once per page", async () => {
    const page = fakePage();
    await guardRequests(page, createUrlGuard({ lookup }));

    await send(page, fakeRequest("https://cdn.test/a.js"));
    await send(page, fakeRequest("https://cdn.test/b.js"));

    assert.deepEqual(lookups, ["cdn.test"]);
  });

  it("leaves alone a request another handler already settled", async () => {
    const page = fakePage();
    await guardRequests(page, createUrlGuard({ lookup }));

    const request = await send(
      page,
      fakeRequest("http://inside.test/", {
        isInterceptResolutionHandled: () => true,
      }),
    );

    assert.deepEqual(request.resolutions, []);
    assert.equal(request.actions.length, 0);
  });

  it("reports a response that came from a blocked address", async () => {
    const page = fakePage();
    const seen = [];
    await guardRequests(page, createUrlGuard({ lookup }), {
      onBlockedResponse: (response) => seen.push(response.url()),
    });

    page.emit("response", {
      url: () => "https://rebound.test/",
      remoteAddress: () => ({ ip: "127.0.0.1" }),
    });
    page.emit("response", {
      url: () => "https://fine.test/",
      remoteAddress: () => ({ ip: "93.184.216.34" }),
    });
    page.emit("response", {
      url: () => "https://v6.test/",
      remoteAddress: () => ({ ip: "[::1]" }),
    });
    page.emit("response", { url: () => "data:,", remoteAddress: () => ({}) });

    assert.deepEqual(seen, ["https://rebound.test/", "https://v6.test/"]);
  });
});

describe("launchOptions", () => {
  it("keeps Chrome's sandbox on for an ordinary user", () => {
    assert.deepEqual(launchOptions(1000), {});
  });

  it("keeps the sandbox on where there are no user ids", () => {
    assert.deepEqual(launchOptions(undefined), {});
  });

  it("turns the sandbox off only as root, where Chrome refuses it", () => {
    assert.deepEqual(launchOptions(0).args, [
      "--no-sandbox",
      "--disable-setuid-sandbox",
    ]);
  });
});

describe("blockAds", () => {
  it("logs why ad blocking could not start", async () => {
    const logged = [];
    await blockAds(fakePage(), {
      load: async () => {
        throw new Error("Cannot find package");
      },
      log: (...args) => logged.push(args.join(" ")),
    });

    assert.equal(logged.length, 1);
    assert.match(logged[0], /Cannot find package/);
  });

  it("puts the blocker in cooperative mode below the guard before it starts", async () => {
    const calls = [];
    const blocker = {
      setRequestInterceptionPriority: (priority) =>
        calls.push(["priority", priority]),
      enableBlockingInPage: async () => calls.push(["enable"]),
    };

    await blockAds(fakePage(), {
      load: async () => ({
        PuppeteerBlocker: { fromPrebuiltFull: async () => blocker },
      }),
      log: () => assert.fail("nothing should go wrong"),
    });

    assert.deepEqual(calls, [["priority", 0], ["enable"]]);
  });
});

describe("shootWithPuppeteer", () => {
  const PNG = Buffer.from("89504e470d0a1a0a", "hex");
  let destDir;

  afterEach(() => {
    if (destDir) fs.rmSync(destDir, { recursive: true, force: true });
  });

  function fakeChrome(onGoto = async () => {}) {
    const state = { launched: [], closed: 0 };
    const page = Object.assign(fakePage(), {
      setViewport: async () => {},
      emulateMediaFeatures: async () => {},
      goto: async () => onGoto(page),
      addScriptTag: async () => {},
      $: async () => null,
      screenshot: async () => PNG,
    });
    const browser = {
      newPage: async () => page,
      close: async () => {
        state.closed += 1;
      },
    };
    const load = async () => ({
      default: {
        launch: async (options) => {
          state.launched.push(options);
          return browser;
        },
      },
      TimeoutError: class TimeoutError extends Error {},
    });
    return { load, state, page };
  }

  function options(extra = {}) {
    destDir = fs.mkdtempSync(path.join(tmpdir(), "standalone-shoot-"));
    return {
      url: "https://example.test/",
      destDir,
      name: "abc.png",
      width: 800,
      height: 600,
      timeoutMs: 1000,
      fullPage: false,
      guard: createUrlGuard({
        lookup: async () => [{ address: "93.184.216.34" }],
      }),
      ...extra,
    };
  }

  const hooks = (load) => ({ load, adBlock: async () => {}, settleMs: 0 });

  it("launches Chrome with its sandbox unless running as root, and writes the PNG", async () => {
    const chrome = fakeChrome();
    const opts = options();

    await shootWithPuppeteer(opts, hooks(chrome.load));

    assert.deepEqual(chrome.state.launched, [launchOptions()]);
    assert.equal(chrome.page.intercepting, true);
    assert.equal(chrome.page.listeners.request.length, 1);
    assert.deepEqual(fs.readFileSync(path.join(opts.destDir, "abc.png")), PNG);
    assert.equal(chrome.state.closed, 1);
  });

  it("closes the browser at once when the capture is aborted, and writes nothing", async () => {
    const controller = new AbortController();
    const chrome = fakeChrome(
      () =>
        new Promise((resolve) => {
          controller.abort(new Error("too slow"));
          setTimeout(resolve, 20);
        }),
    );
    const opts = options({ signal: controller.signal });

    await assert.rejects(
      shootWithPuppeteer(opts, hooks(chrome.load)),
      /too slow/,
    );

    assert.equal(chrome.state.closed, 1);
    assert.deepEqual(fs.readdirSync(opts.destDir), []);
  });

  it("fails when the page navigates to a refused address", async () => {
    const chrome = fakeChrome(async (page) => {
      const request = fakeRequest("http://127.0.0.1/", {
        isNavigationRequest: () => true,
        frame: () => ({ parentFrame: () => null }),
      });
      await send(page, request);
      throw new Error("net::ERR_ACCESS_DENIED");
    });
    const opts = options();

    await assert.rejects(
      shootWithPuppeteer(opts, hooks(chrome.load)),
      (error) => {
        assert.equal(error.code, "redirect-private");
        return true;
      },
    );
    assert.deepEqual(fs.readdirSync(opts.destDir), []);
  });

  it("fails when anything was served from a blocked address", async () => {
    const chrome = fakeChrome(async (page) => {
      page.emit("response", {
        url: () => "https://rebound.test/",
        remoteAddress: () => ({ ip: "192.168.1.1" }),
      });
    });
    const opts = options();

    await assert.rejects(
      shootWithPuppeteer(opts, hooks(chrome.load)),
      (error) => {
        assert.equal(error.code, "redirect-private");
        return true;
      },
    );
    assert.deepEqual(fs.readdirSync(opts.destDir), []);
  });
});
