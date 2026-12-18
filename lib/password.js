import crypto from "node:crypto";

const KEY_BYTES = 64;

const SALT_BYTES = 16;

function derive(password, salt) {
  return crypto.scryptSync(String(password), salt, KEY_BYTES);
}

function deriveAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, KEY_BYTES, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  return `scrypt$${salt.toString("base64")}$${derive(password, salt).toString("base64")}`;
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;

  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;

  const salt = Buffer.from(parts[1], "base64");
  const expected = Buffer.from(parts[2], "base64");
  if (salt.length === 0 || expected.length !== KEY_BYTES) return false;

  return crypto.timingSafeEqual(await deriveAsync(password, salt), expected);
}

export function safeEqual(a, b) {
  const key = crypto.randomBytes(32);
  const digest = (value) =>
    crypto.createHmac("sha256", key).update(String(value)).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}
