// Test-only Drive REST emulator. Keys, state and traffic never leave the project/loopback.
import https from "node:https";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { dropboxTestRequest } from "./dropbox-test-api.mjs";
const directory = path.resolve(".tmp/drive-test-server");
await fs.mkdir(directory, { recursive: true });
const keyPath = path.join(directory, "key.pem"),
  certPath = path.join(directory, "cert.pem");
try {
  await fs.access(keyPath);
  await fs.access(certPath);
} catch {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "2",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
}
await fs.chmod(keyPath, 0o600);
const sessions = new Map();
https
  .createServer(
    { key: await fs.readFile(keyPath), cert: await fs.readFile(certPath) },
    async (req, res) => {
      const json = (data, status = 200) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization,Content-Type,Dropbox-API-Arg",
      );
      try {
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        const url = new URL(req.url, "https://localhost");
        if (url.pathname === "/health") return json({ testOnly: true });
        const match = url.pathname.match(
          /^\/sessions\/([a-zA-Z0-9_-]+)(\/.*)$/,
        );
        if (!match) return json({}, 404);
        let session = sessions.get(match[1]);
        if (!session) {
          session = { rows: new Map(), nextId: 0 };
          sessions.set(match[1], session);
        }
        const { rows } = session,
          endpoint = match[2];
        if (endpoint.startsWith("/dropbox/"))
          return await dropboxTestRequest(req, res, endpoint, session, url);
        if (req.headers.authorization !== "Bearer synthetic-token")
          return json({}, 401);
        if (endpoint.endsWith("/about"))
          return json({
            user: {
              permissionId: "same-test-account",
              emailAddress: "synthetic@example.test",
            },
          });
        if (endpoint.endsWith("/generateIds"))
          return json({
            ids: Array.from(
              { length: Number(url.searchParams.get("count") || 1) },
              () => `file-${++session.nextId}`,
            ),
          });
        let body = Buffer.alloc(0);
        if (req.method === "POST") {
          const chunks = [];
          let length = 0;
          for await (const chunk of req) {
            length += chunk.length;
            if (length > 10 * 1024 * 1024) throw Error("Too large");
            chunks.push(chunk);
          }
          body = Buffer.concat(chunks);
        }
        if (endpoint.startsWith("/upload/") && req.method === "POST") {
          const boundary = req.headers["content-type"].split("boundary=")[1];
          const first = body.indexOf("\r\n\r\n") + 4,
            split = body.indexOf(`\r\n--${boundary}`, first);
          const meta = JSON.parse(body.subarray(first, split).toString());
          const media = body.indexOf("\r\n\r\n", split + 4) + 4,
            end = body.lastIndexOf(`\r\n--${boundary}--`);
          if (rows.has(meta.id)) return json({}, 409);
          rows.set(meta.id, {
            ...meta,
            version: "1",
            bytes: Buffer.from(body.subarray(media, end)),
          });
          return json({ id: meta.id });
        }
        if (endpoint.endsWith("/files") && req.method === "POST") {
          const meta = JSON.parse(body.toString());
          if (rows.has(meta.id)) return json({}, 409);
          rows.set(meta.id, { ...meta, version: "1", bytes: Buffer.alloc(0) });
          return json({ id: meta.id });
        }
        if (endpoint.endsWith("/files")) {
          const query = url.searchParams.get("q") || "",
            parent = query.match(/'([a-zA-Z0-9_-]+)' in parents/)?.[1];
          const result = [...rows.values()].filter((r) =>
            parent
              ? r.parents?.includes(parent)
              : r.mimeType === "application/vnd.google-apps.folder",
          );
          return json({
            files: result.map(({ bytes, ...meta }) => ({
              ...meta,
              size: String(bytes.length),
            })),
            incompleteSearch: false,
          });
        }
        const row = rows.get(endpoint.split("/").at(-1));
        if (!row) return json({}, 404);
        if (url.searchParams.get("alt") === "media") {
          res.writeHead(200, { "Content-Type": row.mimeType });
          res.end(row.bytes);
          return;
        }
        const { bytes, ...meta } = row;
        return json({ ...meta, size: String(bytes.length) });
      } catch {
        if (!res.headersSent)
          json({ error: "Invalid synthetic test request" }, 400);
        else res.end();
      }
    },
  )
  .listen(4177, "127.0.0.1", () =>
    console.log("Local synthetic Drive API: https://127.0.0.1:4177"),
  );
