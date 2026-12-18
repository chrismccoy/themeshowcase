import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyPassword } from "../lib/password.js";

const script = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "scripts",
  "set-password.js",
);

function piped(input) {
  const result = spawnSync(process.execPath, [script], {
    input,
    encoding: "utf8",
    timeout: 15000,
    env: { PATH: process.env.PATH },
  });
  const hash = /^ADMIN_PASSWORD_HASH=(\S+)$/m.exec(result.stdout)?.[1];
  return { status: result.status, hash, stderr: result.stderr };
}

describe("scripts/set-password.js with piped input", { timeout: 30000 }, () => {
  it("keeps surrounding spaces, as a typed password and the login form do", async () => {
    const { status, hash, stderr } = piped("  pass word  \n");
    assert.equal(status, 0, stderr);
    assert.equal(await verifyPassword("  pass word  ", hash), true);
    assert.equal(await verifyPassword("pass word", hash), false);
  });

  it("drops only the line ending, including a Windows one", async () => {
    const { status, hash, stderr } = piped("secret\r\nignored\n");
    assert.equal(status, 0, stderr);
    assert.equal(await verifyPassword("secret", hash), true);
  });

  it("refuses empty input", () => {
    const { status, hash } = piped("\n");
    assert.equal(status, 1);
    assert.equal(hash, undefined);
  });
});
