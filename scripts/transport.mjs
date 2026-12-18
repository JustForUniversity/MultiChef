// Local synthetic-data test transport. Not a production/cloud integration.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
const dir = path.resolve(".tmp/transport");
await fs.mkdir(dir, { recursive: true });
let queue = Promise.resolve();
const read = async (file) => {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return { complete: true, publications: [] };
    throw e;
  }
};
const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    res.writeHead(403);
    res.end();
    return;
  }
  if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const match = req.url?.match(/^\/libraries\/([a-zA-Z0-9_-]{1,60})$/);
  if (!match) {
    res.writeHead(404);
    res.end();
    return;
  }
  const file = path.join(dir, match[1] + ".json");
  try {
    if (req.method === "GET") {
      await queue;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(await read(file)));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405);
      res.end();
      return;
    }
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > 140 * 1024 * 1024) throw Error("Too large");
      chunks.push(c);
    }
    const { packet, expected } = JSON.parse(Buffer.concat(chunks).toString());
    if (
      !packet ||
      typeof packet.id !== "string" ||
      typeof packet.contentHash !== "string"
    )
      throw Error("Invalid packet");
    const operation = queue.then(async () => {
      const state = await read(file);
      const old = state.publications.find((p) => p.id === packet.id);
      if (old) {
        if (JSON.stringify(old) !== JSON.stringify(packet))
          throw Error("ID collision");
        return;
      }
      if (state.publications.length >= 30)
        throw Error("Retention limit reached");
      state.publications.push(packet);
      if (state.head === expected) state.head = packet.id;
      const tmp = file + ".pending";
      await fs.writeFile(tmp, JSON.stringify(state));
      await fs.rename(tmp, file);
    });
    queue = operation.catch(() => {});
    await operation;
    res.setHeader("Content-Type", "application/json");
    res.end('{"published":true}');
  } catch (error) {
    res.writeHead(409, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: error.message }));
  }
});
server.listen(4322, "127.0.0.1", () =>
  console.log("Synthetic test transport: http://127.0.0.1:4322; files: " + dir),
);
