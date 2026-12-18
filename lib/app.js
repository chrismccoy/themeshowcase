import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import compression from "compression";
import { createRouter } from "../routes/index.js";
import { viewLocals } from "../middleware/view-locals.js";
import { security } from "../middleware/security.js";
import { adminAllowList, guardPaths } from "../middleware/admin-allow-list.js";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const viewsDir = path.join(rootDir, "views");
const publicDir = path.join(rootDir, "public");
const sharedDir = path.join(rootDir, "shared");
const ADMIN_SCRIPTS = [
  "/js/admin-theme-form.js",
  "/js/theme-form.js",
  "/js/screenshot.js",
];

function errorHandler(error, req, res, next) {
  console.error(`Request ${req.method} ${req.originalUrl} failed:`, error);

  if (res.headersSent) return next(error);

  const given = Number(error?.status ?? error?.statusCode);
  const status =
    Number.isInteger(given) && given >= 400 && given < 500 ? given : 500;

  res.status(status).set("Cache-Control", "no-store");

  if (status < 500 || !req.accepts("html")) {
    return res.type("txt").send(http.STATUS_CODES[status] ?? "Error");
  }

  return res.render("error", (renderError, html) => {
    if (renderError) {
      console.error("The error page could not be rendered:", renderError);
      return res.type("txt").send(http.STATUS_CODES[500]);
    }
    return res.type("html").send(html);
  });
}

export function createApp({ config, themes, categories, capture, db }) {
  const app = express();

  app.set("trust proxy", config.trustProxy);
  app.set("view engine", "ejs");
  app.set("views", viewsDir);
  app.disable("x-powered-by");

  app.use(viewLocals());
  app.use(security(config));

  app.use(compression());
  app.use(
    guardPaths(
      ADMIN_SCRIPTS,
      adminAllowList(config.adminAllowedIps, { brand: config.brand }),
    ),
  );
  app.use(
    express.static(publicDir, { maxAge: config.isProduction ? "1h" : 0 }),
  );
  app.use(
    "/shared",
    express.static(sharedDir, { maxAge: config.isProduction ? "1h" : 0 }),
  );
  app.use(createRouter({ config, themes, categories, capture, db }));
  app.use(errorHandler);

  return app;
}
