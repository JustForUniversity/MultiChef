import fs from "node:fs/promises";
import path from "node:path";
// Explicit allowlist: never publish local libraries, credentials, caches, phone logs or reports.
const source = process.cwd(),
  target = path.join(source, ".tmp/release/multichef-source");
const allowed = [
  "src",
  "public",
  "scripts",
  "tests",
  "fixtures",
  "docs",
  ".github",
  "README.md",
  ".gitignore",
  ".env.example",
  "index.html",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vite.config.ts",
  "playwright.config.ts",
];
await fs.mkdir(target, { recursive: true });
const copy = async (from, to) => {
  const info = await fs.lstat(from);
  if (info.isSymbolicLink()) throw Error(`Refusing symlink: ${from}`);
  if (info.isDirectory()) {
    await fs.mkdir(to, { recursive: true });
    for (const name of await fs.readdir(from))
      await copy(path.join(from, name), path.join(to, name));
  } else if (info.isFile()) await fs.copyFile(from, to);
};
for (const entry of await fs.readdir(target))
  await fs.rm(path.join(target, entry), { recursive: true, force: true });
for (const name of allowed)
  await copy(path.join(source, name), path.join(target, name));
console.log(`Source prepared for review: ${target}`);
console.log("No repository created and nothing published.");
