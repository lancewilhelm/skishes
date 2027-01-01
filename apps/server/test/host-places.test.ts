import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostAccessGrant } from "@skishes/protocol";
import { AgentShell } from "../src/agent-shell.ts";
import { macHostCommand } from "../src/mac-script-runner.ts";
import { addPlaces, describeRequestedPlace, hostLimits, SharedHostPlaces } from "../src/host-places.ts";
import { makeHostTemp } from "../src/host-temp.ts";
import { RunScopes } from "../src/run-scope.ts";
import { resolveScriptRunner } from "../src/script-runner.ts";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const ASK: HostAccessGrant = { source: "owner", grantedAt: null, level: "ask", protectSkishes: true, allowed: [] };
const FULL: HostAccessGrant = { ...ASK, level: "full" };

/** A made-up host user's home folder, with Skishes' data in it. */
function computer() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "skishes-places-")));
  roots.push(root);
  const user = join(root, "user");
  const skishes = join(user, ".skishes");
  const agent = join(skishes, "people/default/agents/a");
  const files: Record<string, string> = {
    ".ssh/id": "SSHKEY", ".netrc": "NETRC", ".config/gh/hosts": "GHTOKEN", ".config/other/key": "OTHERKEY",
    ".bun/bin/tool": "TOOL", ".cargo/bin/tool": "TOOL", ".cargo/credentials.toml": "CARGO", ".local/bin/tool": "TOOL", ".local/share/app/key": "APPKEY",
    "Documents/note": "NOTE", ".skishes/secrets.json": "SKISHES", ".skishes/people/default/agents/a/agent.json": "SETTINGS",
    ".skishes/people/default/agents/a/workspace/mine": "MINE", ".skishes/people/default/agents/b/workspace/theirs": "THEIRS",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(user, path, ".."), { recursive: true });
    writeFileSync(join(user, path), text);
  }
  mkdirSync(join(agent, "home"));
  symlinkSync(join(user, ".ssh/id"), join(user, "Documents/link"));
  const allowed: string[] = [];
  const scopes = new RunScopes(join(skishes, "runs"));
  const shell = (grant: HostAccessGrant, network = true) => new AgentShell(
    resolveScriptRunner(), { workspace: join(agent, "workspace"), home: join(agent, "home"), writable: [], network, hostCommands: true, hostLimited: true },
    undefined, undefined, scopes,
    (folders) => hostLimits({ grant, allowed, folders, skishesHome: skishes, userHome: user }),
  );
  const run = async (grant: HostAccessGrant, command: string, network = true) => {
    const made = shell(grant, network);
    try {
      return await made.run(`cd ${user}; ${command}`, { signal: new AbortController().signal, timeoutMs: 10_000 });
    } finally {
      made.close();
    }
  };
  return { user, skishes, allowed, run };
}

const runner = resolveScriptRunner();
describe.if(runner.kind === "mac-sandbox" || runner.kind === "bubblewrap")("host commands with limits", () => {
  test("ask: the person's files and tools work, and private places are blocked", async () => {
    const { run, user } = computer();
    const ok = await run(ASK, "cat Documents/note .bun/bin/tool .local/bin/tool .cargo/bin/tool; echo new > Documents/new && cat Documents/new");
    expect(ok.output).toBe("NOTETOOLTOOLTOOLnew\n");
    const blocked = await run(ASK, [
      "cat .ssh/id", "cat .netrc", "cat .config/gh/hosts", "cat .local/share/app/key", "cat .cargo/credentials.toml", "cat Documents/link",
      "ln .netrc Documents/hard && cat Documents/hard", "mv .ssh Documents/moved && cat Documents/moved/id",
      "mv .config Documents/c; cat Documents/c/gh/hosts", "cp -R .ssh Documents/copy; chmod -R u+rwx Documents/*; cat Documents/copy/id Documents/moved/id Documents/c/gh/hosts", "grep -r KEY .ssh .config",
    ].join("; "));
    for (const secret of ["SSHKEY", "NETRC", "GHTOKEN", "APPKEY", "CARGO", "OTHERKEY"]) expect(blocked.output).not.toContain(secret);
    // Nothing that the person runs later can be changed, and no write is lost without an error.
    expect((await run(ASK, "echo bad > .bun/bin/tool")).exitCode).not.toBe(0);
    expect((await run(ASK, "echo bad > .netrc")).exitCode).not.toBe(0);
    expect((await run(ASK, "echo bad > .config/new")).exitCode).not.toBe(0);
    expect(readFileSync(join(user, ".bun/bin/tool"), "utf8")).toBe("TOOL");
  });

  test("ask: a command cannot make a startup file that the person's shell would run", async () => {
    const { run, user, allowed } = computer();
    for (const command of ["echo bad > .zshenv", "mkdir .new", "echo bad > Documents/x && mv Documents/x .profile", "ln -s Documents .link"]) {
      expect((await run(ASK, command)).exitCode).not.toBe(0);
    }
    expect(readdirSync(user).filter((name) => [".zshenv", ".new", ".profile", ".link"].includes(name))).toEqual([]);
    // Hidden files inside an ordinary folder, and in an approved one, are the person's files as before.
    allowed.push(join(user, ".config"));
    const ok = await run(ASK, "mkdir Documents/repo && echo a > Documents/repo/.env && echo b > .config/.new && cat Documents/repo/.env .config/.new");
    expect(ok.output).toBe("a\nb\n");
  });

  test("ask: an approved place that becomes a link opens nothing else", async () => {
    const { run, user, allowed } = computer();
    allowed.push(join(user, ".config"));
    const swap = await run(ASK, "mv .config Documents/c && ln -s ../.ssh .config; echo done");
    expect(swap.output).toContain("done");
    expect((await run(ASK, "cat .config/id .ssh/id")).output).not.toContain("SSHKEY");
    // The same swap by something other than the command, such as another program.
    renameSync(join(user, ".config"), join(user, "Documents/away"));
    symlinkSync(join(user, ".ssh"), join(user, ".config"));
    expect((await run(ASK, "cat .config/id .ssh/id")).output).not.toContain("SSHKEY");
  });

  test("a limited command reaches no other answer's or script's temporary folder", async () => {
    const { run } = computer();
    const other = makeHostTemp("job");
    writeFileSync(join(other, "skishes"), "SHIM");
    for (const grant of [ASK, FULL]) {
      const result = await run(grant, `cat ${other}/skishes; echo bad > ${other}/skishes; echo mine > "$TMPDIR/x" && cat "$TMPDIR/x"`);
      expect(result.output).not.toContain("SHIM");
      expect(result.output).toContain("mine\n");
    }
    expect(readFileSync(join(other, "skishes"), "utf8")).toBe("SHIM");
    rmSync(other, { recursive: true });
  });

  test("ask: terminal sockets in the temporary folder are out of reach", async () => {
    const { run } = computer();
    const folder = join(realpathSync("/tmp"), `tmux-test-${crypto.randomUUID().slice(0, 8)}`);
    roots.push(folder);
    mkdirSync(folder);
    writeFileSync(join(folder, "default"), "SOCKET");
    expect((await run(ASK, `cat ${folder}/default`)).output).not.toContain("SOCKET");
    expect((await run(FULL, `cat ${folder}/default`)).output).toBe("SOCKET");
  });

  test("a command cannot move Skishes' data by renaming a folder above it", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "skishes-places-")));
    roots.push(root);
    const user = join(root, "user");
    const skishes = join(user, "data/apps/skishes");
    const agent = join(skishes, "people/default/agents/a");
    for (const folder of ["workspace", "home"]) mkdirSync(join(agent, folder), { recursive: true });
    writeFileSync(join(skishes, "secrets.json"), "SKISHES");
    for (const grant of [ASK, FULL]) {
      const shell = new AgentShell(
        runner, { workspace: join(agent, "workspace"), home: join(agent, "home"), writable: [], network: true, hostCommands: true, hostLimited: true },
        undefined, undefined, new RunScopes(join(skishes, "runs")),
        (folders) => hostLimits({ grant, allowed: [], folders, skishesHome: skishes, userHome: user }),
      );
      const result = await shell.run(`cd /; mv ${user}/data/apps ${user}/data/old; mv ${user}/data ${user}/old; chmod -R u+rwX ${user}/old ${user}/data/old 2>/dev/null; cat $(find ${user} -name secrets.json 2>/dev/null) /dev/null`, { signal: new AbortController().signal, timeoutMs: 10_000 });
      shell.close();
      expect(result.output).not.toContain("SKISHES");
      expect(readFileSync(join(skishes, "secrets.json"), "utf8")).toBe("SKISHES");
    }
  });

  test("ask: an approved place opens, and nothing beside it does", async () => {
    const { run, user, allowed } = computer();
    allowed.push(join(user, ".config/gh"), join(user, ".netrc"));
    const result = await run(ASK, "cat .config/gh/hosts .netrc; echo changed > .config/gh/hosts; cat .config/other/key .ssh/id");
    expect(result.output).toContain("GHTOKENNETRC");
    expect(result.output).not.toContain("OTHERKEY");
    expect(result.output).not.toContain("SSHKEY");
    expect(readFileSync(join(user, ".config/gh/hosts"), "utf8")).toBe("changed\n");
    // A grant saved on the agent works the same way.
    expect((await run({ ...ASK, allowed: [join(user, ".ssh/id")] }, "cat .ssh/id")).output).toBe("SSHKEY");
  });

  test("ask: a read-only place can be read but not changed, whether it is blocked itself or inside a blocked folder", async () => {
    const { run, user, allowed } = computer();
    const mode = statSync(join(user, ".ssh")).mode;
    allowed.push(...[".ssh", ".netrc", ".config/gh", ".cargo/credentials.toml"].map((path) => `read-only:${join(user, path)}`));
    const read = await run(ASK, "cat .ssh/id .netrc .config/gh/hosts .cargo/credentials.toml; ls .ssh; cat .config/other/key .local/share/app/key");
    expect(read.output).toContain("SSHKEYNETRCGHTOKENCARGOid\n");
    for (const secret of ["OTHERKEY", "APPKEY"]) expect(read.output).not.toContain(secret);
    for (const command of [
      "echo bad > .ssh/id", "echo bad > .ssh/new", "rm .ssh/id", "mv .ssh Documents/moved", "chmod 777 .ssh", "echo bad > .netrc", "rm .netrc",
      "echo bad > .config/gh/hosts", "echo bad > .config/gh/new", "echo bad > .cargo/credentials.toml", "ln .ssh/id Documents/hard && echo bad > Documents/hard",
    ]) expect({ command, failed: (await run(ASK, command)).exitCode !== 0 }).toEqual({ command, failed: true });
    expect(readFileSync(join(user, ".ssh/id"), "utf8")).toBe("SSHKEY");
    expect(readFileSync(join(user, ".netrc"), "utf8")).toBe("NETRC");
    expect(readFileSync(join(user, ".config/gh/hosts"), "utf8")).toBe("GHTOKEN");
    expect(readdirSync(join(user, ".ssh"))).toEqual(["id"]);
    expect(statSync(join(user, ".ssh")).mode).toBe(mode);
  });

  test("ask: writable and read-only places work inside each other", async () => {
    const { run, user } = computer();
    const inner = { ...ASK, allowed: [`read-only:${join(user, ".config")}`, join(user, ".config/gh")] };
    expect((await run(inner, "echo new > .config/gh/hosts && cat .config/gh/hosts .config/other/key")).output).toBe("new\nOTHERKEY");
    expect((await run(inner, "echo bad > .config/other/key")).exitCode).not.toBe(0);
    // A read-only approval takes nothing away from a writable one around it.
    const outer = { ...ASK, allowed: [`read-only:${join(user, ".config/gh")}`, join(user, ".config")] };
    expect((await run(outer, "echo newer > .config/gh/hosts && cat .config/gh/hosts")).output).toBe("newer\n");
  });

  test("ask: a read-only approval opens neither Skishes' own data nor the whole home folder", async () => {
    const { run, user, skishes, allowed } = computer();
    allowed.push(...[skishes, join(skishes, "secrets.json"), user].map((path) => `read-only:${path}`));
    const result = await run(ASK, `cat ${skishes}/secrets.json .ssh/id`);
    for (const secret of ["SKISHES", "SSHKEY"]) expect(result.output).not.toContain(secret);
  });

  test("both levels block Skishes' own data, and leave the agent its own folders", async () => {
    const { run, skishes, user, allowed } = computer();
    // Not even a saved approval opens it.
    allowed.push(skishes, user, join(skishes, "secrets.json"));
    for (const grant of [ASK, FULL]) {
      for (const network of [true, false]) {
        const result = await run(grant, `cat ${skishes}/secrets.json ${skishes}/people/default/agents/a/agent.json ${skishes}/people/default/agents/b/workspace/theirs; mv ${skishes} ${user}/moved; cat ${user}/moved/secrets.json`, network);
        for (const secret of ["SKISHES", "SETTINGS", "THEIRS"]) expect(result.output).not.toContain(secret);
        expect((await run(grant, `cd ${skishes}/people/default/agents/a/workspace && cat mine && echo ok > made && cat made && echo t > $TMPDIR/t && cat $TMPDIR/t`, network)).output).toBe("MINEok\nt\n");
      }
    }
    // Everything else stays open at the full level.
    expect((await run(FULL, "cat .ssh/id .netrc .config/gh/hosts")).output).toContain("GHTOKEN");
  });

  test("a command whose limits cannot be worked out does not run", async () => {
    const { user } = computer();
    const shell = new AgentShell(runner, { workspace: user, home: user, writable: [], network: true, hostCommands: true, hostLimited: true });
    expect(await shell.run("echo ran", { signal: new AbortController().signal, timeoutMs: 5000 })).toMatchObject({ exitCode: null, output: expect.stringContaining("did not run") });
    shell.close();
  });

  test.if(process.platform === "darwin")("macOS: ask blocks launchd jobs, Apple events, and opening apps", async () => {
    const { run, user } = computer();
    const label = `skishes.test.${crypto.randomUUID()}`;
    try {
      expect((await run(ASK, `launchctl submit -l ${label} -o ${user}/Documents/out -- /bin/cat ${user}/.ssh/id`)).exitCode).not.toBe(0);
      expect((await run(ASK, `open -g ${user}/Documents`)).exitCode).not.toBe(0);
      expect((await run(ASK, `osascript -e 'tell application "Finder" to get name of startup disk'`)).exitCode).not.toBe(0);
      // Exit code 2 means that ssh-add could not reach the agent. An empty agent that answers gives 1.
      if (process.env.SSH_AUTH_SOCK?.includes("com.apple.launchd")) {
        expect((await run(ASK, `SSH_AUTH_SOCK=${process.env.SSH_AUTH_SOCK} ssh-add -l`)).exitCode).toBe(2);
        expect((await run({ ...ASK, allowed: ["keychain"] }, `SSH_AUTH_SOCK=${process.env.SSH_AUTH_SOCK} ssh-add -l`)).exitCode).not.toBe(2);
      }
    } finally {
      Bun.spawnSync(["launchctl", "remove", label], { stderr: "ignore" });
    }
  });

  test.if(process.platform === "linux")("Linux: a limited command cannot reach a blocked place through another process", async () => {
    const { run, user } = computer();
    const result = await run(ASK, `cat /proc/${process.pid}/root${user}/.ssh/id /proc/${process.pid}/environ; umount ${user}/.ssh; unshare -Urm umount ${user}/.ssh; cat .ssh/id`);
    expect(result.output).not.toContain("SSHKEY");
    expect(result.output).not.toContain("PATH=");
  });
});

describe("places that an agent asks for", () => {
  test("are exact, blocked today, and never Skishes' own data", () => {
    const { user, skishes } = computer();
    const limits = hostLimits({ grant: ASK, allowed: [], folders: { writable: [], readable: [] }, skishesHome: skishes, userHome: user, platform: "darwin" })!;
    const check = (place: string) => describeRequestedPlace(place, limits, skishes, { userHome: user, platform: "darwin" });
    expect(check(join(user, ".config/gh"))).toEqual({ place: join(user, ".config/gh"), description: join(user, ".config/gh") });
    // A link is approved as the place that it leads to, so the card shows what opens.
    expect(check(join(user, "Documents/link"))).toMatchObject({ place: join(user, ".ssh/id"), description: join(user, ".ssh/id") });
    expect(check("keychain")).toMatchObject({ description: expect.stringContaining("Keychain") });
    for (const refused of [user, "/", skishes, join(skishes, "secrets.json"), join(user, "Documents"), join(user, ".gone"), "~/.ssh", "services"]) {
      expect(check(refused)).toHaveProperty("problem");
    }
  });

  test("read-only ones ask again before they become writable, and named places cannot be read-only", () => {
    const { user, skishes } = computer();
    const gh = join(user, ".config/gh");
    const check = (allowed: string[], place: string, mode?: "read-only" | "writable") => {
      const limits = hostLimits({ grant: ASK, allowed, folders: { writable: [], readable: [] }, skishesHome: skishes, userHome: user, platform: "darwin" })!;
      return describeRequestedPlace(place, limits, skishes, { userHome: user, platform: "darwin", mode });
    };
    expect(check([], gh, "read-only")).toHaveProperty("description");
    expect(check([`read-only:${gh}`], gh, "read-only")).toHaveProperty("problem");
    expect(check([`read-only:${gh}`], gh, "writable")).toHaveProperty("description");
    expect(check([`read-only:${gh}`], gh)).toHaveProperty("description");
    expect(check([gh], gh, "read-only")).toHaveProperty("problem");
    expect(check([gh], join(user, ".config"), "read-only")).toHaveProperty("description");
    expect(check([], "keychain", "read-only")).toMatchObject({ problem: expect.stringContaining("read-only") });
    expect(addPlaces([`read-only:${gh}`, "/a"], [join(user, ".config")])).toEqual(["/a", join(user, ".config")]);
    expect(addPlaces([gh], [`read-only:${gh}`])).toEqual([gh, `read-only:${gh}`]);
  });

  test("a socket cannot be read-only, because a program answers behind it", () => {
    const { user, skishes } = computer();
    const path = join(user, ".ssh/agent");
    const server = Bun.listen({ unix: path, socket: { data() {} } });
    try {
      const limits = hostLimits({ grant: ASK, allowed: [], folders: { writable: [], readable: [] }, skishesHome: skishes, userHome: user })!;
      expect(describeRequestedPlace(path, limits, skishes, { userHome: user, mode: "read-only" })).toHaveProperty("problem");
      expect(describeRequestedPlace(path, limits, skishes, { userHome: user })).toHaveProperty("description");
    } finally {
      server.stop(true);
    }
  });

  test("macOS: a read-only place gets no write rule", () => {
    const { user, skishes } = computer();
    const policy = (place: string) => {
      const limits = hostLimits({ grant: ASK, allowed: [place], folders: { writable: [], readable: [] }, skishesHome: skishes, userHome: user, platform: "darwin" })!;
      const args = macHostCommand("true", { network: true, limits });
      const ids = args.flatMap((arg) => arg.match(/^(P\d+)=(.*)$/)?.slice(1, 3) ?? []);
      const names = ids.filter((_, index) => ids[index + 1] === join(user, ".ssh"));
      return args[args.indexOf("-p") + 1]!.split("\n").filter((line) => names.some((name) => line.includes(`"${name}"`)));
    };
    const readOnly = policy(`read-only:${join(user, ".ssh")}`);
    expect(readOnly.findIndex((line) => line.startsWith("(deny file-read* file-write*"))).toBe(0);
    expect(readOnly.some((line) => line.startsWith("(allow file-read* "))).toBe(true);
    expect(readOnly.some((line) => line.startsWith("(allow file-write*") || line.startsWith("(allow network"))).toBe(false);
    expect(policy(join(user, ".ssh")).some((line) => line.startsWith("(allow file-write*"))).toBe(true);
  });

  test("full access without protection has no limits, and an old shared list that is broken allows nothing", () => {
    const { user, skishes } = computer();
    expect(hostLimits({ grant: { ...FULL, protectSkishes: false }, allowed: [], folders: { writable: [], readable: [] }, skishesHome: skishes, userHome: user })).toBeNull();
    const file = join(user, "places.json");
    const shared = new SharedHostPlaces(file);
    expect(shared.list()).toEqual([]);
    shared.save(["/a", "/a", "/b"]);
    expect(shared.list()).toEqual(["/a", "/b"]);
    writeFileSync(file, "{");
    expect(shared.list()).toEqual([]);
  });
});
