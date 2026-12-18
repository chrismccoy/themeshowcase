import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { createApp } from "../lib/app.js";
import { createThemeRepository } from "../repositories/theme-repository.js";
import { createCategoryRepository } from "../repositories/category-repository.js";
import { loadConfig } from "../config/index.js";
import { hashPassword } from "../lib/password.js";
import { freshDb, SAMPLE } from "./helpers/db.js";

const PASSWORD = "correct horse battery staple";
const PASSWORD_HASH = await hashPassword(PASSWORD);

const CONFIG = loadConfig({
  ADMIN_USERNAME: "chris",
  ADMIN_PASSWORD_HASH: PASSWORD_HASH,
  SESSION_SECRET: "a-secret-for-tests-that-is-32-chars-long",
});

const SECRET = "no such table: themes_secret_detail";

const db = freshDb(SAMPLE);
const real = createThemeRepository(db);
const themes = {
  ...real,
  list() {
    throw new Error(SECRET);
  },
};
const app = createApp({
  config: CONFIG,
  themes,
  categories: createCategoryRepository(db),
});

let session;

before(async () => {
  const page = await request(app).get("/admin/login").expect(200);
  const cookie = (page.headers["set-cookie"] ?? [])
    .map((c) => c.split(";")[0])
    .join("; ");
  const token = /name="_csrf" value="([^"]+)"/.exec(page.text)[1];

  const res = await request(app)
    .post("/admin/login")
    .set("Cookie", cookie)
    .type("form")
    .send({ _csrf: token, username: "chris", password: PASSWORD })
    .expect(302);

  session = (res.headers["set-cookie"] ?? [])
    .find((c) => c.startsWith("admin_session="))
    .split(";")[0];
});

describe("the error handler", () => {
  it("answers 500 with the error page and no stack trace", async (t) => {
    t.mock.method(console, "error", () => {});
    const res = await request(app)
      .get("/admin/themes")
      .set("Cookie", session)
      .set("Accept", "text/html")
      .expect(500);

    assert.match(res.headers["content-type"], /text\/html/);
    assert.match(res.text, /Temporarily unavailable/);
    assert.ok(
      !res.text.includes(SECRET),
      "the error message must not reach the client",
    );
    assert.ok(!/at [\w.<>]+ \(/.test(res.text), "no stack trace");
    assert.equal(res.headers["cache-control"], "no-store");
  });

  it("logs the error on the server", async (t) => {
    const logged = t.mock.method(console, "error", () => {});
    await request(app).get("/admin/themes").set("Cookie", session).expect(500);
    assert.ok(
      logged.mock.calls.some((call) =>
        call.arguments.some((arg) => arg?.message === SECRET),
      ),
      "the original error is logged",
    );
  });

  it("answers plain text to a client that does not take HTML", async (t) => {
    t.mock.method(console, "error", () => {});
    const res = await request(app)
      .get("/admin/themes")
      .set("Cookie", session)
      .set("Accept", "application/json")
      .expect(500);

    assert.match(res.headers["content-type"], /text\/plain/);
    assert.equal(res.text, "Internal Server Error");
  });

  it("keeps a client error's status without its details", async (t) => {
    t.mock.method(console, "error", () => {});
    const res = await request(app)
      .post("/admin/login")
      .set("Content-Type", "application/x-www-form-urlencoded")
      .send("a=" + "x".repeat(200 * 1024))
      .expect(413);

    assert.equal(res.text, "Payload Too Large");
    assert.ok(!/at [\w.<>]+ \(/.test(res.text), "no stack trace");
  });
});
