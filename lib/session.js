import crypto from "node:crypto";
import { safeEqual } from "./password.js";

export const COOKIE_NAME = "admin_session";

export function createSessions({ secret, ttlHours, isProduction, db }) {
  const ttlMs = ttlHours * 60 * 60 * 1000;
  const revocation = db ? databaseRevocation(db) : memoryRevocation();

  function sign(payload) {
    return crypto
      .createHmac("sha256", secret)
      .update(payload)
      .digest("base64url");
  }

  function issue(now = Date.now()) {
    const payload = `${now}.${now + ttlMs}`;
    return `${payload}.${sign(payload)}`;
  }

  function verify(value, now = Date.now()) {
    if (typeof value !== "string") return false;

    const at = value.lastIndexOf(".");
    if (at < 1) return false;

    const payload = value.slice(0, at);
    const signature = value.slice(at + 1);
    if (!signature) return false;

    const parts = payload.split(".");
    if (parts.length !== 2) return false;

    if (!safeEqual(signature, sign(payload))) return false;

    const issuedAt = Number(parts[0]);
    const expiresAt = Number(parts[1]);
    if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)) return false;

    return now < expiresAt && issuedAt > revocation.read();
  }

  function revoke(now = Date.now()) {
    revocation.write(now);
  }

  function setCookieHeader(value) {
    const parts = [
      `${COOKIE_NAME}=${value}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${Math.floor(ttlMs / 1000)}`,
    ];
    if (isProduction) parts.push("Secure");
    return parts.join("; ");
  }

  function clearCookieHeader() {
    const parts = [
      `${COOKIE_NAME}=`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=0",
    ];
    if (isProduction) parts.push("Secure");
    return parts.join("; ");
  }

  return {
    issue,
    verify,
    revoke,
    setCookieHeader,
    clearCookieHeader,
    COOKIE_NAME,
  };
}

function memoryRevocation() {
  let revokedAt = 0;
  return {
    read: () => revokedAt,
    write: (at) => {
      revokedAt = Math.max(revokedAt, at);
    },
  };
}

function databaseRevocation(db) {
  const readStatement = db.prepare(
    "SELECT revoked_at FROM session_revocation WHERE id = 1",
  );
  const writeStatement = db.prepare(
    "INSERT INTO session_revocation (id, revoked_at) VALUES (1, ?)" +
      " ON CONFLICT (id) DO UPDATE SET revoked_at = max(revoked_at, excluded.revoked_at)",
  );

  return {
    read: () => readStatement.get()?.revoked_at ?? 0,
    write: (at) => {
      writeStatement.run(at);
    },
  };
}
