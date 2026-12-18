import { describe, it } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { createApp } from "../lib/app.js";
import { createThemeRepository } from "../repositories/theme-repository.js";
import { createCategoryRepository } from "../repositories/category-repository.js";
import { loadConfig } from "../config/index.js";
import { hashPassword } from "../lib/password.js";
import { freshDb, SAMPLE } from "./helpers/db.js";

const PASSWORD = "correct horse battery staple";

const CONFIG = loadConfig({
  ADMIN_USERNAME: "chris",
  ADMIN_PASSWORD_HASH: hashPassword(PASSWORD),
  SESSION_SECRET: "a-secret-that-is-long-enough-for-tests",
});

function app(config = CONFIG) {
  const db = freshDb(SAMPLE);
  return createApp({
    config,
    themes: createThemeRepository(db),
    categories: createCategoryRepository(db),
  });
}

async function loginPage(a) {
  const res = await request(a).get("/admin/login").expect(200);
  const cookie = (res.headers["set-cookie"] ?? [])
    .map((c) => c.split(";")[0])
    .join("; ");
  const token = /name="_csrf" value="([^"]+)"/.exec(res.text)[1];
  return { cookie, token };
}

const sessionCookieFrom = (res) =>
  (res.headers["set-cookie"] ?? []).find((c) => c.startsWith("admin_session="));

async function signIn(a) {
  const { cookie, token } = await loginPage(a);
  const res = await request(a)
    .post("/admin/login")
    .set("Cookie", cookie)
    .type("form")
    .send({ _csrf: token, username: "chris", password: PASSWORD })
    .expect(302);
  return { session: sessionCookieFrom(res).split(";")[0], cookie, token };
}

describe("GET /admin/login", () => {
  it("renders the login panel", async () => {
    const res = await request(app()).get("/admin/login").expect(200);
    assert.ok(res.text.includes("Sign in"));
    assert.ok(res.text.includes('name="username"'));
    assert.ok(res.text.includes('name="password"'));
  });

  it("carries a forgery token and asks not to be indexed", async () => {
    const res = await request(app()).get("/admin/login").expect(200);
    assert.match(res.text, /name="_csrf" value="[^"]+"/);
    assert.ok(res.text.includes('content="noindex, nofollow"'));
  });
});

describe("POST /admin/login", () => {
  it("signs in with the right credentials", async () => {
    const a = app();
    const { cookie, token } = await loginPage(a);
    const res = await request(a)
      .post("/admin/login")
      .set("Cookie", cookie)
      .type("form")
      .send({ _csrf: token, username: "chris", password: PASSWORD })
      .expect(302);
    assert.equal(res.headers.location, "/admin");
    assert.ok(sessionCookieFrom(res));
  });

  it("refuses a wrong password, and sets no session", async () => {
    const a = app();
    const { cookie, token } = await loginPage(a);
    const res = await request(a)
      .post("/admin/login")
      .set("Cookie", cookie)
      .type("form")
      .send({ _csrf: token, username: "chris", password: "wrong" })
      .expect(401);
    assert.equal(sessionCookieFrom(res), undefined);
    assert.ok(res.text.includes("Username or password is incorrect"));
  });

  it("refuses a wrong username with exactly the same message", async () => {
    const a = app();
    const { cookie, token } = await loginPage(a);
    const res = await request(a)
      .post("/admin/login")
      .set("Cookie", cookie)
      .type("form")
      .send({ _csrf: token, username: "someone", password: PASSWORD })
      .expect(401);
    assert.ok(res.text.includes("Username or password is incorrect"));
    assert.ok(!res.text.toLowerCase().includes("no such user"));
  });

  it("refuses a login carrying no forgery token", async () => {
    await request(app())
      .post("/admin/login")
      .type("form")
      .send({ username: "chris", password: PASSWORD })
      .expect(403);
  });

  it("stops answering after too many failures", async () => {
    const a = app();
    const { cookie, token } = await loginPage(a);
    const attempt = () =>
      request(a)
        .post("/admin/login")
        .set("Cookie", cookie)
        .type("form")
        .send({ _csrf: token, username: "chris", password: "wrong" });

    for (let i = 0; i < 5; i += 1) await attempt().expect(401);
    await attempt().expect(429);
  });
});

describe("the guard", () => {
  it("sends a signed out visitor from /admin to the login page", async () => {
    const res = await request(app()).get("/admin").expect(302);
    assert.equal(res.headers.location, "/admin/login");
  });

  it("lets a signed in visitor through", async () => {
    const a = app();
    const { session } = await signIn(a);
    await request(a).get("/admin").set("Cookie", session).expect(200);
  });

  it("treats an altered session cookie as signed out", async () => {
    const a = app();
    const { session } = await signIn(a);
    const tampered = session.replace(
      /\.(.)/,
      (match, c) => `.${c === "a" ? "b" : "a"}`,
    );
    const res = await request(a)
      .get("/admin")
      .set("Cookie", tampered)
      .expect(302);
    assert.equal(res.headers.location, "/admin/login");
  });

  it("sends a signed in visitor away from the login page", async () => {
    const a = app();
    const { session } = await signIn(a);
    const res = await request(a)
      .get("/admin/login")
      .set("Cookie", session)
      .expect(302);
    assert.equal(res.headers.location, "/admin");
  });
});

describe("POST /admin/logout", () => {
  it("clears the session", async () => {
    const a = app();
    const { session, cookie, token } = await signIn(a);
    const res = await request(a)
      .post("/admin/logout")
      .set("Cookie", `${session}; ${cookie}`)
      .type("form")
      .send({ _csrf: token })
      .expect(302);

    assert.equal(res.headers.location, "/admin/login");
    assert.match(sessionCookieFrom(res), /Max-Age=0/);
  });

  it("revokes the session, so a copy of the cookie stops working", async () => {
    const a = app();
    const { session, cookie, token } = await signIn(a);
    await request(a)
      .post("/admin/logout")
      .set("Cookie", `${session}; ${cookie}`)
      .type("form")
      .send({ _csrf: token })
      .expect(302);

    const res = await request(a)
      .get("/admin")
      .set("Cookie", session)
      .expect(302);
    assert.equal(res.headers.location, "/admin/login");
  });

  it("lets the administrator sign in again afterwards", async () => {
    const a = app();
    const first = await signIn(a);
    await request(a)
      .post("/admin/logout")
      .set("Cookie", `${first.session}; ${first.cookie}`)
      .type("form")
      .send({ _csrf: first.token })
      .expect(302);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await signIn(a);
    await request(a).get("/admin").set("Cookie", second.session).expect(200);
  });
});

describe("multipart forgery", () => {
  it("refuses a multipart logout carrying no token, and keeps the session", async () => {
    const a = app();
    const { session, cookie } = await signIn(a);
    await request(a)
      .post("/admin/logout")
      .set("Cookie", `${session}; ${cookie}`)
      .field("anything", "x")
      .expect(403);
    await request(a).get("/admin").set("Cookie", session).expect(200);
  });

  it("refuses a multipart category change carrying no token", async () => {
    const a = app();
    const { session, cookie } = await signIn(a);
    for (const route of ["/admin/categories", "/admin/categories/1/delete"]) {
      await request(a)
        .post(route)
        .set("Cookie", `${session}; ${cookie}`)
        .field("name", "Forged")
        .expect(403);
    }
  });

  it("refuses a multipart theme delete, move or pin carrying no token", async () => {
    const a = app();
    const { session, cookie } = await signIn(a);
    for (const action of ["delete", "move", "pin"]) {
      await request(a)
        .post(`/admin/themes/1/${action}`)
        .set("Cookie", `${session}; ${cookie}`)
        .field("direction", "up")
        .expect(403);
    }
  });
});

describe("the public page", () => {
  it("is untouched by any of this", async () => {
    await request(app()).get("/").expect(200);
    await request(app()).get("/health").expect(200);
  });
});

describe("admin wiring in createApp", () => {
  it("keeps a logout in the database, so the cookie stays refused after a restart", async () => {
    const db = freshDb(SAMPLE);
    const build = () =>
      createApp({
        config: CONFIG,
        themes: createThemeRepository(db),
        categories: createCategoryRepository(db),
        db,
      });

    const first = build();
    const { session, cookie, token } = await signIn(first);
    await request(first)
      .post("/admin/logout")
      .set("Cookie", `${session}; ${cookie}`)
      .type("form")
      .send({ _csrf: token })
      .expect(302);

    const res = await request(build())
      .get("/admin")
      .set("Cookie", session)
      .expect(302);
    assert.equal(res.headers.location, "/admin/login");
  });

  it("marks the flash cookie Secure in production", async () => {
    const config = { ...CONFIG, isProduction: true };
    const a = app(config);
    const { session, cookie, token } = await signIn(a);
    const res = await request(a)
      .post("/admin/categories")
      .set("Cookie", `${session}; ${cookie}`)
      .type("form")
      .send({ _csrf: token, name: "Shop" })
      .expect(302);
    const flash = (res.headers["set-cookie"] ?? []).find((c) =>
      c.startsWith("flash="),
    );
    assert.ok(flash, "a flash cookie is set");
    assert.match(flash, /;\s*Secure/);
  });
});
