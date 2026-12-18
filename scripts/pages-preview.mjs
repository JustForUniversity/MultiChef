// Strict local static host for the nested Pages build; no SPA fallback hiding wrong asset paths.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
const root = path.resolve(".tmp/pages-dist"),
  prefix = "/MultiChef/";
const types = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (
        !url.pathname.startsWith(prefix) ||
        !["GET", "HEAD"].includes(req.method)
      )
        throw Error("Not found");
      const file = path.resolve(
        root,
        decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html",
      );
      if (!file.startsWith(root + path.sep)) throw Error("Unsafe path");
      const data = await fs.readFile(file);
      res.setHeader(
        "Content-Type",
        types[path.extname(file)] || "application/octet-stream",
      );
      res.setHeader("Cache-Control", "no-cache");
      res.end(req.method === "HEAD" ? undefined : data);
    } catch {
      res.writeHead(404);
      res.end();
    }
  })
  .listen(4176, "127.0.0.1", () =>
    console.log("Nested Pages test: http://127.0.0.1:4176/MultiChef/"),
  );
