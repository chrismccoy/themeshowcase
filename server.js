import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, loadEnvFileIfPresent } from "./config/index.js";
import { openDatabase } from "./lib/db.js";
import { createThemeRepository } from "./repositories/theme-repository.js";
import { createCategoryRepository } from "./repositories/category-repository.js";
import { createApp } from "./lib/app.js";

loadEnvFileIfPresent(path.dirname(fileURLToPath(import.meta.url)));

const config = loadConfig();
const db = openDatabase(config.databaseFile);

const app = createApp({
  config,
  themes: createThemeRepository(db),
  categories: createCategoryRepository(db),
  db,
});

const server = app.listen(config.port, (error) => {
  if (error) {
    console.error("The server could not start:", error);
    db.close();
    process.exit(1);
  }
  console.log(`Theme previewer listening on http://localhost:${config.port}`);
});

let shuttingDown = false;

function shutDown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down.`);

  server.close((error) => {
    if (error) console.error("The server did not close cleanly:", error);
    db.close();
    process.exit(error ? 1 : 0);
  });
  server.closeIdleConnections();
}

process.on("SIGTERM", () => shutDown("SIGTERM"));
process.on("SIGINT", () => shutDown("SIGINT"));
