import { DropboxTransport } from "../src/dropbox";
type Row = {
  ".tag": "file" | "folder";
  name: string;
  path_lower: string;
  rev?: string;
  size?: number;
  bytes?: Uint8Array;
};
export class DropboxAPI {
  rows = new Map<string, Row>();
  cursors = new Map<string, Row[]>();
  accountId = "shared-dropbox-account";
  counter = 0;
  lostResponse = false;
  writes: string[] = [];
  request: typeof fetch = async (input, init) => {
    const url = new URL(String(input)),
      route = url.pathname.replace(/^\/2\//, ""),
      headers = new Headers(init?.headers);
    if (headers.get("Authorization") !== "Bearer synthetic-token")
      return new Response("{}", { status: 401 });
    const data = headers.has("Dropbox-API-Arg")
      ? JSON.parse(headers.get("Dropbox-API-Arg")!)
      : JSON.parse(String(init?.body || "null"));
    const reply = (v: unknown, status = 200) =>
      new Response(JSON.stringify(v), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    const error = (summary: string) => reply({ error_summary: summary }, 409);
    const row = (p: string) => {
      const r = this.rows.get(p);
      if (!r) return undefined;
      const { bytes: _, ...meta } = r;
      return meta;
    };
    if (route === "users/get_current_account")
      return reply({
        account_id: this.accountId,
        email: "synthetic@example.test",
      });
    if (route === "files/create_folder_v2") {
      if (this.rows.has(data.path)) return error("path/conflict/folder/...");
      this.rows.set(data.path, {
        ".tag": "folder",
        name: data.path.split("/").at(-1),
        path_lower: data.path,
      });
      return reply({ metadata: row(data.path) });
    }
    if (route === "files/get_metadata")
      return row(data.path)
        ? reply(row(data.path))
        : error("path/not_found/...");
    if (
      route === "files/list_folder" ||
      route === "files/list_folder/continue"
    ) {
      if (route === "files/list_folder" && !this.rows.has(data.path))
        return error("path/not_found/...");
      const all = route.endsWith("/continue")
        ? this.cursors.get(data.cursor)!
        : [...this.rows.values()].filter(
            (r) =>
              r.path_lower.slice(0, r.path_lower.lastIndexOf("/")) ===
              data.path,
          );
      if (!all) return error("reset/...");
      const cursor = `cursor-${++this.counter}`,
        entries = all.slice(0, 2).map((r) => row(r.path_lower));
      this.cursors.set(cursor, all.slice(2));
      return reply({ entries, cursor, has_more: all.length > 2 });
    }
    if (route === "files/upload") {
      if (
        data.mode !== "add" ||
        data.autorename !== false ||
        data.strict_conflict !== true
      )
        throw Error("Unsafe upload mode");
      if (this.rows.has(data.path)) return error("path/conflict/file/...");
      const bytes = new Uint8Array(init!.body as ArrayBuffer);
      this.rows.set(data.path, {
        ".tag": "file",
        name: data.path.split("/").at(-1),
        path_lower: data.path,
        rev: `rev-${++this.counter}`,
        size: bytes.length,
        bytes: new Uint8Array(bytes),
      });
      this.writes.push(data.path);
      if (data.path.includes("/batch-") && this.lostResponse) {
        this.lostResponse = false;
        throw Error("lost upload response");
      }
      return reply(row(data.path));
    }
    if (route === "files/download") {
      const r = this.rows.get(data.path);
      return r?.bytes
        ? new Response(new Uint8Array(r.bytes))
        : error("path/not_found/...");
    }
    throw Error("Unexpected Dropbox endpoint: " + route);
  };
  transport() {
    return new DropboxTransport(() => "synthetic-token", this.request);
  }
}
