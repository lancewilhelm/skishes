#!/usr/bin/env bun
// A stand-in for GitHub Releases that serves a folder in GitHub's download layout:
//
//   /download/<tag>/<file>      <root>/<tag>/<file>
//   /latest/download/<file>     a redirect to the stable release named in <root>/latest
//   /_requests                  every request so far, as JSON, for evidence
//
//   bun fake-release.ts --root <folder> --port <port>
//
// Responses carry an ETag and answer If-None-Match with 304, as GitHub's file hosts do.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { root: { type: "string" }, port: { type: "string" } } });
if (!values.root || !values.port) throw new Error("usage: fake-release.ts --root <folder> --port <port>");
const root = resolve(values.root);
const requests: { at: string; method: string; path: string; userAgent: string | null; status: number }[] = [];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(values.port),
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/_requests") return Response.json(requests);
    const record = {
      at: new Date().toISOString(),
      method: req.method,
      path: url.pathname,
      userAgent: req.headers.get("user-agent"),
      status: 404,
    };
    requests.push(record);
    process.stdout.write(`${JSON.stringify(record)}\n`);
    const answer = (response: Response) => {
      record.status = response.status;
      return response;
    };

    const latest = /^\/latest\/download\/([^/]+)$/.exec(url.pathname);
    if (latest) {
      const pointer = join(root, "latest");
      if (!existsSync(pointer)) return answer(new Response("Not Found", { status: 404 }));
      const tag = readFileSync(pointer, "utf8").trim();
      return answer(Response.redirect(`${url.origin}/download/${tag}/${latest[1]}`, 302));
    }
    const match = /^\/download\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    const path = match ? join(root, match[1]!, match[2]!) : null;
    if (!path || !path.startsWith(`${root}/`) || !existsSync(path)) return answer(new Response("Not Found", { status: 404 }));
    const stat = statSync(path);
    const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    if (req.headers.get("if-none-match") === etag) return answer(new Response(null, { status: 304, headers: { etag } }));
    return answer(new Response(Bun.file(path), { headers: { etag } }));
  },
});

process.stdout.write(`Fake release server on http://127.0.0.1:${server.port} serving ${root}\n`);
