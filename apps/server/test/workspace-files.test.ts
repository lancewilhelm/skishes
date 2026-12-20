import { describe, expect, test } from "bun:test";
import { fstatSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WORKSPACE_LIST_LIMIT, WORKSPACE_SEARCH_DEPTH, type WorkspaceEntry } from "@skishes/protocol";
import { FakeHarness } from "../src/harness/fake.ts";
import { listWorkspaceFolder, searchWorkspace } from "../src/workspace-files.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { seedDefaultAgent, testHosts } from "./fixtures/test-app.ts";

const hosts = testHosts();

function start() {
  const host = hosts.start({ harnessOverride: "fake", harnesses: [new FakeHarness()] });
  const workspace = join(host.paths.people, "default", "agents", "default", "workspace");
  mkdirSync(workspace, { recursive: true });
  return { ...host, workspace };
}

function write(root: string, rel: string, text = rel) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), text);
}

const paths = (entries: WorkspaceEntry[]) => entries.map((entry) => entry.path);

describe("workspace file browser", () => {
  test("lists one folder at a time, folders first, and hides dotfiles unless asked", async () => {
    const { client, workspace, url } = start();
    write(workspace, "notes.md", "# Notes\n");
    write(workspace, "b-file.txt");
    write(workspace, ".secret-env");
    write(workspace, "reports/2026/december.md");
    write(workspace, "reports/summary.txt", "12345");
    write(workspace, ".cache/blob");
    write(workspace, "Apps/page/index.html");

    const root = await client.listWorkspace("default");
    expect(root.path).toBe("");
    expect(root.entries.map((entry) => [entry.kind, entry.name])).toEqual([
      ["folder", "Apps"],
      ["folder", "reports"],
      ["file", "b-file.txt"],
      ["file", "notes.md"],
    ]);
    expect(root.total).toBe(4);
    expect(root.truncated).toBeUndefined();
    expect(paths((await client.listWorkspace("default", "", { hidden: true })).entries)).toEqual([
      ".cache", "Apps", "reports", ".secret-env", "b-file.txt", "notes.md",
    ]);

    const reports = await client.listWorkspace("default", "reports");
    expect(reports.entries).toEqual([
      { kind: "folder", path: "reports/2026", name: "2026", modifiedAt: expect.any(Number) },
      {
        kind: "file",
        path: "reports/summary.txt",
        name: "summary.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        modifiedAt: expect.any(Number),
        url: "/api/agents/default/workspace?path=reports%2Fsummary.txt",
      },
    ]);
    // A trailing slash or "." segments name the same folder.
    expect((await client.listWorkspace("default", "./reports/2026/")).path).toBe("reports/2026");
    // A dot folder can be opened by its path, even while dotfiles are hidden.
    expect(paths((await client.listWorkspace("default", ".cache")).entries)).toEqual([".cache/blob"]);

    await expect(client.listWorkspace("default", "notes.md")).rejects.toMatchObject({ status: 400 });
    await expect(client.listWorkspace("default", "nowhere")).rejects.toMatchObject({ status: 404 });

    // File responses stay out of every cache.
    const file = await fetch(`${url}/api/agents/default/workspace?path=reports%2Fsummary.txt`);
    expect(await file.text()).toBe("12345");
    expect(file.headers.get("cache-control")).toBe("private, no-store");
    const download = await fetch(`${url}/api/agents/default/workspace?path=notes.md&download=1`);
    expect(download.headers.get("content-disposition")).toStartWith("attachment;");
    expect(download.headers.get("cache-control")).toBe("private, no-store");
    expect(await client.readWorkspaceText("default", "notes.md")).toBe("# Notes\n");
  });

  test("an empty or missing workspace lists nothing", async () => {
    const { client, app } = start();
    const created = app.agents.create(
      { name: "Fresh", harness: "fake", model: null, effort: null, fast: false, instructions: "" },
      "default",
    );
    expect(await client.listWorkspace(created.id)).toEqual({ path: "", entries: [], total: 0 });
    expect(await client.searchWorkspace(created.id, "x")).toEqual({ query: "x", entries: [] });
    await expect(client.listWorkspace(created.id, "sub")).rejects.toMatchObject({ status: 404 });
  });

  test("rejects '..' and absolute paths on every workspace route", async () => {
    const { client, workspace, url } = start();
    write(workspace, "notes.md");
    write(workspace, "sub/inner.txt");

    const bad = [
      "../agent.json",
      "..",
      "sub/../../agent.json",
      // Even a ".." that would stay inside the workspace is refused.
      "sub/../notes.md",
      "/etc/passwd",
      "//etc/passwd",
      "notes.md\0",
    ];
    for (const path of bad) {
      const query = `path=${encodeURIComponent(path)}`;
      expect((await fetch(`${url}/api/agents/default/workspace?${query}`)).status).toBe(400);
      expect((await fetch(`${url}/api/agents/default/workspace/entries?${query}`)).status).toBe(400);
      await expect(client.deleteWorkspaceFile("default", path)).rejects.toMatchObject({ status: 400 });
    }
    // Percent-encoded dots are decoded before the check.
    expect((await fetch(`${url}/api/agents/default/workspace/entries?path=%2e%2e`)).status).toBe(400);
    expect((await fetch(`${url}/api/agents/default/workspace?path=sub%2F%2e%2e%2F%2e%2e%2Fagent.json`)).status).toBe(400);
  });

  test("does not list or follow a symbolic link whose target is outside the workspace", async () => {
    const { client, workspace, url, home } = start();
    const outside = join(home, "outside");
    write(outside, "secret.txt", "secret");
    write(outside, "nested/deeper.txt", "deeper");
    write(workspace, "real/kept.txt", "kept");
    symlinkSync(join(outside, "secret.txt"), join(workspace, "secret-link.txt"));
    symlinkSync(outside, join(workspace, "outside-dir"));
    symlinkSync(join(workspace, "real"), join(workspace, "inside-dir"));
    symlinkSync(join(workspace, "real", "kept.txt"), join(workspace, "kept-link.txt"));
    symlinkSync(join(workspace, "missing"), join(workspace, "broken-link"));
    // The agent's own settings sit next to the workspace, not inside it.
    symlinkSync(join(workspace, "..", "agent.json"), join(workspace, "agent-link.json"));

    const root = await client.listWorkspace("default");
    expect(root.entries.map((entry) => [entry.kind, entry.path])).toEqual([
      ["folder", "inside-dir"],
      ["folder", "real"],
      ["file", "kept-link.txt"],
    ]);
    expect(paths((await client.listWorkspace("default", "inside-dir")).entries)).toEqual(["inside-dir/kept.txt"]);
    expect(await client.readWorkspaceText("default", "kept-link.txt")).toBe("kept");
    expect(await client.readWorkspaceText("default", "inside-dir/kept.txt")).toBe("kept");

    for (const path of ["secret-link.txt", "outside-dir/secret.txt", "outside-dir/nested/deeper.txt", "agent-link.json"]) {
      const res = await fetch(`${url}/api/agents/default/workspace?path=${encodeURIComponent(path)}`);
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain("secret");
    }
    await expect(client.listWorkspace("default", "outside-dir")).rejects.toMatchObject({ status: 400 });
    await expect(client.listWorkspace("default", "outside-dir/nested")).rejects.toMatchObject({ status: 400 });
    expect((await fetch(`${url}/api/agents/default/workspace?path=broken-link`)).status).toBe(404);

    // Search does not list links that leave the workspace, and does not enter folder links.
    expect(paths((await client.searchWorkspace("default", "secret")).entries)).toEqual([]);
    expect(paths((await client.searchWorkspace("default", "deeper")).entries)).toEqual([]);
    expect(paths((await client.searchWorkspace("default", "kept")).entries).sort()).toEqual(["kept-link.txt", "real/kept.txt"]);

    // Deleting never removes a link or a file through one.
    await expect(client.deleteWorkspaceFile("default", "secret-link.txt")).rejects.toMatchObject({ status: 400 });
    await expect(client.deleteWorkspaceFile("default", "outside-dir/secret.txt")).rejects.toMatchObject({ status: 400 });
    expect(await Bun.file(join(outside, "secret.txt")).text()).toBe("secret");
  });

  test("a file answers one byte range, and a large one streams", async () => {
    const { workspace, url } = start();
    write(workspace, "letters.txt", "abcdefghij");
    const read = async (range?: string, path = "letters.txt") => {
      const res = await fetch(`${url}/api/agents/default/workspace?path=${path}`, range ? { headers: { range } } : {});
      return { status: res.status, range: res.headers.get("content-range"), length: res.headers.get("content-length"), bytes: await res.bytes() };
    };
    const text = async (range?: string) => {
      const { status, range: answered, length, bytes } = await read(range);
      return [status, answered, length, new TextDecoder().decode(bytes)];
    };
    expect(await text()).toEqual([200, null, "10", "abcdefghij"]);
    expect(await text("bytes=2-4")).toEqual([206, "bytes 2-4/10", "3", "cde"]);
    expect(await text("bytes=7-")).toEqual([206, "bytes 7-9/10", "3", "hij"]);
    expect(await text("bytes=-2")).toEqual([206, "bytes 8-9/10", "2", "ij"]);
    expect(await text("bytes=5-99")).toEqual([206, "bytes 5-9/10", "5", "fghij"]);
    expect(await text("bytes=10-")).toEqual([416, "bytes */10", "0", ""]);
    // Skishes answers with the whole file when it does not support the range.
    for (const range of ["bytes=4-2", "bytes=0-1,4-5", "items=0-1", "bytes=-"]) expect(await text(range)).toEqual([200, null, "10", "abcdefghij"]);

    const large = Buffer.alloc(17 * 1024 * 1024, "0123456789");
    writeFileSync(join(workspace, "large.bin"), large);
    expect(Buffer.compare((await read(undefined, "large.bin")).bytes, large)).toBe(0);
    const most = await read("bytes=3-", "large.bin");
    expect([most.status, most.range]).toEqual([206, `bytes 3-${large.length - 1}/${large.length}`]);
    expect(Buffer.compare(most.bytes, large.subarray(3))).toBe(0);
    write(workspace, "empty.txt", "");
    expect(await read(undefined, "empty.txt")).toMatchObject({ status: 200, length: "0" });
  });

  test("a response closes the file that it read", async () => {
    const { workspace, url } = start();
    const size = 17 * 1024 * 1024 + 13;
    writeFileSync(join(workspace, "large.bin"), Buffer.alloc(size));
    write(workspace, "page.html", "<p>Hello</p>");
    const open = () =>
      readdirSync("/dev/fd").filter((fd) => {
        try {
          const stat = fstatSync(Number(fd));
          return stat.isFile() && (stat.size === size || stat.size === 12);
        } catch {
          return false;
        }
      }).length;
    const before = open();
    const file = `${url}/api/agents/default/workspace?path=large.bin`;
    for (let i = 0; i < 5; i++) {
      await (await fetch(file)).bytes();
      await (await fetch(file, { headers: { range: "bytes=0-4" } })).bytes();
      await (await fetch(file, { method: "HEAD" })).bytes();
      await (await fetch(`${url}/api/agents/default/workspace?path=page.html`)).bytes();
      const stopped = new AbortController();
      await fetch(file, { signal: stopped.signal });
      stopped.abort();
    }
    for (let i = 0; i < 100 && open() > before; i++) await Bun.sleep(20);
    expect(open()).toBe(before);
  });

  test("only the agent's own person can browse, search, or read its workspace", async () => {
    const { app, url, workspace } = start();
    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    const travel = await owner.createAgent({ name: "Travel", harness: "fake", model: null, effort: null, fast: false, instructions: "" });
    const travelWorkspace = join(workspace, "..", "..", travel.id, "workspace");
    write(travelWorkspace, "itinerary.md", "# Owner's trip");
    write(workspace, "owner-notes.md", "owner only");

    const created = await owner.createPerson({ name: "Member", username: "member", password: "member-password" });
    seedDefaultAgent(app, created.person.id);
    const member = browserClient(url).client;
    await member.login({ username: "member", password: "member-password" });

    await expect(member.listWorkspace(travel.id)).rejects.toMatchObject({ status: 404 });
    await expect(member.searchWorkspace(travel.id, "itinerary")).rejects.toMatchObject({ status: 404 });
    await expect(member.readWorkspaceText(travel.id, "itinerary.md")).rejects.toMatchObject({ status: 404 });
    await expect(member.deleteWorkspaceFile(travel.id, "itinerary.md")).rejects.toMatchObject({ status: 404 });
    // Both people have an agent called "default", and each sees only their own workspace.
    expect((await member.listWorkspace("default")).entries).toEqual([]);
    expect((await member.searchWorkspace("default", "owner")).entries).toEqual([]);
    await expect(member.readWorkspaceText("default", "owner-notes.md")).rejects.toMatchObject({ status: 404 });
    // A request without a session is refused.
    expect((await fetch(`${url}/api/agents/default/workspace/entries`)).status).toBe(401);

    expect(paths((await owner.listWorkspace(travel.id)).entries)).toEqual(["itinerary.md"]);
  });

  test("a listing returns at most the limit, folders first, and says how many there are", async () => {
    const { client, workspace } = start();
    for (let i = 0; i < WORKSPACE_LIST_LIMIT + 4; i++) write(workspace, `many/file-${i}.txt`, "x");
    mkdirSync(join(workspace, "many", "zz-folder"));

    const listing = await client.listWorkspace("default", "many");
    expect(listing.entries).toHaveLength(WORKSPACE_LIST_LIMIT);
    expect(listing.total).toBe(WORKSPACE_LIST_LIMIT + 5);
    expect(listing.truncated).toBe(true);
    expect(listing.entries[0]).toMatchObject({ kind: "folder", name: "zz-folder" });
    // Names sort by number, so file-2 comes before file-10.
    expect(listing.entries.slice(1, 4).map((entry) => entry.name)).toEqual(["file-0.txt", "file-1.txt", "file-2.txt"]);
  });

  test("a search finds names anywhere in the workspace, within its depth", async () => {
    const { client, workspace } = start();
    write(workspace, "report-top.md");
    write(workspace, "Reports/q4-REPORT.pdf");
    write(workspace, ".hidden/report-hidden.md");
    write(workspace, "node_modules/pkg/report.js");
    const deep = Array.from({ length: WORKSPACE_SEARCH_DEPTH }, (_, i) => `d${i}`).join("/");
    write(workspace, `${deep}/report-deepest-read.md`);
    write(workspace, `${deep}/too-deep/report-unread.md`);

    const result = await client.searchWorkspace("default", "  REPORT ");
    expect(result.query).toBe("REPORT");
    expect(paths(result.entries).sort()).toEqual([
      "Reports",
      "Reports/q4-REPORT.pdf",
      `${deep}/report-deepest-read.md`,
      "report-top.md",
    ]);
    expect(result.truncated).toBe(true);
    expect(paths((await client.searchWorkspace("default", "report-hidden", { hidden: true })).entries)).toEqual([
      ".hidden/report-hidden.md",
    ]);
    await expect(client.searchWorkspace("default", "   ")).rejects.toMatchObject({ status: 400 });
    await expect(client.searchWorkspace("default", "x".repeat(201))).rejects.toMatchObject({ status: 400 });
  });
});

describe("workspace search limits", () => {
  test("stops after its match limit and its scan limit", () => {
    const home = hosts.tempHome();
    for (let i = 0; i < 30; i++) write(home, `f${String(i).padStart(2, "0")}-match.txt`);
    write(home, "zz/late-match.txt");

    const capped = searchWorkspace("a", home, "match", { limit: 5 });
    expect(capped.entries).toHaveLength(5);
    expect(capped.truncated).toBe(true);

    const scanned = searchWorkspace("a", home, "match", { scanLimit: 10 });
    expect(scanned.entries).toHaveLength(10);
    expect(scanned.truncated).toBe(true);

    const all = searchWorkspace("a", home, "match");
    expect(all.entries).toHaveLength(31);
    expect(all.truncated).toBeUndefined();

    const shallow = searchWorkspace("a", home, "late", { depth: 0 });
    expect(shallow.entries).toEqual([]);
    expect(shallow.truncated).toBe(true);
  });

  test("a folder link back to its parent does not make the search loop", () => {
    const home = hosts.tempHome();
    write(home, "a/b/target.txt");
    symlinkSync(home, join(home, "a", "b", "loop"));
    const result = searchWorkspace("a", home, "target");
    expect(paths(result.entries)).toEqual(["a/b/target.txt"]);
    expect(paths(listWorkspaceFolder("a", home, "a/b/loop/a/b").entries)).toEqual(["a/b/loop/a/b/loop", "a/b/loop/a/b/target.txt"]);
  });
});
