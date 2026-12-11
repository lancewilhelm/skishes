import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invokedSkillNames, SkishesClient, type SkillSummary } from "@skishes/protocol";
import { type App } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { parseSkillText, SkillError, SkillLibrary, skillsInstructions } from "../src/skills.ts";
import { callTool } from "./fixtures/skishes-tools.ts";
import { createTestApp } from "./fixtures/test-app.ts";

const skillText = (name: string, description = `Plans ${name}.`, body = "1. Do the thing.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${body}\n`;

function library() {
  const home = mkdtempSync(join(tmpdir(), "skishes-skills-"));
  return { home, skills: new SkillLibrary(join(home, "people"), join(home, "trash")) };
}

describe("Skill files", () => {
  test("reads the frontmatter and refuses files that do not follow the format", () => {
    expect(parseSkillText(skillText("meal-plan"))).toEqual({
      name: "meal-plan",
      description: "Plans meal-plan.",
      userInvocable: true,
      modelInvocable: true,
    });
    expect(parseSkillText("---\r\nname: quiet\r\ndescription: Hidden.\r\ndisable-model-invocation: true\r\nuser-invocable: false\r\n---\r\nBody")).toMatchObject({
      userInvocable: false,
      modelInvocable: false,
    });
    expect(() => parseSkillText("# No frontmatter")).toThrow(SkillError);
    expect(() => parseSkillText("---\nname: x\ndescription: y\n")).toThrow("closing");
    expect(() => parseSkillText("---\nname: Meal Plan\ndescription: y\n---\n")).toThrow("lowercase");
    expect(() => parseSkillText("---\nname: meal\n---\n")).toThrow("description");
    expect(() => parseSkillText("---\nname: [meal\n---\n")).toThrow("YAML");
    expect(() => parseSkillText("---\nname: meal\ndescription: y\nuser-invocable: maybe\n---\n")).toThrow("true or false");
  });

  test("creates, edits, patches, and stores files inside each skill's folder", () => {
    const { skills, home } = library();
    const made = skills.create("default", skillText("meal-plan"));
    expect(made).toMatchObject({ name: "meal-plan", files: [], description: "Plans meal-plan." });
    expect(() => skills.create("default", skillText("meal-plan"))).toThrow("already exists");

    skills.patch("default", "meal-plan", { oldString: "Do the thing.", newString: "Check the pantry first." });
    expect(skills.get("default", "meal-plan")!.content).toContain("Check the pantry first.");
    expect(() => skills.patch("default", "meal-plan", { oldString: "missing", newString: "x" })).toThrow("not found");
    expect(() => skills.save("default", "meal-plan", skillText("other"))).toThrow('must stay "meal-plan"');

    skills.writeFile("default", "meal-plan", "scripts/shop.py", "print('hi')");
    skills.writeFile("default", "meal-plan", "references/stores.md", "Costco");
    expect(skills.get("default", "meal-plan")!.files).toEqual(["references/stores.md", "scripts/shop.py"]);
    expect(skills.readFile("default", "meal-plan", "references/stores.md")).toBe("Costco");
    skills.patch("default", "meal-plan", { path: "references/stores.md", oldString: "Costco", newString: "Trader Joe's" });
    expect(skills.readFile("default", "meal-plan", "references/stores.md")).toBe("Trader Joe's");

    for (const bad of ["../escape.md", "/etc/passwd", "a/../../b", ".hidden", "SKILL.md"]) {
      expect(() => skills.writeFile("default", "meal-plan", bad, "x")).toThrow(SkillError);
    }
    // A link inside a skill cannot lead outside its folder.
    const folder = skills.folder("default", "meal-plan");
    symlinkSync(home, join(folder, "outside"));
    expect(() => skills.writeFile("default", "meal-plan", "outside/x.md", "x")).toThrow("outside");

    skills.removeFile("default", "meal-plan", "scripts/shop.py");
    expect(existsSync(join(folder, "scripts"))).toBe(false);

    skills.remove("default", "meal-plan");
    expect(skills.get("default", "meal-plan")).toBeNull();
    expect(existsSync(join(home, "trash", "skills"))).toBe(true);
  });

  test("lists a broken skill with its problem, and keeps each person's library apart", () => {
    const { skills } = library();
    skills.create("default", skillText("good"));
    const broken = join(skills.dir("default"), "broken");
    mkdirSync(broken);
    writeFileSync(join(broken, "SKILL.md"), "---\nname: other-name\ndescription: x\n---\n");
    mkdirSync(join(skills.dir("default"), "empty"));
    const list = skills.list("default");
    expect(list.map((skill) => [skill.name, skill.problem ?? null])).toEqual([
      ["broken", 'The frontmatter name "other-name" does not match the folder name "broken".'],
      ["empty", "The folder has no SKILL.md file."],
      ["good", null],
    ]);
    expect(skills.list("maya")).toEqual([]);
  });

  test("imports a picked folder, skips clutter, and replaces a skill only when asked", () => {
    const { skills } = library();
    const bytes = (text: string) => new TextEncoder().encode(text);
    const upload = [
      { path: "meal-plan/SKILL.md", bytes: bytes(skillText("meal-plan")) },
      { path: "meal-plan/scripts/shop.py", bytes: bytes("print(1)") },
      { path: "meal-plan/.DS_Store", bytes: bytes("junk") },
      { path: "meal-plan/scripts/__pycache__/shop.pyc", bytes: bytes("junk") },
    ];
    expect(skills.import("default", upload).files).toEqual(["scripts/shop.py"]);
    expect(() => skills.import("default", upload)).toThrow("already exists");
    const replaced = skills.import("default", [{ path: "SKILL.md", bytes: bytes(skillText("meal-plan", "Newer.")) }], { replace: true });
    expect(replaced).toMatchObject({ description: "Newer.", files: [] });
    expect(() => skills.import("default", [{ path: "notes.md", bytes: bytes("x") }])).toThrow("no SKILL.md");
  });
});

describe("Skills in an agent's instructions", () => {
  const summary = (name: string, extra: Partial<SkillSummary> = {}): SkillSummary => ({
    name,
    description: `Use for ${name}.`,
    userInvocable: true,
    modelInvocable: true,
    files: [],
    updatedAt: 0,
    ...extra,
  });

  test("lists the skills that the model may pick, and teaches it to save new ones", () => {
    const text = skillsInstructions([summary("meal-plan"), summary("secret", { modelInvocable: false }), summary("broken", { problem: "x" })]);
    expect(text).toContain("- meal-plan: Use for meal-plan.");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("broken");
    expect(skillsInstructions([])).toContain("only when the person asks you to");
    expect(skillsInstructions([])).not.toContain("<available_skills>");
  });

  test("shortens descriptions, then leaves skills out, to stay within its budget", () => {
    const long = Array.from({ length: 60 }, (_, index) => summary(`skill-${index}`, { description: "x".repeat(900) }));
    const text = skillsInstructions(long);
    expect(text.length).toBeLessThan(10_000);
    expect(text).toContain("more skills are on but left out");
    expect(text).toContain("…");
  });

  test("finds /name commands anywhere in a message, but not in paths", () => {
    const available = new Set(["meal-plan", "bin"]);
    expect(invokedSkillNames("/meal-plan for the week", available)).toEqual(["meal-plan"]);
    expect(invokedSkillNames("Please (/meal-plan) and /bin, then /meal-plan.", available)).toEqual(["meal-plan", "bin"]);
    expect(invokedSkillNames("Look in /usr/bin or and/meal-plan or /meal-planner", available)).toEqual([]);
  });
});

class GateHarness implements HarnessAdapter {
  readonly id = "codex";
  readonly label = "Fake";
  private gate: (() => void) | null = null;
  private ready: ((req: TurnRequest) => void) | null = null;
  async status() {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
  }
  async listModels() {
    return [{ id: "fake-1", name: "Fake 1", isDefault: true }];
  }
  async deleteSession() {}
  async close() {
    this.release();
  }
  nextTurn(): Promise<TurnRequest> {
    return new Promise((resolve) => {
      this.ready = resolve;
    });
  }
  release(): void {
    this.gate?.();
    this.gate = null;
  }
  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    if (!request.sessionId) request.emit({ type: "session", sessionId: crypto.randomUUID() });
    this.ready?.(request);
    this.ready = null;
    await new Promise<void>((resolve) => {
      this.gate = resolve;
      request.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    request.emit({ type: "text", text: "Done." });
    return { status: "completed" };
  }
}

const apps: App[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

describe("Skills in a conversation", () => {
  test("a person invokes a skill with /name, and the agent loads, creates, and edits skills", async () => {
    const harness = new GateHarness();
    const home = mkdtempSync(join(tmpdir(), "skishes-skill-chat-"));
    const paths = resolvePaths({ SKISHES_HOME: home });
    const app = createTestApp({ paths, hostname: "127.0.0.1", port: 0, harnessOverride: null, harnesses: [harness] });
    apps.push(app);
    const client = new SkishesClient(app.url.href.replace(/\/$/, ""));

    await client.createSkill({ content: skillText("meal-plan", "Plans the week's dinners.", "1. Ask about guests.") });
    await client.createSkill({ content: skillText("budget") });
    expect((await client.listSkills()).map((skill) => skill.name)).toEqual(["budget", "meal-plan"]);
    await client.updateAgent("default", { skills: ["meal-plan"] });

    const thread = await client.createThread();
    let turn = harness.nextTurn();
    await client.sendMessage(thread.id, "/meal-plan for Sunday, and /budget too");
    let req = await turn;
    // Only the skill that is on for this agent loads, and only it is listed.
    expect(req.input).toContain('the person invoked the skill "meal-plan"');
    expect(req.input).toContain("1. Ask about guests.");
    expect(req.input).not.toContain("Plans budget.");
    expect(req.input.endsWith("/meal-plan for Sunday, and /budget too")).toBe(true);
    expect(req.instructions).toContain("- meal-plan: Plans the week's dinners.");
    expect(req.instructions).not.toContain("- budget:");
    expect(req.access.readableFolders).toEqual([join(paths.people, "default", "skills")]);

    const viewed = await callTool(req, "skill_view", { name: "meal-plan" });
    expect(viewed.data).toMatchObject({ name: "meal-plan", folder: join(paths.people, "default", "skills", "meal-plan") });
    expect((await callTool(req, "skill_view", { name: "budget" })).text).toContain("not turned on for you");

    const created = await callTool(req, "skill_manage", { action: "create", content: skillText("pantry-check") });
    expect(created.data).toMatchObject({ saved: true, name: "pantry-check" });
    const patched = await callTool(req, "skill_manage", {
      action: "patch",
      name: "pantry-check",
      old_string: "Do the thing.",
      new_string: "Count the eggs.",
    });
    expect(patched.isError).toBe(false);
    expect((await callTool(req, "skill_manage", { action: "write_file", name: "pantry-check", file_path: "references/list.md", file_content: "eggs" })).isError).toBe(false);
    expect((await callTool(req, "skill_manage", { action: "edit", name: "budget", content: skillText("budget") })).isError).toBe(true);
    harness.release();
    await app.chat.waitForThread(thread.id);

    // The new skill is on for the agent that made it, and shows in the next turn's list.
    expect((await client.listAgents()).find((agent) => agent.id === "default")!.skills).toEqual(["meal-plan", "pantry-check"]);
    expect(readFileSync(join(paths.people, "default", "skills", "pantry-check", "SKILL.md"), "utf8")).toContain("Count the eggs.");
    turn = harness.nextTurn();
    await client.sendMessage(thread.id, "What can you do?");
    req = await turn;
    expect(req.instructions).toContain("- pantry-check: Plans pantry-check.");
    expect(req.input).not.toContain("invoked the skill");
    harness.release();
    await app.chat.waitForThread(thread.id);

    // A scheduled run can read skills but cannot change them.
    turn = harness.nextTurn();
    app.chat.send(thread.id, "Morning check", [], { trigger: "schedule" });
    req = await turn;
    expect((await callTool(req, "skill_view", { name: "pantry-check" })).isError).toBe(false);
    const refused = await callTool(req, "skill_manage", { action: "patch", name: "pantry-check", old_string: "eggs", new_string: "milk" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("only when the person asks");
    harness.release();
    await app.chat.waitForThread(thread.id);

    // Deleting a skill turns it off for every agent.
    await client.deleteSkill("meal-plan");
    expect((await client.listAgents()).find((agent) => agent.id === "default")!.skills).toEqual(["pantry-check"]);
  });
});
