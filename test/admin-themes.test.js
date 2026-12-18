import { describe, it, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import request from "supertest";
import { JSDOM } from "jsdom";
import { createApp } from "../lib/app.js";
import { createThemeRepository } from "../repositories/theme-repository.js";
import { createCategoryRepository } from "../repositories/category-repository.js";
import { loadConfig } from "../config/index.js";
import { hashPassword } from "../lib/password.js";
import { freshDb, SAMPLE } from "./helpers/db.js";

const PASSWORD = "correct horse battery staple";
const PASSWORD_HASH = await hashPassword(PASSWORD);

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082",
  "hex",
);

let uploadDir;
let app;
let themes;
let categories;
let session;
let csrfCookie;
let token;
let config;

after(() => {
  if (uploadDir) rmSync(uploadDir, { recursive: true, force: true });
});

beforeEach(async () => {
  uploadDir = mkdtempSync(path.join(tmpdir(), "standalone-themes-"));
  for (const entry of SAMPLE)
    writeFileSync(path.join(uploadDir, entry.imageFile), PNG);

  config = loadConfig({
    ADMIN_USERNAME: "chris",
    ADMIN_PASSWORD_HASH: PASSWORD_HASH,
    SESSION_SECRET: "a-secret-for-tests-that-is-32-chars-long",
    UPLOAD_DIR: uploadDir,
  });

  const db = freshDb(SAMPLE);
  themes = createThemeRepository(db);
  categories = createCategoryRepository(db);
  app = createApp({ config, themes, categories });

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

const cookies = () => `${session}; ${csrfCookie}`;
const get = (url) => request(app).get(url).set("Cookie", cookies());
const post = (url, body = {}) =>
  request(app)
    .post(url)
    .set("Cookie", cookies())
    .type("form")
    .send({ _csrf: token, ...body });

function upload(url, fields, file = PNG, filename = "shot.png") {
  const req = request(app)
    .post(url)
    .set("Cookie", cookies())
    .field("_csrf", token);
  for (const [key, value] of Object.entries(fields))
    req.field(key, String(value));
  return file ? req.attach("image", file, filename) : req;
}

const names = () => themes.list().map((theme) => theme.name);

describe("GET /admin/themes", () => {
  it("lists every theme in order", async () => {
    const res = await get("/admin/themes").expect(200);
    for (const name of ["Aurora", "Basalt", "Cinder"])
      assert.ok(res.text.includes(name));
  });

  it("shows each screenshot through the media route", async () => {
    const res = await get("/admin/themes").expect(200);
    assert.ok(res.text.includes("/media/theme/1"));
  });

  it("offers an add button, edit links and pin buttons", async () => {
    const res = await get("/admin/themes").expect(200);
    assert.ok(res.text.includes('href="/admin/themes/new"'));
    assert.ok(res.text.includes('href="/admin/themes/1/edit"'));
    assert.ok(res.text.includes('action="/admin/themes/1/pin"'));
  });

  it("gives a pinned row arrows and an unpin button", async () => {
    themes.pin(1);
    const res = await get("/admin/themes").expect(200);
    const doc = new JSDOM(res.text).window.document;
    assert.ok(doc.querySelector('[aria-label="Move Aurora up"]'));
    assert.ok(doc.querySelector('[aria-label="Move Aurora down"]'));
    assert.ok(doc.querySelector('[aria-label="Unpin Aurora"]'));
    assert.equal(doc.querySelector('[aria-label="Pin Aurora"]'), null);
  });

  it("gives an unpinned row a pin button and no arrows", async () => {
    themes.pin(1);
    const res = await get("/admin/themes").expect(200);
    const doc = new JSDOM(res.text).window.document;
    assert.ok(doc.querySelector('[aria-label="Pin Basalt"]'));
    assert.equal(doc.querySelector('[aria-label="Move Basalt up"]'), null);
    assert.equal(doc.querySelector('[aria-label="Move Basalt down"]'), null);
  });

  it("disables the arrows at the ends of the pinned group", async () => {
    themes.pin(1);
    themes.pin(2);
    const res = await get("/admin/themes").expect(200);
    const doc = new JSDOM(res.text).window.document;
    assert.ok(doc.querySelector('[aria-label="Move Aurora up"]').disabled);
    assert.ok(!doc.querySelector('[aria-label="Move Aurora down"]').disabled);
    assert.ok(!doc.querySelector('[aria-label="Move Basalt up"]').disabled);
    assert.ok(doc.querySelector('[aria-label="Move Basalt down"]').disabled);
  });

  it("sends the opposite value on each pin button", async () => {
    themes.pin(1);
    const res = await get("/admin/themes").expect(200);
    const doc = new JSDOM(res.text).window.document;
    const value = (id) =>
      doc.querySelector(
        `form[action="/admin/themes/${id}/pin"] input[name="pinned"]`,
      ).value;
    assert.equal(value(1), "0");
    assert.equal(value(2), "1");
  });

  it("turns one row into a confirm strip when asked", async () => {
    const res = await get("/admin/themes?confirm=2").expect(200);
    assert.ok(res.text.includes("/admin/themes/2/delete"));
    assert.match(res.text, /Delete[\s\S]{0,40}Basalt/);
  });
});

describe("GET /admin/themes/new and /:id/edit", () => {
  it("offers an empty form", async () => {
    const res = await get("/admin/themes/new").expect(200);
    assert.ok(res.text.includes('name="title"'));
    assert.ok(res.text.includes('name="url"'));
    assert.ok(res.text.includes('name="categoryId"'));
    assert.ok(res.text.includes('type="file"'));
  });

  it("fills the form in when editing", async () => {
    const res = await get("/admin/themes/1/edit").expect(200);
    assert.ok(res.text.includes('value="Aurora"'));
    assert.ok(res.text.includes('value="https://aurora.test"'));
    assert.ok(res.text.includes("/media/theme/1"));
  });

  it("offers a drop zone that still holds the real file chooser", async () => {
    const res = await get("/admin/themes/new").expect(200);
    const doc = new JSDOM(res.text).window.document;
    const zone = doc.getElementById("drop-zone");
    assert.ok(zone, "there should be a drop zone");
    const input = zone.querySelector('input[type="file"]#image');
    assert.ok(
      input,
      "the real chooser must live inside it, so the form works without scripts",
    );
    assert.equal(input.getAttribute("name"), "image");
    assert.ok(input.hasAttribute("required"));
    assert.match(input.getAttribute("accept"), /image\/png/);
  });

  it("says the size limit and the formats before anything is chosen", async () => {
    const res = await get("/admin/themes/new").expect(200);
    const text = new JSDOM(res.text).window.document.getElementById(
      "drop-zone",
    ).textContent;
    assert.match(text, /5 MB/);
    assert.match(text, /PNG/);
    assert.match(text, /GIF/);
  });

  it("shows the current screenshot as the starting preview when editing", async () => {
    const res = await get("/admin/themes/1/edit").expect(200);
    const preview = new JSDOM(res.text).window.document.getElementById(
      "drop-preview",
    );
    assert.equal(preview.getAttribute("src"), "/media/theme/1");
    assert.equal(preview.classList.contains("hidden"), false);
  });

  it("starts with no preview when adding", async () => {
    const res = await get("/admin/themes/new").expect(200);
    const preview = new JSDOM(res.text).window.document.getElementById(
      "drop-preview",
    );
    assert.equal(preview.classList.contains("hidden"), true);
  });

  it("does not require a new screenshot when editing", async () => {
    const res = await get("/admin/themes/1/edit").expect(200);
    const input = new JSDOM(res.text).window.document.getElementById("image");
    assert.equal(input.hasAttribute("required"), false);
  });

  it("answers 404 for a theme that does not exist", async () => {
    await get("/admin/themes/99/edit").expect(404);
  });

  it("shows the admin 404 page for a theme that does not exist", async () => {
    const res = await get("/admin/themes/99/edit")
      .set("Accept", "text/html")
      .expect(404);
    assert.match(res.headers["content-type"], /text\/html/);
    assert.equal(res.headers["cache-control"], "no-store");
    const doc = new JSDOM(res.text).window.document;
    assert.match(doc.querySelector("h1").textContent, /not found/i);
    const links = [...doc.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    );
    assert.ok(
      links.includes("/admin"),
      "a signed-in admin is offered the dashboard",
    );
  });
});

describe("POST /admin/themes", () => {
  it("creates a theme with its screenshot", async () => {
    const res = await upload("/admin/themes", {
      title: "Dune",
      url: "https://dune.test",
      categoryId: 1,
    });
    assert.equal(res.status, 302);
    assert.ok(names().includes("Dune"));

    const created = themes.list().find((theme) => theme.name === "Dune");
    assert.ok(
      existsSync(path.join(uploadDir, themes.findById(created.id).imageFile)),
    );
  });

  it("refuses a blank title", async () => {
    await upload("/admin/themes", {
      title: "   ",
      url: "https://dune.test",
      categoryId: 1,
    });
    assert.equal(themes.list().length, 3);
  });

  it("refuses an address that is not http or https", async () => {
    await upload("/admin/themes", {
      title: "Dune",
      url: "javascript:alert(1)",
      categoryId: 1,
    });
    assert.equal(themes.list().length, 3);
  });

  it("refuses a category that does not exist", async () => {
    await upload("/admin/themes", {
      title: "Dune",
      url: "https://dune.test",
      categoryId: 99,
    });
    assert.equal(themes.list().length, 3);
  });

  it("refuses a creation with no screenshot", async () => {
    await upload(
      "/admin/themes",
      { title: "Dune", url: "https://dune.test", categoryId: 1 },
      null,
    );
    assert.equal(themes.list().length, 3);
  });

  it("leaves nothing on disk when it refuses", async () => {
    const before = readdirSync(uploadDir).length;
    await upload("/admin/themes", {
      title: "",
      url: "https://dune.test",
      categoryId: 1,
    });
    assert.equal(readdirSync(uploadDir).length, before);
  });
});

describe("POST /admin/themes/:id", () => {
  it("updates the fields without a new screenshot", async () => {
    const before = themes.findById(1).imageFile;
    await post("/admin/themes/1", {
      title: "Aurora Two",
      url: "https://aurora2.test",
      categoryId: 2,
    }).expect(302);

    const theme = themes.findById(1);
    assert.equal(theme.title, "Aurora Two");
    assert.equal(theme.categoryId, 2);
    assert.equal(theme.imageFile, before);
  });

  it("replaces the screenshot and deletes the old file", async () => {
    const before = themes.findById(1).imageFile;
    await upload("/admin/themes/1", {
      title: "Aurora",
      url: "https://aurora.test",
      categoryId: 1,
    });

    const after = themes.findById(1).imageFile;
    assert.notEqual(after, before);
    assert.ok(existsSync(path.join(uploadDir, after)));
    assert.ok(
      !existsSync(path.join(uploadDir, before)),
      "the replaced file must be deleted",
    );
  });

  it("refuses a bad address and changes nothing", async () => {
    await post("/admin/themes/1", {
      title: "Aurora",
      url: "javascript:alert(1)",
      categoryId: 1,
    });
    assert.equal(themes.findById(1).url, "https://aurora.test");
  });
});

describe("descriptions", () => {
  it("offers a description field on the form", async () => {
    const res = await get("/admin/themes/new").expect(200);
    assert.ok(res.text.includes('name="description"'));
  });

  it("saves one given at creation", async () => {
    await upload("/admin/themes", {
      title: "Dune",
      url: "https://dune.test",
      categoryId: 1,
      description: "A spare theme for long reads.",
    });
    const created = themes.list().find((theme) => theme.name === "Dune");
    assert.equal(
      themes.findById(created.id).description,
      "A spare theme for long reads.",
    );
  });

  it("accepts a theme with no description at all", async () => {
    await upload("/admin/themes", {
      title: "Dune",
      url: "https://dune.test",
      categoryId: 1,
    });
    const created = themes.list().find((theme) => theme.name === "Dune");
    assert.equal(themes.findById(created.id).description, "");
  });

  it("trims what was typed", async () => {
    await upload("/admin/themes", {
      title: "Dune",
      url: "https://dune.test",
      categoryId: 1,
      description: "   Spare and quiet.   ",
    });
    const created = themes.list().find((theme) => theme.name === "Dune");
    assert.equal(themes.findById(created.id).description, "Spare and quiet.");
  });

  it("shows the description when editing", async () => {
    themes.update(1, {
      title: "Aurora",
      url: "https://aurora.test",
      categoryId: 1,
      description: "Bright and roomy.",
    });
    const res = await get("/admin/themes/1/edit").expect(200);
    assert.ok(res.text.includes("Bright and roomy."));
  });

  it("changes one on update, and clears it when emptied", async () => {
    await post("/admin/themes/1", {
      title: "Aurora",
      url: "https://aurora.test",
      categoryId: 1,
      description: "Bright and roomy.",
    }).expect(302);
    assert.equal(themes.findById(1).description, "Bright and roomy.");

    await post("/admin/themes/1", {
      title: "Aurora",
      url: "https://aurora.test",
      categoryId: 1,
      description: "",
    }).expect(302);
    assert.equal(themes.findById(1).description, "");
  });

  it("refuses one that runs too long, keeping what was typed", async () => {
    const tooLong = "x".repeat(301);
    const res = await upload("/admin/themes", {
      title: "Dune",
      url: "https://dune.test",
      categoryId: 1,
      description: tooLong,
    });
    assert.equal(themes.list().length, 3);
    assert.match(res.text, /300/);
    assert.ok(res.text.includes(tooLong));
  });

  it("accepts one of exactly the limit", async () => {
    await upload("/admin/themes", {
      title: "Dune",
      url: "https://dune.test",
      categoryId: 1,
      description: "x".repeat(300),
    });
    assert.ok(themes.list().some((theme) => theme.name === "Dune"));
  });
});

describe("POST /admin/themes/:id/delete", () => {
  it("deletes the theme and its file", async () => {
    const file = themes.findById(2).imageFile;
    await post("/admin/themes/2/delete").expect(302);
    assert.equal(themes.findById(2), undefined);
    assert.ok(
      !existsSync(path.join(uploadDir, file)),
      "the screenshot must be deleted too",
    );
  });
});

describe("GET /", () => {
  it("shows pinned themes first and the rest newest first", async () => {
    themes.pin(3);
    const res = await request(app).get("/").expect(200);
    const at = (name) => res.text.indexOf(name);
    assert.ok(at("Cinder") < at("Aurora"), "pinned Cinder comes first");
    assert.ok(at("Aurora") < at("Basalt"), "newer Aurora comes before Basalt");
  });
});

describe("POST /admin/themes/:id/move", () => {
  beforeEach(() => {
    themes.pin(1);
    themes.pin(2);
    themes.pin(3);
  });

  it("moves a theme up", async () => {
    await post("/admin/themes/2/move", { direction: "up" }).expect(302);
    assert.deepEqual(names(), ["Basalt", "Aurora", "Cinder"]);
  });

  it("moves a theme down", async () => {
    await post("/admin/themes/2/move", { direction: "down" }).expect(302);
    assert.deepEqual(names(), ["Aurora", "Cinder", "Basalt"]);
  });

  it("does nothing at the ends", async () => {
    await post("/admin/themes/1/move", { direction: "up" }).expect(302);
    await post("/admin/themes/3/move", { direction: "down" }).expect(302);
    assert.deepEqual(names(), ["Aurora", "Basalt", "Cinder"]);
  });

  it("ignores a direction it does not know", async () => {
    await post("/admin/themes/2/move", { direction: "sideways" }).expect(302);
    assert.deepEqual(names(), ["Aurora", "Basalt", "Cinder"]);
  });

  it("does nothing to a theme that is not pinned", async () => {
    themes.unpin(2);
    const before = names();
    await post("/admin/themes/2/move", { direction: "up" }).expect(302);
    assert.deepEqual(names(), before);
  });
});

describe("POST /admin/themes/:id/pin", () => {
  it("pins a theme", async () => {
    await post("/admin/themes/3/pin", { pinned: "1" }).expect(302);
    assert.deepEqual(names(), ["Cinder", "Aurora", "Basalt"]);
  });

  it("unpins a theme", async () => {
    themes.pin(3);
    await post("/admin/themes/3/pin", { pinned: "0" }).expect(302);
    assert.deepEqual(names(), ["Aurora", "Basalt", "Cinder"]);
  });

  it("sends the admin back to the list", async () => {
    const res = await post("/admin/themes/3/pin", { pinned: "1" }).expect(302);
    assert.equal(res.headers.location, "/admin/themes");
  });

  it("ignores a value it does not know", async () => {
    await post("/admin/themes/3/pin", { pinned: "yes" }).expect(302);
    assert.deepEqual(names(), ["Aurora", "Basalt", "Cinder"]);
  });

  it("redirects for a theme that does not exist", async () => {
    await post("/admin/themes/99/pin", { pinned: "1" }).expect(302);
    await post("/admin/themes/abc/pin", { pinned: "1" }).expect(302);
    assert.deepEqual(names(), ["Aurora", "Basalt", "Cinder"]);
  });

  it("refuses a request without a CSRF token", async () => {
    await request(app)
      .post("/admin/themes/3/pin")
      .set("Cookie", cookies())
      .type("form")
      .send({ pinned: "1" })
      .expect(403);
    assert.deepEqual(names(), ["Aurora", "Basalt", "Cinder"]);
  });
});

describe("the guard", () => {
  it("keeps every theme route to whoever is signed in", async () => {
    await request(app).get("/admin/themes").expect(302);
    await request(app).get("/admin/themes/new").expect(302);
    await request(app).get("/admin/themes/1/edit").expect(302);
    await request(app)
      .post("/admin/themes")
      .type("form")
      .send({ title: "Sneaky" })
      .expect(403);
    await request(app)
      .post("/admin/themes/1")
      .type("form")
      .send({ title: "Sneaky" })
      .expect(403);
    await request(app)
      .post("/admin/themes/1/delete")
      .type("form")
      .send({})
      .expect(403);
    await request(app)
      .post("/admin/themes/1/move")
      .type("form")
      .send({ direction: "up" })
      .expect(403);
    await request(app)
      .post("/admin/themes/3/pin")
      .type("form")
      .send({ pinned: "1" })
      .expect(403);

    assert.deepEqual(names(), ["Aurora", "Basalt", "Cinder"]);
    assert.equal(themes.findById(1).title, "Aurora");
  });
});

describe("what the public page shows", () => {
  it("shows a theme created through the dashboard", async () => {
    await upload("/admin/themes", {
      title: "Dune",
      url: "https://dune.test",
      categoryId: 1,
    });
    const res = await request(app).get("/").expect(200);
    assert.ok(res.text.includes("Dune"));
  });
});

describe("saving a generated screenshot", () => {
  function pending() {
    const name = `${"ab".repeat(16)}.png`;
    const dir = path.join(uploadDir, "tmp");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, name), PNG);
    return name;
  }

  it("keeps a generated screenshot when a theme is added", async () => {
    const name = pending();

    await upload(
      "/admin/themes",
      {
        title: "Delta",
        url: "https://delta.test",
        categoryId: "1",
        description: "",
        mode: "generate",
        generatedFile: name,
      },
      null,
    ).expect(302);

    const listed = themes.list().find((theme) => theme.name === "Delta");
    assert.ok(listed, "the theme was saved");

    const added = themes.findById(listed.id);
    assert.match(added.imageFile, /^[0-9a-f]{32}\.png$/);
    assert.equal(existsSync(path.join(uploadDir, added.imageFile)), true);
    assert.equal(existsSync(path.join(uploadDir, "tmp", name)), false);
  });

  it("replaces the screenshot of an existing theme", async () => {
    const before = themes.findById(1).imageFile;
    const name = pending();

    await upload(
      "/admin/themes/1",
      {
        title: "Aurora",
        url: "https://aurora.test",
        categoryId: "1",
        description: "",
        mode: "generate",
        generatedFile: name,
      },
      null,
    ).expect(302);

    const after = themes.findById(1).imageFile;
    assert.notEqual(after, before);
    assert.equal(existsSync(path.join(uploadDir, before)), false);
    assert.equal(existsSync(path.join(uploadDir, after)), true);
  });

  it("refuses a generated name it never handed out", async () => {
    const res = await upload(
      "/admin/themes",
      {
        title: "Echo",
        url: "https://echo.test",
        categoryId: "1",
        description: "",
        mode: "generate",
        generatedFile: "../../themes.db",
      },
      null,
    ).expect(200);

    assert.match(res.text, /screenshot/i);
    assert.equal(
      themes.list().some((theme) => theme.name === "Echo"),
      false,
    );
  });

  it("keeps the screenshot an edited theme already has when nothing new arrives", async () => {
    const before = themes.findById(1).imageFile;

    await upload(
      "/admin/themes/1",
      {
        title: "Aurora renamed",
        url: "https://aurora.test",
        categoryId: "1",
        description: "",
        mode: "generate",
        generatedFile: "",
      },
      null,
    ).expect(302);

    assert.equal(themes.findById(1).imageFile, before);
    assert.equal(themes.findById(1).title, "Aurora renamed");
  });

  it("still takes an uploaded picture when the mode is upload", async () => {
    await upload("/admin/themes", {
      title: "Foxtrot",
      url: "https://foxtrot.test",
      categoryId: "1",
      description: "",
      mode: "upload",
    }).expect(302);

    const listed = themes.list().find((theme) => theme.name === "Foxtrot");
    assert.ok(listed);
    assert.equal(
      existsSync(path.join(uploadDir, themes.findById(listed.id).imageFile)),
      true,
    );
  });

  it("ignores a waiting capture when the mode is upload", async () => {
    const name = pending();

    await upload("/admin/themes", {
      title: "Golf",
      url: "https://golf.test",
      categoryId: "1",
      description: "",
      mode: "upload",
      generatedFile: name,
    }).expect(302);

    const added = themes.list().find((theme) => theme.name === "Golf");
    assert.ok(added);
    assert.equal(existsSync(path.join(uploadDir, "tmp", name)), true);
  });
});

describe("when saving an edited theme fails", () => {
  function failingApp() {
    const failing = {
      ...themes,
      update() {
        throw new Error("FOREIGN KEY constraint failed");
      },
    };
    return createApp({ config, themes: failing, categories });
  }

  function uploadTo(target, url, fields, file = PNG) {
    const req = request(target)
      .post(url)
      .set("Cookie", cookies())
      .field("_csrf", token);
    for (const [key, value] of Object.entries(fields))
      req.field(key, String(value));
    return file ? req.attach("image", file, "shot.png") : req;
  }

  const filesInUploadDir = () =>
    readdirSync(uploadDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();

  it("removes the new upload and shows the form again", async () => {
    const before = filesInUploadDir();

    const res = await uploadTo(failingApp(), "/admin/themes/1", {
      title: "Aurora renamed",
      url: "https://aurora.test",
      categoryId: "1",
      description: "",
      mode: "upload",
    }).expect(200);

    assert.match(res.text, /could not be saved/);
    assert.deepEqual(
      filesInUploadDir(),
      before,
      "the new upload must not be left behind",
    );
    assert.equal(themes.findById(1).title, "Aurora");
    assert.equal(
      existsSync(path.join(uploadDir, themes.findById(1).imageFile)),
      true,
    );
  });

  it("removes the promoted screenshot too", async () => {
    const name = `${"cd".repeat(16)}.png`;
    mkdirSync(path.join(uploadDir, "tmp"), { recursive: true });
    writeFileSync(path.join(uploadDir, "tmp", name), PNG);
    const before = filesInUploadDir();

    await uploadTo(
      failingApp(),
      "/admin/themes/1",
      {
        title: "Aurora",
        url: "https://aurora.test",
        categoryId: "1",
        description: "",
        mode: "generate",
        generatedFile: name,
      },
      null,
    ).expect(200);

    assert.deepEqual(
      filesInUploadDir(),
      before,
      "the promoted file must not be left behind",
    );
  });
});

describe("editing a theme that was deleted meanwhile", () => {
  it("removes the pending generated screenshot", async () => {
    const name = `${"ef".repeat(16)}.png`;
    mkdirSync(path.join(uploadDir, "tmp"), { recursive: true });
    writeFileSync(path.join(uploadDir, "tmp", name), PNG);

    const res = await upload(
      "/admin/themes/99",
      {
        title: "Gone",
        url: "https://gone.test",
        categoryId: "1",
        description: "",
        mode: "generate",
        generatedFile: name,
      },
      null,
    ).expect(302);

    assert.equal(res.headers.location, "/admin/themes");
    assert.equal(existsSync(path.join(uploadDir, "tmp", name)), false);
  });
});
