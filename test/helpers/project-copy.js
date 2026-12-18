import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

const LINKED = [
  "package.json",
  "node_modules",
  "config",
  "controllers",
  "db",
  "lib",
  "middleware",
  "public",
  "repositories",
  "routes",
  "shared",
  "utils",
  "views",
];

export function projectCopy(files) {
  const root = mkdtempSync(path.join(tmpdir(), "themeshowcase-copy-"));
  for (const name of LINKED)
    symlinkSync(path.join(projectDir, name), path.join(root, name));
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    copyFileSync(path.join(projectDir, file), path.join(root, file));
  }
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
