import { describe, it, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import http from "node:http";
import path from "node:path";
import request from "supertest";
import { createApp } from "../lib/app.js";
import { createThemeRepository } from "../repositories/theme-repository.js";
import { createCategoryRepository } from "../repositories/category-repository.js";
import { loadConfig } from "../config/index.js";
import { hashPassword } from "../lib/password.js";
import { freshDb, SAMPLE } from "./helpers/db.js";

const PASSWORD = "correct horse battery staple";

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082",
  "hex",
);

let uploadDir;
let app;
let session;
let csrfCookie;
let token;

after(() => {
  if (uploadDir) rmSync(uploadDir, { recursive: true, force: true });
});

beforeEach(async () => {
  uploadDir = mkdtempSync(path.join(tmpdir(), "standalone-limit-"));

  const config = loadConfig({
    ADMIN_USERNAME: "chris",
    ADMIN_PASSWORD_HASH: hashPassword(PASSWORD),
    SESSION_SECRET: "a-secret-that-is-long-enough-for-tests",
    UPLOAD_DIR: uploadDir,
    MAX_IMAGE_BYTES: "2048",
  });

  const db = freshDb(SAMPLE);
  app = createApp({
    config,
    themes: createThemeRepository(db),
    categories: createCategoryRepository(db),
  });

  const page = await request(app).get("/admin/login").expect(200);
  csrfCookie = (page.headers["set-cookie"] ?? [])
    .map((c) => c.split(";")[0])
    .join("; ");
  token = /name="_csrf" value="([^"]+)"/.exec(page.text)[1];

  const res = await request(app)
    .post("/admin/login")
    .set("Cookie", csrfCookie)
    .type("form")
    .send({ _csrf: token, username: "chris", password: PASSWORD })
    .expect(302);

  session = (res.headers["set-cookie"] ?? [])
    .find((c) => c.startsWith("admin_session="))
    .split(";")[0];
});

const filesIn = () =>
  readdirSync(uploadDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

function send(bytes) {
  const contents = Buffer.concat([
    PNG,
    Buffer.alloc(Math.max(0, bytes - PNG.length)),
  ]);
  return request(app)
    .post("/admin/themes")
    .set("Cookie", `${session}; ${csrfCookie}`)
    .field("_csrf", token)
    .field("title", "Too big")
    .field("url", "https://toobig.test")
    .field("categoryId", "1")
    .field("description", "")
    .attach("image", contents, "shot.png");
}

const BOUNDARY = "----limit-test-boundary";

const PAUSE = Symbol("pause");

function part(disposition, body, type) {
  const head =
    `--${BOUNDARY}\r\nContent-Disposition: form-data; ${disposition}\r\n` +
    (type ? `Content-Type: ${type}\r\n` : "") +
    "\r\n";
  return Buffer.concat([
    Buffer.from(head),
    Buffer.from(body),
    Buffer.from("\r\n"),
  ]);
}

function postSlowly(cookie, pieces) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app).listen(0, "127.0.0.1", async () => {
      const finish = (result, error) => {
        server.close();
        if (error) reject(error);
        else resolve(result);
      };

      const req = http.request(
        {
          host: "127.0.0.1",
          port: server.address().port,
          method: "POST",
          path: "/admin/themes",
          headers: {
            Cookie: cookie,
            "Content-Type": `multipart/form-data; boundary=${BOUNDARY}`,
          },
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            text += chunk;
          });
          res.on("end", () => finish({ status: res.statusCode, text }));
        },
      );
      req.on("error", (error) => finish(null, error));

      for (const piece of pieces) {
        if (piece === PAUSE) await new Promise((wait) => setTimeout(wait, 300));
        else req.write(piece);
      }
      req.end(`--${BOUNDARY}--\r\n`);
    });
  });
}

describe("the configured screenshot size limit", () => {
  it("refuses a screenshot over it, and says how large it may be", async () => {
    const res = await send(4096);
    assert.equal(res.status, 200);
    assert.match(res.text, /larger than the 2 KB limit/);
    assert.ok(
      !res.text.includes("NaN"),
      "the limit must be a number in the message",
    );
  });

  it("leaves nothing behind when it refuses", async () => {
    await send(4096);
    assert.deepEqual(filesIn(), []);
  });

  it("accepts a screenshot under it", async () => {
    const res = await send(1024);
    assert.equal(res.status, 302);
    assert.equal(filesIn().length, 1);
  });

  it("gives the size message, not a forgery refusal, when the token comes after the file", async () => {
    const tokenPart = part('name="_csrf"', token);
    const nextBoundary = Buffer.from(`--${BOUNDARY}\r\n`);
    const res = await postSlowly(`${session}; ${csrfCookie}`, [
      part('name="title"', "Too big"),
      part(
        'name="image"; filename="shot.png"',
        Buffer.concat([PNG, Buffer.alloc(8192)]),
        "image/png",
      ),
      nextBoundary,
      PAUSE,
      tokenPart.subarray(nextBoundary.length),
    ]);

    assert.equal(res.status, 413);
    assert.match(res.text, /larger than the 2 KB limit/);
    assert.deepEqual(filesIn(), []);
  });

  it("still refuses a wrong token sent before an oversized file", async () => {
    const contents = Buffer.concat([PNG, Buffer.alloc(4096)]);
    await request(app)
      .post("/admin/themes")
      .set("Cookie", `${session}; ${csrfCookie}`)
      .field("_csrf", "not-the-token")
      .attach("image", contents, "shot.png")
      .expect(403);
    assert.deepEqual(filesIn(), []);
  });

  it("adds nothing when an oversized upload carries no token", async () => {
    const contents = Buffer.concat([PNG, Buffer.alloc(4096)]);
    await request(app)
      .post("/admin/themes")
      .set("Cookie", `${session}; ${csrfCookie}`)
      .field("mode", "generate")
      .field("title", "Forged")
      .field("url", "https://forged.test")
      .field("categoryId", "1")
      .attach("image", contents, "shot.png")
      .expect(413);

    const list = await request(app)
      .get("/admin/themes")
      .set("Cookie", session)
      .expect(200);
    assert.ok(!list.text.includes("Forged"));
  });
});
