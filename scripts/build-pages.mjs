import { spawnSync } from "node:child_process";
// The repository name becomes part of the stable origin/path and local storage identity.
const repository = process.env.GITHUB_REPOSITORY?.split("/")[1] || "MultiChef";
const base =
  process.env.VITE_BASE_PATH ||
  (repository.endsWith(".github.io") ? "/" : `/${repository}/`);
if (!/^\/(?:[a-zA-Z0-9_.-]+\/)*$/.test(base))
  throw Error("Invalid Pages base path");
const result = spawnSync("npm", ["run", "build"], {
  stdio: "inherit",
  env: {
    ...process.env,
    VITE_BASE_PATH: base,
    VITE_OUT_DIR: process.env.VITE_OUT_DIR || ".tmp/pages-dist",
  },
});
process.exitCode = result.status ?? 1;
