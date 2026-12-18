const MEGABYTE = 1024 * 1024;

export function humanBytes(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes))
    return "an unknown size";
  if (bytes >= MEGABYTE) return `${Math.round(bytes / MEGABYTE)} MB`;

  const kilobytes = Math.max(1, Math.round(bytes / 1024));
  if (kilobytes >= 1024) return "1 MB";
  return `${kilobytes} KB`;
}
