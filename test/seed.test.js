import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { openDatabase } from "../lib/db.js";
import { projectCopy } from "./helpers/project-copy.js";

let copy;
let run = 0;

before(() => {
  copy = projectCopy(["scripts/seed.js"]);
});

after(() => {
  copy?.cleanup();
});

function workspace(setup = () => {}) {
  run += 1;
  const dir = path.join(copy.root, `run-${run}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const databaseFile = path.join(dir, "themes.db");
  const uploadDir = path.join(dir, "uploads");
  const db = openDatabase(databaseFile);
  setup(db);
  db.close();
  return { databaseFile, uploadDir };
}

function seed({ databaseFile, uploadDir }) {
  return spawnSync(
    process.execPath,
    [path.join(copy.root, "scripts", "seed.js")],
    {
      cwd: copy.root,
      encoding: "utf8",
      timeout: 15000,
      env: {
        PATH: process.env.PATH,
        ADMIN_USERNAME: "chris",
        ADMIN_PASSWORD_HASH: "scrypt$c2FsdA==$a2V5",
        SESSION_SECRET: "a-secret-for-tests-that-is-32-chars-long",
        DATABASE_FILE: databaseFile,
        UPLOAD_DIR: uploadDir,
      },
    },
  );
}

function rows(databaseFile, sql) {
  const db = openDatabase(databaseFile);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

describe("scripts/seed.js", { timeout: 60000 }, () => {
  it("seeds an empty database and writes one image per theme", () => {
    const paths = workspace();
    const result = seed(paths);
    assert.equal(result.status, 0, result.stderr);

    const themes = rows(paths.databaseFile, "SELECT image_file FROM themes");
    assert.equal(themes.length, 5);
    const written = readdirSync(paths.uploadDir).sort();
    assert.deepEqual(written, themes.map((row) => row.image_file).sort());
  });

  it("reuses categories that already exist instead of crashing", () => {
    const paths = workspace((db) => {
      db.prepare("INSERT INTO categories (name, position) VALUES (?, ?)").run(
        "Blog",
        1,
      );
      db.prepare("INSERT INTO categories (name, position) VALUES (?, ?)").run(
        "Recipes",
        2,
      );
    });
    const result = seed(paths);
    assert.equal(result.status, 0, result.stderr);

    const categories = rows(
      paths.databaseFile,
      "SELECT name FROM categories ORDER BY position",
    );
    assert.deepEqual(
      categories.map((row) => row.name),
      ["Blog", "Recipes", "Portfolio", "Gallery"],
    );
    const blogThemes = rows(
      paths.databaseFile,
      "SELECT themes.title FROM themes JOIN categories ON categories.id = themes.category_id" +
        " WHERE categories.name = 'Blog' ORDER BY themes.title",
    );
    assert.deepEqual(
      blogThemes.map((row) => row.title),
      ["Cinder", "Dune"],
    );
  });

  it("does not overwrite an image already in the upload folder", () => {
    const paths = workspace();
    mkdirSync(paths.uploadDir, { recursive: true });
    writeFileSync(path.join(paths.uploadDir, "aurora.svg"), "mine");

    const result = seed(paths);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readFileSync(path.join(paths.uploadDir, "aurora.svg"), "utf8"),
      "mine",
    );
  });

  it("leaves no image files behind when the transaction rolls back", () => {
    const paths = workspace((db) => {
      db.exec(
        "CREATE TRIGGER refuse_ember BEFORE INSERT ON themes WHEN NEW.title = 'Ember'" +
          " BEGIN SELECT RAISE(ABORT, 'refused for the test'); END",
      );
    });
    const result = seed(paths);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /refused for the test/);

    assert.equal(rows(paths.databaseFile, "SELECT id FROM themes").length, 0);
    assert.equal(
      rows(paths.databaseFile, "SELECT id FROM categories").length,
      0,
    );
    assert.deepEqual(readdirSync(paths.uploadDir), []);
  });
});
