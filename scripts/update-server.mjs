// Test-only server: changes SW bytes without changing the application data/origin.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
const root = path.resolve("dist");
let version = 1;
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
      if (req.url === "/__test/update" && req.method === "POST") {
        version++;
        res.end("updated");
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405);
        res.end();
        return;
      }
      const relative = decodeURIComponent(
        new URL(req.url, "http://localhost").pathname,
      );
      const file = path.resolve(
        root,
        "." + (relative === "/" ? "/index.html" : relative),
      );
      if (!file.startsWith(root + path.sep)) {
        res.writeHead(403);
        res.end();
        return;
      }
      let data = await fs.readFile(file);
      if (relative === "/sw.js")
        data = Buffer.concat([
          data,
          Buffer.from("\n// test worker revision " + version),
        ]);
      res.setHeader(
        "Content-Type",
        types[path.extname(file)] || "application/octet-stream",
      );
      res.setHeader("Cache-Control", "no-store");
      res.end(req.method === "HEAD" ? undefined : data);
    } catch {
      res.writeHead(404);
      res.end();
    }
  })
  .listen(4175, "127.0.0.1", () =>
    console.log("Isolated update test: http://127.0.0.1:4175"),
  );
