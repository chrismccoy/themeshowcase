import { createStore, selectActive } from "../../shared/store.js";
import { createRenderer } from "./render.js";

const REQUIRED_IDS = [
  "theme-list",
  "pill-filters",
  "search",
  "prev-btn",
  "next-btn",
  "copy-link",
  "copy-link-label",
  "preview-image",
];

function parseThemes(stateEl) {
  if (!stateEl) return [];
  try {
    const parsed = JSON.parse(stateEl.textContent);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function startPreviewer({
  root,
  win,
  fallbackImage,
  clipboard = win.navigator?.clipboard,
}) {
  const missing = REQUIRED_IDS.filter((id) => !root.getElementById(id)).map(
    (id) => `#${id}`,
  );
  let render;
  try {
    if (missing.length) {
      throw new Error(`The previewer markup is missing ${missing.join(", ")}.`);
    }
    render = createRenderer({ root, fallbackImage });
  } catch (failure) {
    console.error(`Theme previewer not started: ${failure.message}`);
    return null;
  }

  const themes = parseThemes(root.getElementById("__THEMES__"));
  const store = createStore({ themes });

  store.subscribe(render);

  const list = root.getElementById("theme-list");
  const pills = root.getElementById("pill-filters");
  const search = root.getElementById("search");
  const image = root.getElementById("preview-image");

  list.addEventListener("click", (event) => {
    const row = event.target.closest("[data-id]");
    if (row) store.dispatch({ type: "SELECT", id: row.dataset.id });
  });

  pills.addEventListener("click", (event) => {
    const pill = event.target.closest("[data-cat]");
    if (pill)
      store.dispatch({ type: "SET_CATEGORY", category: pill.dataset.cat });
  });

  search.addEventListener("input", (event) => {
    store.dispatch({ type: "SET_QUERY", query: event.target.value });
  });

  root
    .getElementById("prev-btn")
    .addEventListener("click", () => store.dispatch({ type: "PREV" }));
  root
    .getElementById("next-btn")
    .addEventListener("click", () => store.dispatch({ type: "NEXT" }));

  const copyButton = root.getElementById("copy-link");
  const copyLabel = root.getElementById("copy-link-label");
  let copyTimer = null;

  function flashCopyLabel(text) {
    clearTimeout(copyTimer);
    copyLabel.textContent = text;
    copyTimer = setTimeout(() => {
      copyLabel.textContent = "Copy link";
    }, 1500);
  }

  copyButton.addEventListener("click", () => {
    const url = copyButton.dataset.url;
    if (!url || !clipboard) return;

    let written;
    try {
      written = Promise.resolve(clipboard.writeText(url));
    } catch (failure) {
      written = Promise.reject(failure);
    }
    written.then(
      () => flashCopyLabel("Copied"),
      () => flashCopyLabel("Copy failed"),
    );
  });

  function onKeydown(event) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      store.dispatch({ type: "NEXT" });
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      store.dispatch({ type: "PREV" });
      return;
    }
    if (event.key === "Enter" && event.target !== search) {
      const active = selectActive(store.getState());
      if (active?.url) win.open(active.url, "_blank", "noopener,noreferrer");
    }
  }

  list.addEventListener("keydown", onKeydown);
  search.addEventListener("keydown", onKeydown);

  image.addEventListener("error", () => {
    const fallback = image.dataset.fallback || fallbackImage;
    if (image.getAttribute("src") !== fallback)
      image.setAttribute("src", fallback);
  });

  return store;
}
