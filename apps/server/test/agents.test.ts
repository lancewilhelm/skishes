import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AgentConfigError, Agents, chatInstructions, DEFAULT_SETTINGS, MEMORY_CONFLICT_GUIDANCE, MEMORY_GUIDANCE, sentAtNote } from "../src/agents.ts";

function setup() {
  const home = mkdtempSync(join(tmpdir(), "skishes-agents-"));
  const peopleRoot = join(home, "people");
  const root = join(peopleRoot, "default", "agents");
  mkdirSync(root, { recursive: true });
  const agents = new Agents(peopleRoot, home);
  const write = (id: string, settings: unknown, personId = "default") => {
    const dir = join(peopleRoot, personId, "agents", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "agent.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
  };
  return { home, peopleRoot, root, agents, write };
}

describe("Agents", () => {
  test("starts with no agents, and creates one with a separate workspace", () => {
    const { agents, root } = setup();
    expect(agents.list()).toEqual([]);
    const input = { name: "Tasks", harness: "codex", model: null, effort: null, fast: false, instructions: "Keep my task list." };
    const agent = agents.create(input);
    expect(agent).toMatchObject({
      id: "tasks",
      name: "Tasks",
      harness: "codex",
      dir: join(root, "tasks"),
      workspace: join(root, "tasks", "workspace"),
      access: { network: true, writableFolders: [] },
      instructions: "Keep my task list.",
    });
    expect(existsSync(agent.workspace)).toBe(true);
    // An exact ID must be free and valid.
    expect(agents.create({ ...input, name: "Household" }, "default", "home").id).toBe("home");
    expect(() => agents.create(input, "default", "home")).toThrow('The agent ID "home" is not valid or is taken.');
    // Agents list by name, and any of them can be removed.
    expect(agents.list().map((entry) => entry.id)).toEqual(["home", "tasks"]);
    agents.remove("tasks");
    expect(agents.list().map((entry) => entry.id)).toEqual(["home"]);
  });

  test("fills in defaults for settings that an older agent.json leaves out", () => {
    const { agents, write, peopleRoot } = setup();
    write("older", { name: "Older", harness: "codex", model: null });
    expect(agents.get("older")!.access).toEqual({
      hostCommands: false,
      network: DEFAULT_SETTINGS.network,
      builtInTools: { web: true, shell: true, files: true },
      writableFolders: [],
      readOnlyFolders: [],
      readableFolders: [realpathSync(join(peopleRoot, "default", "skills"))],
    });
    expect(agents.get("older")!.skills).toEqual([]);
  });

  test("lets an agent whose model equals the saved default follow it, once, and changes no agent's model", () => {
    const { agents, write, root } = setup();
    const saved = { harness: "claude-subscription", model: "claude-opus-5-5", effort: "high", fast: false };
    let current = saved;
    agents.useDefaultModels(() => current);
    write("same", { name: "Same", ...saved });
    write("own", { name: "Own", ...saved, effort: null });
    const models = () => agents.list().map(({ id, harness, model, effort, fast }) => ({ id, harness, model, effort, fast }));
    const before = models();
    agents.settleDefaultModel("default", saved);
    expect(models()).toEqual(before);
    expect(agents.get("same")!.followsDefaultModel).toBe(true);
    expect(agents.get("own")!.followsDefaultModel).toBe(false);

    // Later the default can equal an agent's own model, which stays its own.
    current = { ...saved, effort: null as never };
    agents.settleDefaultModel("default", current);
    expect(agents.get("own")!.followsDefaultModel).toBe(false);
    expect(agents.get("same")).toMatchObject({ followsDefaultModel: true, effort: null });

    // An agent that stops following keeps the model that it had, not the one from before.
    agents.update("same", { followsDefaultModel: false });
    expect(JSON.parse(readFileSync(join(root, "same", "agent.json"), "utf8"))).toMatchObject({ ...current, followsDefaultModel: false });
  });

  test("keeps every agent's own model when no default was saved", () => {
    const { agents, write } = setup();
    write("older", { name: "Older", harness: "codex", model: null });
    agents.settleDefaultModel("default", null);
    expect(agents.get("older")!.followsDefaultModel).toBe(false);
  });

  test("reads a Claude Code alias that an older agent saved as the numbered model", () => {
    const { agents, write } = setup();
    write("claude", { name: "Claude", harness: "claude-subscription", model: "haiku" });
    write("router", { name: "Router", harness: "openrouter", model: "haiku" });
    expect(agents.get("claude")!.model).toBe("claude-haiku-5-5");
    expect(agents.get("router")!.model).toBe("haiku");
  });

  test("accepts existing folders outside Skishes' data and expands ~", () => {
    const { agents, write } = setup();
    const notes = mkdtempSync(join(tmpdir(), "skishes-notes-"));
    write("builder", { writableFolders: [notes] });
    expect(agents.get("builder")!.access.writableFolders).toEqual([realpathSync(notes)]);

    symlinkSync(join(agents.personAgentsRoot(), "builder"), join(notes, "alias"));
    write("alias", { writableFolders: [join(notes, "alias")] });
    expect(() => agents.get("alias")).toThrow("overlaps Skishes' data folder");

    // The test's Skishes home is in the temp folder, not under the home folder.
    write("tilde", { writableFolders: ["~/"] });
    expect(agents.get("tilde")!.access.writableFolders).toEqual([homedir()]);
  });

  test("reads folders that the host owner grants read-only, checked like writable ones", () => {
    const { agents, write, peopleRoot } = setup();
    const vault = realpathSync(mkdtempSync(join(tmpdir(), "skishes-vault-")));
    const inbox = join(vault, "Inbox");
    mkdirSync(inbox);
    write("notes", { readOnlyFolders: [vault] });
    expect(agents.get("notes")!.access).toMatchObject({
      writableFolders: [],
      readOnlyFolders: [vault],
      // Commands and file tools read the person's skills and the grant.
      readableFolders: [realpathSync(join(peopleRoot, "default", "skills")), vault],
    });

    // A writable folder inside a read-only one is fine: only that part can change.
    write("inbox", { readOnlyFolders: [vault], writableFolders: [inbox] });
    expect(agents.get("inbox")!.access).toMatchObject({ readOnlyFolders: [vault], writableFolders: [inbox] });

    // A read-only folder inside a writable one could still change, so the grant would mislead.
    write("nested", { readOnlyFolders: [inbox], writableFolders: [vault] });
    expect(() => agents.get("nested")).toThrow(`inside the writable folder ${vault}`);
    write("same", { readOnlyFolders: [vault], writableFolders: [vault] });
    expect(() => agents.get("same")).toThrow(`inside the writable folder ${vault}`);

    symlinkSync(join(agents.personAgentsRoot(), "notes"), join(vault, "alias"));
    write("alias", { readOnlyFolders: [join(vault, "alias")] });
    expect(() => agents.get("alias")).toThrow("overlaps Skishes' data folder");
  });

  test("refuses a granted folder that was replaced by a link to another folder", () => {
    const { agents, write } = setup();
    const base = realpathSync(mkdtempSync(join(tmpdir(), "skishes-grants-")));
    const project = join(base, "project");
    const secrets = join(base, "secrets");
    mkdirSync(project);
    mkdirSync(secrets);
    write("builder", { writableFolders: [project] });
    expect(agents.get("builder")!.access.writableFolders).toEqual([project]);
    renameSync(project, join(base, "moved"));
    symlinkSync(secrets, project);
    expect(() => agents.get("builder")).toThrow(`led to ${project} before, and now leads to ${secrets}`);
    // The owner can still mean the new place, by naming it.
    write("builder", { writableFolders: [secrets] });
    expect(agents.get("builder")!.access.writableFolders).toEqual([secrets]);
  });

  test("loads an agent whose granted folders are missing, and gives them back when they return", () => {
    const { agents, write, root } = setup();
    const base = realpathSync(mkdtempSync(join(tmpdir(), "skishes-drive-")));
    const [here, drive, vault] = [join(base, "here"), join(base, "drive"), join(base, "vault")];
    for (const folder of [here, drive, vault]) mkdirSync(folder);
    const grants = { writableFolders: [here, drive], readOnlyFolders: [vault] };
    write("builder", { name: "Builder", ...grants });
    expect(agents.get("builder")!.missingFolders).toBeUndefined();

    rmSync(drive, { recursive: true });
    rmSync(vault, { recursive: true });
    writeFileSync(vault, "A file is not a folder.");
    expect(agents.list().map((agent) => agent.id)).toEqual(["builder"]);
    const agent = agents.get("builder")!;
    expect(agent.access).toMatchObject({ writableFolders: [here], readOnlyFolders: [] });
    expect(agent.access.readableFolders).not.toContain(vault);
    expect(agent.missingFolders).toEqual([{ path: drive, access: "writable" }, { path: vault, access: "read-only" }]);

    // Other settings still save, and keep the grants.
    expect(agents.update("builder", { name: "Maker" }).name).toBe("Maker");
    expect(JSON.parse(readFileSync(join(root, "builder", "agent.json"), "utf8"))).toMatchObject(grants);
    mkdirSync(drive);
    expect(agents.get("builder")!.access.writableFolders).toEqual([here, drive]);
    expect(agents.get("builder")!.missingFolders).toEqual([{ path: vault, access: "read-only" }]);

    // A folder that comes back as a link to another place is still refused.
    rmSync(drive, { recursive: true });
    symlinkSync(here, drive);
    expect(() => agents.get("builder")).toThrow(`led to ${drive} before, and now leads to ${here}`);
  });

  test("refuses a missing folder that is inside Skishes' data through a link", () => {
    const { agents, write, home } = setup();
    const base = mkdtempSync(join(tmpdir(), "skishes-link-"));
    symlinkSync(home, join(base, "link"));
    write("linked", { writableFolders: [join(base, "link", "not", "here")] });
    expect(() => agents.get("linked")).toThrow("overlaps Skishes' data folder");
  });

  test("refuses a new folder that does not exist, and removes a missing one", () => {
    const { agents, write, root, home } = setup();
    const base = realpathSync(mkdtempSync(join(tmpdir(), "skishes-typo-")));
    const gone = join(base, "gone");
    write("builder", { writableFolders: [base, gone], readOnlyFolders: [] });
    const file = join(root, "builder", "agent.json");
    const before = readFileSync(file, "utf8");
    for (const edit of [
      { writableFolders: [base, gone, join(base, "typo")] },
      // The same path in the other list is a new grant.
      { readOnlyFolders: [gone] },
      { writableFolders: ["relative"] },
      { writableFolders: [home] },
    ]) {
      expect(() => agents.update("builder", edit)).toThrow(AgentConfigError);
    }
    expect(() => agents.update("builder", { writableFolders: [join(base, "typo")] })).toThrow("not an existing folder");
    expect(readFileSync(file, "utf8")).toBe(before);

    const added = join(base, "..", "skishes-added-" + crypto.randomUUID());
    mkdirSync(added);
    expect(agents.update("builder", { writableFolders: [base, gone, added] }).access.writableFolders).toEqual([base, realpathSync(added)]);

    // Only a missing folder can be removed this way.
    expect(() => agents.removeMissingFolder("builder", { path: base, access: "writable" })).toThrow("missing folders");
    expect(() => agents.removeMissingFolder("builder", { path: gone, access: "read-only" })).toThrow("missing folders");
    expect(agents.removeMissingFolder("builder", { path: gone, access: "writable" }).missingFolders).toBeUndefined();
    expect(JSON.parse(readFileSync(file, "utf8")).writableFolders).toEqual([base, added]);
  });

  test("requires the workspace to be a directory in the agent folder", () => {
    const { agents, write, root } = setup();
    write("linked", {});
    symlinkSync(mkdtempSync(join(tmpdir(), "skishes-other-")), join(root, "linked", "workspace"));
    expect(() => agents.get("linked")).toThrow("symbolic link");
  });

  test("refuses settings that are wrong or unsafe", () => {
    const { agents, write, home } = setup();
    const cases: Array<[unknown, string]> = [
      ["{not json", "not valid JSON"],
      [[], "JSON object"],
      [{ network: "yes" }, '"network" must be true or false'],
      [{ writableFolders: ["relative/path"] }, "absolute paths"],
      [{ writableFolders: ["/"] }, "overlaps Skishes' data folder"],
      [{ writableFolders: [home] }, "overlaps Skishes' data folder"],
      [{ writableFolders: [join(home, "agents")] }, "overlaps Skishes' data folder"],
      [{ writableFolders: [join(home, "..")] }, "overlaps Skishes' data folder"],
      [{ writableFolders: [join(home, "not-here")] }, "overlaps Skishes' data folder"],
      [{ readOnlyFolders: "/tmp" }, '"readOnlyFolders" must be a list of folder paths'],
      [{ readOnlyFolders: ["relative/path"] }, "readOnlyFolders must be absolute paths"],
      [{ readOnlyFolders: ["/"] }, "overlaps Skishes' data folder"],
      [{ readOnlyFolders: [home] }, "overlaps Skishes' data folder"],
      [{ readOnlyFolders: [join(home, "people")] }, "overlaps Skishes' data folder"],
    ];
    cases.forEach(([settings, message], index) => {
      write(`bad-${index}`, settings);
      expect(() => agents.get(`bad-${index}`)).toThrow(AgentConfigError);
      expect(() => agents.get(`bad-${index}`)).toThrow(message);
    });
  });

  test("returns null for unknown or unsafe agent IDs", () => {
    const { agents } = setup();
    expect(agents.get("missing")).toBeNull();
    expect(agents.get("../etc")).toBeNull();
  });

  test("ends with the instructions and memory, and leaves the time to each message", () => {
    const agent = { instructions: "Speak like a pirate." };
    const memory = "The person likes sailing.";
    const text = chatInstructions(agent, memory);
    expect(text).toContain("running inside Skishes");
    expect(text).toEndWith(`Speak like a pirate.\n\n${memory}`);
    expect(text).not.toMatch(/started on|sent on/);
    expect(sentAtNote(new Date("2026-12-07T12:00:00Z"))).toMatch(/^\[Skishes: sent on .*2026.* \(.+\)\.\]$/);
    expect(chatInstructions({ instructions: "  " })).not.toContain("own instructions");
  });

  test("keeps always-on instructions lean while preserving first-turn app and records contracts", () => {
    const text = chatInstructions({ instructions: "" }, "", {
      imageGenerationAvailable: true,
    });
    expect(text).toContain("attach_file");
    expect(text).toContain("gmail_setup_status");
    expect(text).toContain("lowercase letters, digits, and hyphens");
    expect(text).toContain("prefers-color-scheme");
    expect(text).toContain("window.skishes.records");
    expect(text).toContain("createdAt, updatedAt");
    expect(text).not.toContain("--skishes-text");
    expect(text).not.toContain("Google Cloud OAuth 2.0 Client ID");
    expect(text).toContain("the widget rules (transparent background, no cards) do not apply");
    expect(text).toContain("load the page_design guide");
    // Raised from 3,200 for the line that tells agents which memory block all of the person's agents share,
    // then from 3,300 for the page design lines, then from 3,700 for when to plan a check-in.
    expect(text.length).toBeLessThan(4_050);
  });

  test("asks the agent to check preferences and read what search found only when conversation search is on", () => {
    const guidance = [
      "search past conversations for their related preferences, interests, and earlier plans",
      "read the threads that conversation_search found with read_thread before you answer",
      "For a count or a total, search again with other words until no new items turn up",
    ];
    for (const line of guidance) {
      expect(chatInstructions({ instructions: "" })).toContain(line);
      expect(chatInstructions({ instructions: "", tools: { conversation_search: false } })).not.toContain(line);
    }
  });

  test("tells the agent to save lasting facts only when the memory tool is on", () => {
    expect(chatInstructions({ instructions: "" })).toContain(MEMORY_GUIDANCE);
    expect(chatInstructions({ instructions: "", tools: { memory: false } })).not.toContain(MEMORY_GUIDANCE);
    // A conflict with a saved preference is named once, and memory changes only after a yes.
    const saved = "Saved memory for this agent:\n\n### About you (profile)\n- Always reply in French.";
    expect(chatInstructions({ instructions: "" }, saved)).toContain(`${MEMORY_GUIDANCE}\n\n${MEMORY_CONFLICT_GUIDANCE}`);
    expect(chatInstructions({ instructions: "" })).not.toContain(MEMORY_CONFLICT_GUIDANCE);
    expect(chatInstructions({ instructions: "", tools: { memory: false } }, saved)).not.toContain(MEMORY_CONFLICT_GUIDANCE);
  });
});

describe("Agent avatars", () => {
  const input = { name: "Paper", harness: "codex", model: null, effort: null, fast: false, instructions: "" };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

  test("gives each new agent a different random bot, or the one it asks for", () => {
    const { agents } = setup();
    const first = agents.create(input);
    const second = agents.create({ ...input, name: "Mail" });
    expect(first.avatar.kind).toBe("bot");
    expect(second.avatar).not.toEqual(first.avatar);
    const chosen = agents.create({ ...input, name: "Kids", avatar: { kind: "letters", text: "K", color: "#ff0088" } });
    expect(chosen.avatar).toEqual({ kind: "letters", text: "K", color: "#ff0088" });
    expect(() => agents.create({ ...input, name: "Pic", avatar: { kind: "image", version: 1 } })).toThrow("Upload a picture");
  });

  test("assigns bots to older agents at startup, and ignores a broken avatar", () => {
    const { agents, write, root } = setup();
    write("older", { name: "Older", harness: "codex" });
    write("broken", { name: "Broken", harness: "codex", avatar: { kind: "bot", shape: "star" } });
    expect(agents.get("broken")!.avatar.kind).toBe("bot");
    expect(agents.assignMissingAvatars()).toBe(2);
    const saved = (id: string) => JSON.parse(readFileSync(join(root, id, "agent.json"), "utf8")).avatar;
    expect(saved("older")).toEqual(agents.get("older")!.avatar);
    expect(saved("broken")).not.toEqual(saved("older"));
    expect(agents.assignMissingAvatars()).toBe(0);
  });

  test("stores a picture beside agent.json, and removes it when the avatar changes", () => {
    const { agents } = setup();
    const agent = agents.create(input);
    expect(agents.avatarImage(agent.id)).toBeNull();
    expect(() => agents.update(agent.id, { avatar: { kind: "image", version: 1 } })).toThrow("Upload a picture");
    expect(() => agents.setAvatarImage(agent.id, new TextEncoder().encode("<svg/>"))).toThrow("PNG, JPEG, WebP, or GIF");
    expect(() => agents.setAvatarImage(agent.id, new Uint8Array(600 * 1024).fill(0xff))).toThrow("under 512 KB");

    const withPicture = agents.setAvatarImage(agent.id, png);
    expect(withPicture.avatar.kind).toBe("image");
    const image = agents.avatarImage(agent.id)!;
    expect(image).toEqual({ path: join(agent.dir, "avatar.png"), mimeType: "image/png" });
    // Keeping the picture leaves it in place; a new upload gets a newer version.
    agents.update(agent.id, { avatar: { kind: "image", version: 0 } });
    expect(existsSync(image.path)).toBe(true);
    const again = agents.setAvatarImage(agent.id, png);
    expect(again.avatar.kind === "image" && withPicture.avatar.kind === "image" && again.avatar.version > withPicture.avatar.version).toBe(true);

    agents.update(agent.id, { avatar: { kind: "bot", shape: "egg", color: "grape" } });
    expect(existsSync(image.path)).toBe(false);
    expect(agents.get(agent.id)!.avatar).toEqual({ kind: "bot", shape: "egg", color: "grape" });
  });
});
