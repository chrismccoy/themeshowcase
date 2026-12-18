import fs from "node:fs";
import path from "node:path";
import { parseEntry } from "../lib/ip-range.js";

const DEFAULT_FALLBACK_IMAGE = "/img/placeholder.svg";

const DEFAULT_DATABASE_FILE = "data/themes.db";

const DEFAULT_UPLOAD_DIR = "data/uploads";

const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const DEFAULT_SCREENSHOT_TIMEOUT_MS = 20000;
const DEFAULT_SCREENSHOT_WIDTH = 1280;
const DEFAULT_SCREENSHOT_HEIGHT = 1024;
const DEFAULT_SCREENSHOT_TEMP_TTL_MINUTES = 60;

const DEFAULT_SESSION_TTL_HOURS = 168;

const DEFAULT_LOGIN_MAX_ATTEMPTS = 5;
const DEFAULT_LOGIN_WINDOW_MINUTES = 15;

const DEFAULT_BRAND_NAME = "Theme Previewer";
const DEFAULT_BRAND_ICON = "fa-solid fa-swatchbook";

const MIN_SESSION_SECRET_LENGTH = 32;

export function normalizeIp(value) {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  return text.startsWith("::ffff:") ? text.slice(7) : text;
}

function parseAllowedIps(raw) {
  if (!raw) return [];

  return raw
    .split(",")
    .map((entry) =>
      entry.includes("/") ? entry.trim().toLowerCase() : normalizeIp(entry),
    )
    .filter(Boolean)
    .map((entry) => {
      let parsed;
      try {
        parsed = parseEntry(entry);
      } catch (error) {
        throw new Error(`ADMIN_ALLOWED_IPS: ${error.message}`);
      }
      if (!entry.includes("/")) return entry;
      if (isMappedIpv4(parsed)) {
        return `${textOf(parsed.bytes.subarray(12))}/${parsed.bits - 96}`;
      }
      return `${textOf(parsed.bytes)}/${parsed.bits}`;
    });
}

function isMappedIpv4(entry) {
  if (entry.bytes.length !== 16 || entry.bits < 96) return false;
  const { bytes } = entry;
  const zeros = bytes.subarray(0, 10).every((byte) => byte === 0);
  return zeros && bytes[10] === 0xff && bytes[11] === 0xff;
}

function textOf(bytes) {
  if (bytes.length === 4) return bytes.join(".");

  const groups = [];
  for (let i = 0; i < 16; i += 2)
    groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));

  let bestAt = -1;
  let bestLength = 0;
  let runAt = -1;
  for (let i = 0; i <= groups.length; i += 1) {
    if (i < groups.length && groups[i] === "0") {
      if (runAt === -1) runAt = i;
      continue;
    }
    if (runAt !== -1 && i - runAt > bestLength) {
      bestAt = runAt;
      bestLength = i - runAt;
    }
    runAt = -1;
  }

  if (bestLength < 2) return groups.join(":");
  return `${groups.slice(0, bestAt).join(":")}::${groups.slice(bestAt + bestLength).join(":")}`;
}

function parseTrustProxy(raw) {
  const value = (raw ?? "").trim();
  if (value === "") return false;
  const lowered = value.toLowerCase();
  if (lowered === "true") return true;
  if (lowered === "false") return false;
  return /^[+-]?\d+$/.test(value) ? Number(value) : value;
}

export function loadEnvFileIfPresent(dir) {
  const file = path.join(dir, ".env");
  if (!fs.existsSync(file)) return false;
  process.loadEnvFile(file);
  return true;
}

function readPositiveIntOrThrow(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, received "${raw}"`);
  }
  return value;
}

function readFlag(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new Error(`${name} must be true or false, received "${raw}"`);
}

function readRequired(env, name, hint) {
  const value = (env[name] ?? "").trim();
  if (!value) throw new Error(`${name} is required. ${hint}`);
  return value;
}

function origin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function parseNavLinks(raw) {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.split("|").map((part) => part.trim()))
    .filter(([label, href]) => label && href)
    .map(([label, href]) => ({ label, href }));
}

export function loadConfig(env = process.env) {
  const fallbackImage = env.FALLBACK_IMAGE || DEFAULT_FALLBACK_IMAGE;
  if (origin(fallbackImage)) {
    throw new Error(
      `FALLBACK_IMAGE must be a path served by this app, not an absolute URL, received "${fallbackImage}"`,
    );
  }

  const adminUsername = readRequired(
    env,
    "ADMIN_USERNAME",
    "Pick the name you will sign in with.",
  );
  const adminPasswordHash = readRequired(
    env,
    "ADMIN_PASSWORD_HASH",
    "Run `npm run set-password` and paste the line it prints.",
  );
  const sessionSecret = readRequired(
    env,
    "SESSION_SECRET",
    "Any long random string. Changing it signs everyone out.",
  );
  if (sessionSecret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new Error(
      `SESSION_SECRET must be at least ${MIN_SESSION_SECRET_LENGTH} characters long, received` +
        ` ${sessionSecret.length}. Make one with: node -e` +
        ` "console.log(require('crypto').randomBytes(32).toString('hex'))"`,
    );
  }

  const adminAllowedIps = parseAllowedIps(env.ADMIN_ALLOWED_IPS);
  const trustProxy = parseTrustProxy(env.TRUST_PROXY);

  if (
    adminAllowedIps.length &&
    (trustProxy === false ||
      (typeof trustProxy === "number" && trustProxy <= 0))
  ) {
    throw new Error(
      "ADMIN_ALLOWED_IPS needs TRUST_PROXY set as well, or every request looks" +
        " like it came from the proxy. Use TRUST_PROXY=1 behind one reverse" +
        " proxy, and make sure that proxy overwrites X-Forwarded-For rather" +
        " than passing the client's own value through.",
    );
  }

  return {
    port: readPositiveIntOrThrow(env, "PORT", 3000),
    adminAllowedIps,
    trustProxy,
    adminUsername,
    adminPasswordHash,
    sessionSecret,
    sessionTtlHours: readPositiveIntOrThrow(
      env,
      "SESSION_TTL_HOURS",
      DEFAULT_SESSION_TTL_HOURS,
    ),
    loginMaxAttempts: readPositiveIntOrThrow(
      env,
      "LOGIN_MAX_ATTEMPTS",
      DEFAULT_LOGIN_MAX_ATTEMPTS,
    ),
    loginWindowMinutes: readPositiveIntOrThrow(
      env,
      "LOGIN_WINDOW_MINUTES",
      DEFAULT_LOGIN_WINDOW_MINUTES,
    ),
    brand: {
      name: env.BRAND_NAME || DEFAULT_BRAND_NAME,
      icon: env.BRAND_ICON || DEFAULT_BRAND_ICON,
    },
    screenshot: {
      enabled: readFlag(env, "SCREENSHOT_ENABLED", true),
      timeoutMs: readPositiveIntOrThrow(
        env,
        "SCREENSHOT_TIMEOUT_MS",
        DEFAULT_SCREENSHOT_TIMEOUT_MS,
      ),
      width: readPositiveIntOrThrow(
        env,
        "SCREENSHOT_WIDTH",
        DEFAULT_SCREENSHOT_WIDTH,
      ),
      height: readPositiveIntOrThrow(
        env,
        "SCREENSHOT_HEIGHT",
        DEFAULT_SCREENSHOT_HEIGHT,
      ),
      tempTtlMinutes: readPositiveIntOrThrow(
        env,
        "SCREENSHOT_TEMP_TTL_MINUTES",
        DEFAULT_SCREENSHOT_TEMP_TTL_MINUTES,
      ),
    },
    databaseFile: env.DATABASE_FILE || DEFAULT_DATABASE_FILE,
    maxImageBytes: readPositiveIntOrThrow(
      env,
      "MAX_IMAGE_BYTES",
      DEFAULT_MAX_IMAGE_BYTES,
    ),
    uploadDir: env.UPLOAD_DIR || DEFAULT_UPLOAD_DIR,
    fallbackImage,
    navLinks: parseNavLinks(env.NAV_LINKS),
    isProduction: env.NODE_ENV === "production",
  };
}
