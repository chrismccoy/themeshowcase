import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { installDom } from "./helpers/dom.js";
import { startScreenshot } from "../public/js/screenshot.js";

const form = ({ required = true, timeoutMs } = {}) => `
<form action="/admin/themes" method="post" enctype="multipart/form-data">
  <div class="mode-switch">
    <label class="mode-choice"><input id="mode-upload" class="sr-only" type="radio" name="mode" value="upload" checked />Upload a picture</label>
    <label class="mode-choice"><input id="mode-generate" class="sr-only" type="radio" name="mode" value="generate" />Generate from a web address</label>
  </div>
  <div id="generate-panel" class="hidden">
    <input id="capture-url" name="captureUrl" type="url" value="https://aurora.test" />
    <label><input id="capture-full-page" name="fullPage" type="checkbox" checked />Capture the whole page</label>
    <button id="generate-button" type="submit" formaction="/admin/themes/screenshot"${timeoutMs ? ` data-timeout-ms="${timeoutMs}"` : ""}>Generate</button>
    <img id="capture-preview" class="drop-preview hidden" />
  </div>
  <input id="generated-file" type="hidden" name="generatedFile" value="" />
  <div id="upload-panel">
    <div id="drop-zone"><input id="image" name="image" type="file" ${required ? "required" : ""} /><img id="drop-preview" class="hidden" /></div>
  </div>
  <p id="drop-error" class="hidden"><span id="drop-error-text"></span></p>
</form>`;

const jsonReply = (reply) =>
  new Response(JSON.stringify(reply), {
    status: reply.ok === false ? 422 : 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function mount({ reply, respond, sent = [], required = true, timeoutMs } = {}) {
  const window = installDom(`<body>${form({ required, timeoutMs })}</body>`);

  window.fetch = async (url, options) => {
    sent.push({ url, options });
    return respond ? respond(url, options) : jsonReply(reply);
  };

  startScreenshot({ root: window.document, win: window });
  return window;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("startScreenshot", () => {
  it("shows the panel when generate is chosen, and hides it again", () => {
    const window = mount({ reply: { ok: true } });
    const panel = window.document.getElementById("generate-panel");

    window.document.getElementById("mode-generate").click();
    assert.equal(panel.classList.contains("hidden"), false);

    window.document.getElementById("mode-upload").click();
    assert.equal(panel.classList.contains("hidden"), true);
  });

  it("puts the drop zone away while generating, and brings it back", () => {
    const window = mount({ reply: { ok: true } });
    const uploadPanel = window.document.getElementById("upload-panel");

    assert.equal(uploadPanel.classList.contains("hidden"), false);

    window.document.getElementById("mode-generate").click();
    assert.equal(uploadPanel.classList.contains("hidden"), true);

    window.document.getElementById("mode-upload").click();
    assert.equal(uploadPanel.classList.contains("hidden"), false);
  });

  it("stops asking for a file while generating", () => {
    const window = mount({ reply: { ok: true } });
    const file = window.document.getElementById("image");

    window.document.getElementById("mode-generate").click();
    assert.equal(file.hasAttribute("required"), false);

    window.document.getElementById("mode-upload").click();
    assert.equal(file.hasAttribute("required"), true);
  });

  it("does not start asking for a file on a form that never did", () => {
    const window = mount({ reply: { ok: true }, required: false });
    const file = window.document.getElementById("image");

    window.document.getElementById("mode-generate").click();
    window.document.getElementById("mode-upload").click();

    assert.equal(file.hasAttribute("required"), false);
  });

  it("puts the captured picture in the preview without leaving the page", async () => {
    const window = mount({
      reply: {
        ok: true,
        generatedFile: "abc.png",
        preview: "/media/tmp/abc.png",
      },
    });

    window.document.getElementById("mode-generate").click();
    window.document.getElementById("generate-button").click();
    await settle();

    assert.equal(
      window.document.getElementById("generated-file").value,
      "abc.png",
    );
    assert.equal(
      window.document.getElementById("capture-preview").getAttribute("src"),
      "/media/tmp/abc.png",
    );
    assert.equal(
      window.document
        .getElementById("capture-preview")
        .classList.contains("hidden"),
      false,
    );
    assert.equal(
      window.document.getElementById("image").hasAttribute("required"),
      false,
    );
  });

  it("asks the capture route for JSON and never sends the file field", async () => {
    const sent = [];
    const window = mount({
      reply: {
        ok: true,
        generatedFile: "abc.png",
        preview: "/media/tmp/abc.png",
      },
      sent,
    });

    window.document.getElementById("mode-generate").click();
    window.document.getElementById("generate-button").click();
    await settle();

    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, "/admin/themes/screenshot");
    assert.equal(sent[0].options.method, "POST");
    assert.equal(sent[0].options.headers.Accept, "application/json");
    assert.equal(sent[0].options.body.get("mode"), "generate");
    assert.equal(sent[0].options.body.get("captureUrl"), "https://aurora.test");
    assert.equal(sent[0].options.body.get("image"), null);
  });

  it("sends the whole-page choice along with the address", async () => {
    const sent = [];
    const window = mount({
      reply: {
        ok: true,
        generatedFile: "abc.png",
        preview: "/media/tmp/abc.png",
      },
      sent,
    });

    window.document.getElementById("mode-generate").click();
    window.document.getElementById("generate-button").click();
    await settle();

    assert.equal(sent[0].options.body.get("fullPage"), "on");
  });

  it("leaves the whole-page field out when the box is unticked", async () => {
    const sent = [];
    const window = mount({
      reply: {
        ok: true,
        generatedFile: "abc.png",
        preview: "/media/tmp/abc.png",
      },
      sent,
    });

    window.document.getElementById("mode-generate").click();
    window.document.getElementById("capture-full-page").checked = false;
    window.document.getElementById("generate-button").click();
    await settle();

    assert.equal(sent[0].options.body.get("fullPage"), null);
  });

  it("shows what went wrong and keeps the page", async () => {
    const window = mount({
      reply: { ok: false, error: "That address could not be reached." },
    });

    window.document.getElementById("mode-generate").click();
    window.document.getElementById("generate-button").click();
    await settle();

    assert.equal(
      window.document.getElementById("drop-error").classList.contains("hidden"),
      false,
    );
    assert.equal(
      window.document.getElementById("drop-error-text").textContent,
      "That address could not be reached.",
    );
    assert.equal(window.document.getElementById("generated-file").value, "");
  });

  it("drops the waiting capture when upload is chosen again", async () => {
    const window = mount({
      reply: {
        ok: true,
        generatedFile: "abc.png",
        preview: "/media/tmp/abc.png",
      },
    });

    window.document.getElementById("mode-generate").click();
    window.document.getElementById("generate-button").click();
    await settle();
    assert.equal(
      window.document.getElementById("generated-file").value,
      "abc.png",
    );

    window.document.getElementById("mode-upload").click();

    assert.equal(window.document.getElementById("generated-file").value, "");
    assert.equal(
      window.document
        .getElementById("capture-preview")
        .classList.contains("hidden"),
      true,
    );
    assert.equal(
      window.document.getElementById("image").hasAttribute("required"),
      true,
    );
  });

  it("does nothing on a form without the control", () => {
    const window = installDom("<body><form></form></body>");
    assert.doesNotThrow(() =>
      startScreenshot({ root: window.document, win: window }),
    );
  });

  it("clears an error from the other mode when the mode is switched", async () => {
    const window = mount({
      reply: { ok: false, error: "That address could not be reached." },
    });
    const box = window.document.getElementById("drop-error");

    window.document.getElementById("mode-generate").click();
    window.document.getElementById("generate-button").click();
    await settle();
    assert.equal(box.classList.contains("hidden"), false);

    window.document.getElementById("mode-upload").click();
    assert.equal(box.classList.contains("hidden"), true);
    assert.equal(
      window.document.getElementById("drop-error-text").textContent,
      "",
    );

    window.document.getElementById("drop-error-text").textContent =
      "That is not a picture.";
    box.classList.remove("hidden");
    window.document.getElementById("mode-generate").click();
    assert.equal(box.classList.contains("hidden"), true);
  });
});

describe("startScreenshot when the capture route does not answer with a capture", () => {
  const text = (status, body) =>
    new Response(body, {
      status,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });

  async function generateWith(respond, options = {}) {
    const window = mount({ respond, ...options });
    window.document.getElementById("mode-generate").click();
    window.document.getElementById("generate-button").click();
    await settle();
    return window;
  }

  const shown = (window) =>
    window.document.getElementById("drop-error-text").textContent;

  it("says screenshots are off on the 404 text", async () => {
    const window = await generateWith(() => text(404, "Not found"));
    assert.equal(shown(window), "Screenshots are turned off on this server.");
    assert.doesNotMatch(shown(window), /JSON|Unexpected token/);
  });

  it("asks for a reload on the 403 CSRF text", async () => {
    const window = await generateWith(() =>
      text(403, "Request could not be verified. Please try again."),
    );
    assert.match(shown(window), /could not be verified/);
    assert.match(shown(window), /reload/);
  });

  it("asks the admin to sign in again after a redirect to the login page", async () => {
    const window = await generateWith(() => ({
      ok: true,
      status: 200,
      redirected: true,
      url: "http://localhost/admin/login",
      headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
      json: async () => JSON.parse("<!doctype html>"),
    }));
    assert.match(shown(window), /please sign in again/i);
    assert.equal(window.document.getElementById("generated-file").value, "");
  });

  it("shows the server's own message from a 429 JSON answer", async () => {
    const window = await generateWith(
      () =>
        new Response(
          JSON.stringify({
            ok: false,
            error: "Another screenshot is running.",
          }),
          {
            status: 429,
            headers: { "content-type": "application/json" },
          },
        ),
    );
    assert.equal(shown(window), "Another screenshot is running.");
  });

  it("says the server is busy on a 429 without JSON", async () => {
    const window = await generateWith(() => text(429, "Too many requests"));
    assert.match(shown(window), /busy/);
  });

  it("names the status for any other non-JSON answer", async () => {
    const window = await generateWith(() =>
      text(502, "<html>Bad gateway</html>"),
    );
    assert.match(shown(window), /502/);
    assert.equal(
      window.document.getElementById("generate-button").disabled,
      false,
    );
  });
});

describe("startScreenshot when the capture hangs", () => {
  const hang = (url, options) =>
    new Promise((resolve, reject) => {
      options.signal?.addEventListener("abort", () => {
        reject(new DOMException("The operation was aborted.", "AbortError"));
      });
    });

  it("gives up after the view's data-timeout-ms and frees the button", async () => {
    const window = mount({ respond: hang, timeoutMs: 20 });
    const button = window.document.getElementById("generate-button");

    window.document.getElementById("mode-generate").click();
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(button.disabled, false);
    assert.match(button.textContent, /Generate/);
    assert.match(
      window.document.getElementById("drop-error-text").textContent,
      /took too long/,
    );
  });

  it("waits 90 seconds by default before giving up", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const window = mount({ respond: hang });
      const button = window.document.getElementById("generate-button");
      const tick = () => new Promise((resolve) => setImmediate(resolve));

      window.document.getElementById("mode-generate").click();
      button.click();
      await tick();

      mock.timers.tick(89_999);
      await tick();
      assert.equal(button.disabled, true);

      mock.timers.tick(1);
      await tick();
      await tick();
      assert.equal(button.disabled, false);
    } finally {
      mock.timers.reset();
    }
  });
});
