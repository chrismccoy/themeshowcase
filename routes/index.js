import express from "express";
import { createPreviewerHandler } from "../controllers/previewer.js";
import { createMediaHandler } from "../controllers/media.js";
import { createHealthHandler } from "../controllers/health.js";
import { createAdminRouter } from "./admin.js";
import { notFound } from "../middleware/not-found.js";
import { noStore } from "../middleware/no-store.js";

export function createRouter({ config, themes, categories, capture, db }) {
  const router = express.Router();

  router.get("/", createPreviewerHandler({ config, themes }));
  router.get("/media/theme/:id", createMediaHandler({ config, themes }));
  router.get("/health", createHealthHandler({ themes, categories }));

  const admin = createAdminRouter({ config, themes, categories, capture, db });
  router.use("/admin", admin.router);

  router.get(
    "/media/tmp/:name",
    noStore,
    admin.allowList,
    admin.requireSignedIn,
    admin.tempMedia,
  );

  router.use(notFound("not-found"));

  return router;
}
