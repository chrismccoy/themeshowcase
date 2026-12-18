import fs from "node:fs";
import { imageTypeOf, SIGNATURE_BYTES } from "../../lib/image-type.js";
import { humanBytes } from "../../shared/bytes.js";

const MAX_CONCURRENT = 2;

function messageFor(code, limitText) {
  switch (code) {
    case "scheme":
      return "The address to capture must start with http or https.";
    case "private":
    case "redirect-private":
      return "That address points inside this server's own network, so it cannot be captured.";
    case "unresolvable":
    case "unreachable":
      return "That address could not be reached.";
    case "timeout":
      return "That site took too long to load. Try again, or upload a screenshot.";
    case "busy":
      return "Another screenshot is being taken. Wait a moment, then try again.";
    case "too-large":
      return `That screenshot came out larger than the ${limitText} limit.`;
    case "unreadable":
      return "That screenshot could not be read.";
    default:
      return "Screenshot generation is not available on this server.";
  }
}

function firstBytes(file, count) {
  const handle = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(count);
    const read = fs.readSync(handle, buffer, 0, count, 0);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(handle);
  }
}

export function createScreenshotController({
  guard,
  capture,
  tempShots,
  renderForm,
  maxImageBytes,
  themes,
  maxConcurrent = MAX_CONCURRENT,
}) {
  const limitText = humanBytes(maxImageBytes);

  let running = 0;

  function wantsJson(req) {
    return String(req.headers.accept ?? "").includes("application/json");
  }

  function wantsWholePage(req) {
    return Boolean(req.body?.fullPage);
  }

  function renderPage(req, res, errors, generatedFile) {
    const id = String(req.body?.themeId ?? "").trim();
    const theme = id ? themes.findById(id) : null;

    return renderForm(res, {
      title: theme ? "Edit theme" : "Add theme",
      action: theme ? `/admin/themes/${theme.id}` : "/admin/themes",
      values: {
        title: String(req.body?.title ?? ""),
        url: String(req.body?.url ?? ""),
        categoryId: req.body?.categoryId ?? "",
        description: String(req.body?.description ?? ""),
        mode: "generate",
        captureUrl: String(req.body?.captureUrl ?? ""),
        fullPage: wantsWholePage(req),
        generatedFile,
        themeId: theme ? String(theme.id) : "",
      },
      errors,
      currentImage: generatedFile
        ? `/media/tmp/${generatedFile}`
        : theme
          ? `/media/theme/${theme.id}`
          : null,
    });
  }

  function refuse(req, res, code, status) {
    const error = messageFor(code, limitText);
    if (wantsJson(req))
      return res.status(status ?? 422).json({ ok: false, error });
    if (status) res.status(status);
    return renderPage(req, res, [error], "");
  }

  async function take(req, res) {
    const previous = String(req.body?.generatedFile ?? "");
    if (tempShots.isValidName(previous)) tempShots.remove(previous);

    const checked = await guard.check(req.body?.captureUrl);
    if (!checked.ok) return refuse(req, res, checked.reason);

    const name = tempShots.reserve();
    const file = tempShots.pathOf(name);

    try {
      await capture(checked.url, tempShots.dir, name, {
        fullPage: wantsWholePage(req),
      });
    } catch (error) {
      tempShots.remove(name);
      return refuse(req, res, error?.code ?? "engine");
    }

    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      tempShots.remove(name);
      return refuse(req, res, "engine");
    }

    if (stat.size > maxImageBytes) {
      tempShots.remove(name);
      return refuse(req, res, "too-large");
    }

    if (!imageTypeOf(firstBytes(file, SIGNATURE_BYTES))) {
      tempShots.remove(name);
      return refuse(req, res, "unreadable");
    }

    if (wantsJson(req)) {
      return res.json({
        ok: true,
        generatedFile: name,
        preview: `/media/tmp/${name}`,
      });
    }

    return renderPage(req, res, [], name);
  }

  return async function shoot(req, res) {
    tempShots.sweep();

    if (running >= maxConcurrent) return refuse(req, res, "busy", 429);
    running += 1;
    try {
      return await take(req, res);
    } finally {
      running -= 1;
    }
  };
}
