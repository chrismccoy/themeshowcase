import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { projectCopy } from "./helpers/project-copy.js";

let copy;

before(() => {
  copy = projectCopy(["server.js"]);
});

after(() => {
  copy?.cleanup();
});

function holdPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, () => resolve({ port: server.address().port, server }));
  });
}

function start(port) {
  const child = spawn(process.execPath, [path.join(copy.root, "server.js")], {
    cwd: copy.root,
    env: {
      PATH: process.env.PATH,
      ADMIN_USERNAME: "chris",
      ADMIN_PASSWORD_HASH: "scrypt$c2FsdA==$a2V5",
      SESSION_SECRET: "a-secret-for-tests-that-is-32-chars-long",
      DATABASE_FILE: path.join(copy.root, "themes.db"),
      UPLOAD_DIR: path.join(copy.root, "uploads"),
      SCREENSHOT_ENABLED: "false",
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let text = "";
  child.stdout.on("data", (chunk) => (text += chunk));
  child.stderr.on("data", (chunk) => (text += chunk));
  const exited = new Promise((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
  return { child, output: () => text, exited };
}

async function waitFor(output, pattern) {
  const deadline = Date.now() + 8000;
  while (!pattern.test(output())) {
    if (Date.now() > deadline)
      throw new Error(`Timed out waiting for ${pattern}: ${output()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("server.js", { timeout: 20000 }, () => {
  for (const signal of ["SIGTERM", "SIGINT"]) {
    it(`closes and exits with code 0 on ${signal}`, async () => {
      const held = await holdPort();
      const { port } = held;
      await new Promise((resolve) => held.server.close(resolve));

      const run = start(port);
      await waitFor(run.output, /listening/);
      run.child.kill(signal);
      const { code } = await run.exited;

      assert.equal(code, 0, run.output());
      assert.match(run.output(), new RegExp(`${signal} received`));
    });
  }

  it("logs a listen failure and exits with code 1", async () => {
    const held = await holdPort();
    try {
      const run = start(held.port);
      const { code } = await run.exited;
      assert.equal(code, 1, run.output());
      assert.match(run.output(), /could not start[\s\S]*EADDRINUSE/);
      assert.doesNotMatch(
        run.output(),
        /listening/,
        "a failed start must not claim to listen",
      );
    } finally {
      await new Promise((resolve) => held.server.close(resolve));
    }
  });
});
