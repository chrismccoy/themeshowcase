import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const SCHEMA_VERSION = 4;

const MIGRATIONS = {
  2: "ALTER TABLE themes ADD COLUMN description TEXT NOT NULL DEFAULT ''",
  3: "ALTER TABLE themes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
  4:
    "CREATE TABLE session_revocation (" +
    " id INTEGER PRIMARY KEY CHECK (id = 1), revoked_at INTEGER NOT NULL)",
};

export function openDatabase(file) {
  if (file !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(rootDir, file)), {
      recursive: true,
    });
  }

  const db = new Database(
    file === ":memory:" ? file : path.resolve(rootDir, file),
  );
  db.pragma("foreign_keys = ON");

  const version = db.pragma("user_version", { simple: true });

  if (version > SCHEMA_VERSION) {
    db.close();
    throw new Error(
      `Database schema version ${version} is newer than this app supports` +
        ` (${SCHEMA_VERSION}). Update the app, or restore a backup made for this version.`,
    );
  }

  if (version === 0) {
    const schema = fs.readFileSync(
      path.join(rootDir, "db", "schema.sql"),
      "utf8",
    );
    db.transaction(() => {
      db.exec(schema);
      db.pragma(`user_version = ${SCHEMA_VERSION}`);
    })();
    return db;
  }

  for (let next = version + 1; next <= SCHEMA_VERSION; next += 1) {
    const migration = MIGRATIONS[next];
    if (!migration) continue;

    db.transaction(() => {
      db.exec(migration);
      db.pragma(`user_version = ${next}`);
    })();
  }

  return db;
}
