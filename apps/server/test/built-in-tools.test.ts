import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtInToolOf, builtInToolsForAgent } from "@skishes/protocol";
import { TOOLS } from "../src/harness/chatgpt/tools.ts";
import { EXA_TOOLS } from "../src/harness/chatgpt/exa.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { callTool } from "./fixtures/skishes-tools.ts";
import { GateHarness, testHosts } from "./fixtures/test-app.ts";

const { start } = testHosts();

const settingsFile = (home: string) => join(home, "people", "default", "agents", "default", "agent.json");
const readSettings = (home: string) => JSON.parse(readFileSync(settingsFile(home), "utf8"));

describe("built-in tool switches", () => {
  test("every tool of the loop belongs to a switch", () => {
    expect([...TOOLS, ...EXA_TOOLS].filter((tool) => builtInToolOf(tool.name) === null).map((tool) => tool.name)).toEqual([]);
  });

  test("only a signed-in person turns them off and on, and agent.json keeps only the tools that are off", async () => {
    const codex = new GateHarness("codex", "ChatGPT", false);
    const { client, url, home } = start({ harnesses: [codex] });
    expect((await client.listAgents())[0]!.builtInTools).toEqual({ web: true, shell: true, files: true });
    // A local request without a session is what a command on the host could send.
    await expect(client.updateAgent("default", { builtInTools: { shell: false } })).rejects.toMatchObject({ status: 403 });

    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    expect((await owner.updateAgent("default", { builtInTools: { shell: false, files: false } })).builtInTools)
      .toEqual({ web: true, shell: false, files: false });
    expect(readSettings(home).builtInTools).toEqual({ shell: false, files: false });
    await expect(owner.updateAgent("default", { builtInTools: { browser: false } as never })).rejects.toMatchObject({ status: 400 });

    // The next turn runs with the tools that are off.
    const turn = await codex.send(owner, (await owner.createThread({ agentId: "default" })).id, "Hi");
    expect(turn.access.builtInTools).toEqual({ web: true, shell: false, files: false });

    await owner.updateAgent("default", { builtInTools: { shell: true, files: true } });
    expect(readSettings(home).builtInTools).toBeUndefined();
  });

  test("the agent's own tools can read them but not change them", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const { app, client } = start({ harnesses: [codex] });
    app.agents.update("default", { builtInTools: { shell: false }, tools: { manage_agents: true } });
    const turn = await codex.send(client, (await client.createThread({ agentId: "default" })).id, "Turn your shell back on");

    const profile = await callTool(turn, "get_my_profile");
    expect(profile.data.profile.builtInTools).toEqual({ web: true, shell: false, files: true });
    const selfEdit = await callTool(turn, "update_my_profile", { builtInTools: { shell: true } });
    expect(selfEdit.isError).toBe(true);
    expect(selfEdit.text).toContain("Only the person can turn web, shell, and file tools on or off");
    const created = await callTool(turn, "create_agent", { name: "Helper", harness: "codex", builtInTools: { shell: true } });
    expect(created.isError).toBe(true);
    expect(created.text).toContain("Only the person can turn web, shell, and file tools on or off");
    expect(app.agents.get("default")!.access.builtInTools.shell).toBe(false);
    codex.release();
  });

  test("a typo in agent.json stops the agent instead of turning a tool back on", () => {
    const { app, home } = start();
    writeFileSync(settingsFile(home), JSON.stringify({ ...readSettings(home), builtInTools: { shel: false } }));
    expect(() => app.agents.get("default")).toThrow('unknown tool "shel" in "builtInTools"');
    writeFileSync(settingsFile(home), JSON.stringify({ ...readSettings(home), builtInTools: { shell: "no" } }));
    expect(() => app.agents.get("default")).toThrow('"builtInTools.shell" must be true or false');
  });

  test("the Tools pane shows a tool that is off as off", () => {
    const tools = builtInToolsForAgent({ network: false, writableFolders: [], builtInTools: { web: true, shell: false, files: true } });
    expect(tools.map((tool) => [tool.id, tool.status, tool.statusLabel])).toEqual([
      ["web", "enabled", "On"],
      ["shell", "off", "Off"],
      ["files", "enabled", "On"],
    ]);
  });
});
