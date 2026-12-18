import crypto from "node:crypto";
import { parseCookies } from "./cookies.js";
import { safeEqual } from "./password.js";

export const COOKIE_NAME = "flash";

export function createFlash(secret, { isProduction = false } = {}) {
  const attributes = `Path=/; HttpOnly; SameSite=Lax${isProduction ? "; Secure" : ""}`;

  function sign(message) {
    return crypto
      .createHmac("sha256", secret)
      .update(message)
      .digest("base64url");
  }

  function setCookieHeader(message, kind = "ok") {
    const payload = `${kind}:${message}`;
    const value = encodeURIComponent(`${payload}.${sign(payload)}`);
    return `${COOKIE_NAME}=${value}; ${attributes}; Max-Age=30`;
  }

  function clearCookieHeader() {
    return `${COOKIE_NAME}=; ${attributes}; Max-Age=0`;
  }

  function read(cookieHeader) {
    const raw = parseCookies(cookieHeader)[COOKIE_NAME];
    if (!raw) return null;

    const at = raw.lastIndexOf(".");
    if (at < 1) return null;

    const payload = raw.slice(0, at);
    const signature = raw.slice(at + 1);
    if (!safeEqual(signature, sign(payload))) return null;

    const colon = payload.indexOf(":");
    if (colon < 1) return null;

    return { kind: payload.slice(0, colon), message: payload.slice(colon + 1) };
  }

  return { setCookieHeader, clearCookieHeader, read, COOKIE_NAME };
}
