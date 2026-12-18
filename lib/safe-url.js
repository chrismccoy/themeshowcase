import dns from "node:dns/promises";
import { toBytes, parseEntry, inRange } from "./ip-range.js";

const BLOCKED = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "::/96",
  "64:ff9b:1::/48",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
].map(parseEntry);

const EMBEDS_IPV4 = ["::ffff:0:0/96", "64:ff9b::/96"].map(parseEntry);

export function isBlockedAddress(ip) {
  let bytes = toBytes(ip);
  if (!bytes) return true;
  if (EMBEDS_IPV4.some((entry) => inRange(entry, bytes)))
    bytes = bytes.subarray(12);
  return BLOCKED.some((entry) => inRange(entry, bytes));
}

function bareHost(hostname) {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

export function createUrlGuard({
  lookup = (host) => dns.lookup(host, { all: true }),
} = {}) {
  async function check(value) {
    let url;
    try {
      url = new URL(String(value ?? ""));
    } catch {
      return { ok: false, reason: "scheme", url: null };
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { ok: false, reason: "scheme", url: null };
    }

    const host = bareHost(url.hostname);

    if (toBytes(host)) {
      return isBlockedAddress(host)
        ? { ok: false, reason: "private", url: null }
        : { ok: true, reason: null, url: url.href };
    }

    let addresses;
    try {
      addresses = await lookup(host);
    } catch {
      return { ok: false, reason: "unresolvable", url: null };
    }

    if (!addresses?.length)
      return { ok: false, reason: "unresolvable", url: null };

    if (addresses.some((entry) => isBlockedAddress(entry.address))) {
      return { ok: false, reason: "private", url: null };
    }

    return { ok: true, reason: null, url: url.href };
  }

  return { check };
}
