// Local synthetic endpoint only; imported by the loopback HTTPS test server.
import { createHash, randomUUID } from "node:crypto";
export async function dropboxTestRequest(req, res, endpoint, session, url) {
  const json = (data, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  session.dropbox ||= {
    rows: new Map(),
    cursors: new Map(),
    codes: new Map(),
    grants: new Map(),
    counter: 0,
  };
  const s = session.dropbox;
  if (endpoint === "/dropbox/oauth2/authorize") {
    const code = randomUUID();
    s.codes.set(code, {
      client: url.searchParams.get("client_id"),
      challenge: url.searchParams.get("code_challenge"),
      redirect: url.searchParams.get("redirect_uri"),
      offline: url.searchParams.get("token_access_type") === "offline",
    });
    const back = new URL(url.searchParams.get("redirect_uri"));
    back.searchParams.set("code", code);
    back.searchParams.set("state", url.searchParams.get("state"));
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<script>location.replace(${JSON.stringify(back.href)})</script>`);
    return;
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 10 * 1024 * 1024) throw Error("Too large");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (endpoint === "/dropbox/oauth2/token") {
    const params = new URLSearchParams(bytes.toString());
    if (params.has("client_secret"))
      return json({ error: "unexpected secret" }, 400);
    if (params.get("grant_type") === "refresh_token") {
      if (
        !s.grants.has(params.get("refresh_token")) ||
        s.grants.get(params.get("refresh_token")) !== params.get("client_id")
      )
        return json({ error: "invalid_grant" }, 400);
      return json({ access_token: "synthetic-token", expires_in: 3600 });
    }
    const code = s.codes.get(params.get("code"));
    if (
      !code ||
      params.get("client_id") !== code.client ||
      params.get("redirect_uri") !== code.redirect ||
      createHash("sha256")
        .update(params.get("code_verifier") || "")
        .digest("base64url") !== code.challenge
    )
      return json({ error: "invalid_grant" }, 400);
    s.codes.delete(params.get("code"));
    const refresh = "synthetic-refresh-" + randomUUID();
    if (code.offline) s.grants.set(refresh, code.client);
    return json({
      ...(code.offline ? { refresh_token: refresh } : {}),
      access_token: "synthetic-token",
      expires_in: 3600,
      scope:
        "account_info.read files.metadata.read files.content.read files.content.write",
    });
  }
  if (req.headers.authorization !== "Bearer synthetic-token")
    return json({}, 401);
  const route = endpoint.replace("/dropbox/2/", ""),
    data = req.headers["dropbox-api-arg"]
      ? JSON.parse(req.headers["dropbox-api-arg"])
      : JSON.parse(bytes.toString() || "null");
  const error = (summary) => json({ error_summary: summary }, 409);
  const row = (path) => {
    const r = s.rows.get(path);
    if (!r) return undefined;
    const { bytes: _, ...meta } = r;
    return meta;
  };
  if (route === "users/get_current_account")
    return json({
      account_id: "test-shared-account",
      email: "synthetic@example.test",
    });
  if (route === "files/create_folder_v2") {
    if (s.rows.has(data.path)) return error("path/conflict/folder/...");
    s.rows.set(data.path, {
      ".tag": "folder",
      name: data.path.split("/").at(-1),
      path_lower: data.path,
    });
    return json({ metadata: row(data.path) });
  }
  if (route === "files/get_metadata")
    return row(data.path) ? json(row(data.path)) : error("path/not_found/...");
  if (route === "files/list_folder" || route === "files/list_folder/continue") {
    if (route === "files/list_folder" && !s.rows.has(data.path))
      return error("path/not_found/...");
    const all = route.endsWith("/continue")
      ? s.cursors.get(data.cursor)
      : [...s.rows.values()].filter(
          (r) =>
            r.path_lower.slice(0, r.path_lower.lastIndexOf("/")) === data.path,
        );
    if (!all) return error("reset/...");
    const cursor = `cursor-${++s.counter}`;
    s.cursors.set(cursor, all.slice(2));
    return json({
      entries: all.slice(0, 2).map((r) => row(r.path_lower)),
      cursor,
      has_more: all.length > 2,
    });
  }
  if (route === "files/upload") {
    if (
      data.mode !== "add" ||
      data.autorename !== false ||
      data.strict_conflict !== true
    )
      return json({ error: "unsafe upload" }, 400);
    if (s.rows.has(data.path)) return error("path/conflict/file/...");
    s.rows.set(data.path, {
      ".tag": "file",
      name: data.path.split("/").at(-1),
      path_lower: data.path,
      rev: `rev-${++s.counter}`,
      size: bytes.length,
      bytes: Buffer.from(bytes),
    });
    return json(row(data.path));
  }
  if (route === "files/download") {
    const r = s.rows.get(data.path);
    if (!r?.bytes) return error("path/not_found/...");
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    res.end(r.bytes);
    return;
  }
  return json({ error: "unknown synthetic route" }, 404);
}
