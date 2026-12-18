import path from "node:path";
import { normalizeIp } from "../config/index.js";
import { parseEntry, matchesAny } from "../lib/ip-range.js";
import { noStore } from "./no-store.js";

export function adminAllowList(allowed, { brand } = {}) {
  const entries = allowed.map(parseEntry);

  return function guard(req, res, next) {
    if (!entries.length) return next();

    const address = normalizeIp(req.ip);
    if (matchesAny(entries, address)) return next();

    res.status(403);
    return noStore(req, res, () =>
      res.render("admin/forbidden", { title: "Forbidden", address, brand }),
    );
  };
}

export function guardPaths(urls, guard) {
  const targets = new Set(urls.map((url) => url.toLowerCase()));

  return function guardListed(req, res, next) {
    let decoded;
    try {
      decoded = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    let normalized = path.posix.normalize(decoded);
    while (normalized.length > 1 && normalized.endsWith("/"))
      normalized = normalized.slice(0, -1);
    if (targets.has(normalized.toLowerCase())) return guard(req, res, next);
    return next();
  };
}
