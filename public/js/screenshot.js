const DEFAULT_TIMEOUT_MS = 90_000;

async function readCapture(response) {
  const landedOnLogin = (() => {
    try {
      return new URL(response.url).pathname === "/admin/login";
    } catch {
      return false;
    }
  })();
  if (response.redirected || landedOnLogin) {
    throw new Error("Your session has expired. Please sign in again.");
  }

  const type = response.headers?.get?.("content-type") ?? "";
  if (type.includes("application/json")) {
    let result = null;
    try {
      result = await response.json();
    } catch {}
    if (result?.ok && response.ok) return result;
    if (result && typeof result.error === "string" && result.error) {
      throw new Error(result.error);
    }
  }

  if (response.status === 403) {
    throw new Error(
      "The request could not be verified. Please reload the page and try again.",
    );
  }
  if (response.status === 404) {
    throw new Error("Screenshots are turned off on this server.");
  }
  if (response.status === 429) {
    throw new Error(
      "The server is busy taking other screenshots. Please try again shortly.",
    );
  }
  throw new Error(
    `That screenshot could not be taken (the server answered ${response.status}).`,
  );
}

export function startScreenshot({ root, win }) {
  const generate = root.getElementById("mode-generate");
  if (!generate) return;

  const upload = root.getElementById("mode-upload");
  const panel = root.getElementById("generate-panel");
  const uploadPanel = root.getElementById("upload-panel");
  const button = root.getElementById("generate-button");
  const captureUrl = root.getElementById("capture-url");
  const hidden = root.getElementById("generated-file");
  const preview = root.getElementById("capture-preview");
  const file = root.getElementById("image");
  const error = root.getElementById("drop-error");
  const errorText = root.getElementById("drop-error-text");

  const declaredTimeout = Number(button.dataset.timeoutMs);
  const timeoutMs =
    Number.isFinite(declaredTimeout) && declaredTimeout > 0
      ? declaredTimeout
      : DEFAULT_TIMEOUT_MS;

  const fileWasRequired = file.hasAttribute("required");

  function showPanel() {
    panel.classList.toggle("hidden", !generate.checked);
    uploadPanel?.classList.toggle("hidden", generate.checked);

    if (generate.checked) {
      file.removeAttribute("required");
      return;
    }

    if (fileWasRequired) file.setAttribute("required", "");

    if (!hidden.value) return;

    hidden.value = "";
    preview.classList.add("hidden");
    preview.removeAttribute("src");
  }

  function refuse(message) {
    errorText.textContent = message;
    error.classList.remove("hidden");
  }

  function forgive() {
    error.classList.add("hidden");
    errorText.textContent = "";
  }

  function switchMode() {
    forgive();
    showPanel();
  }

  generate.addEventListener("change", switchMode);
  upload?.addEventListener("change", switchMode);
  showPanel();

  button.addEventListener("click", async (event) => {
    event.preventDefault();
    forgive();

    const label = button.innerHTML;
    button.disabled = true;
    button.textContent = "Generating...";

    const controller = new win.AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const form = new win.FormData(button.form);
      form.set("mode", "generate");
      form.set("captureUrl", captureUrl.value);
      form.delete("image");

      const response = await win.fetch("/admin/themes/screenshot", {
        method: "POST",
        headers: { Accept: "application/json" },
        body: form,
        signal: controller.signal,
      });

      const result = await readCapture(response);

      hidden.value = result.generatedFile;
      preview.setAttribute("src", result.preview);
      preview.classList.remove("hidden");
      file.removeAttribute("required");
    } catch (failure) {
      hidden.value = "";
      refuse(
        controller.signal.aborted
          ? "The screenshot took too long. Please try again."
          : failure.message,
      );
    } finally {
      clearTimeout(timer);
      button.disabled = false;
      button.innerHTML = label;
    }
  });
}
