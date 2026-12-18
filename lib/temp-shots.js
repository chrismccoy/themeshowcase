import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const NAME = /^[0-9a-f]{32}\.png$/;

const SWEEP_EVERY_MS = 5 * 60 * 1000;

export function createTempShots({
  uploadDir,
  ttlMinutes,
  now = () => Date.now(),
}) {
  const dir = path.join(uploadDir, "tmp");
  fs.mkdirSync(dir, { recursive: true });

  function isValidName(name) {
    return typeof name === "string" && NAME.test(name);
  }

  function pathOf(name) {
    return path.join(dir, name);
  }

  function reserve() {
    return `${crypto.randomBytes(16).toString("hex")}.png`;
  }

  function promote(name) {
    if (!isValidName(name)) return null;

    const from = pathOf(name);
    if (!fs.existsSync(from)) return null;

    const kept = `${crypto.randomBytes(16).toString("hex")}.png`;
    fs.renameSync(from, path.join(uploadDir, kept));
    return kept;
  }

  function remove(name) {
    if (!isValidName(name)) return;
    fs.rmSync(pathOf(name), { force: true });
  }

  function sweep() {
    const cutoff = now() - ttlMinutes * 60 * 1000;
    let removed = 0;

    for (const entry of fs.readdirSync(dir)) {
      if (!isValidName(entry)) continue;

      const file = path.join(dir, entry);
      let stat;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }

      if (stat.mtimeMs >= cutoff) continue;

      fs.rmSync(file, { force: true });
      removed += 1;
    }

    return removed;
  }

  function startSweeping(everyMs = SWEEP_EVERY_MS) {
    const sweepSafely = () => {
      try {
        sweep();
      } catch (error) {
        console.error("Temporary screenshots could not be swept:", error);
      }
    };

    sweepSafely();
    const timer = setInterval(sweepSafely, everyMs);
    timer.unref();
    return timer;
  }

  return {
    dir,
    isValidName,
    pathOf,
    reserve,
    promote,
    remove,
    sweep,
    startSweeping,
  };
}
