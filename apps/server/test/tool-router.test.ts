import { describe, expect, test } from "bun:test";
import { routeTools, unwrapUseTool } from "../src/harness/chatgpt/tool-router.ts";

const tool = (name: string, description = `${name} does a thing.`) => ({ name, description, inputSchema: { type: "object" } });

describe("tools that load on request", () => {
  test("sends every tool as before when none of them load on request, with load_tools for the page design guide", () => {
    const tools = [tool("memory"), tool("react")];
    const route = routeTools(tools);
    expect(route.offered.slice(0, 2)).toEqual(tools);
    expect(route.offered.map((t) => t.name)).toEqual(["memory", "react", "load_tools"]);
    expect(route.routed.size).toBe(0);
  });

  test("offers the page design guide: Skishes' limits, then the frontend-design skill unchanged", () => {
    const guide = JSON.parse(routeTools([tool("memory")]).load({ groups: ["page_design"] }).output).loaded[0].guide as string;
    expect(guide).toStartWith("Skishes notes for saved pages.");
    expect(guide).toContain("Do not use --skishes-accent as a fill");
    expect(guide).toContain("Draw icons as inline SVG");
    expect(guide).toContain("# Frontend Design");
    expect(guide).toContain("the SaaS-card kit");
  });

  test("keeps rarely used tools out of the definitions and lists their groups in load_tools", () => {
    const route = routeTools([tool("memory"), tool("get_my_profile"), tool("update_my_profile"), tool("image_generate")]);
    expect(route.offered.map((t) => t.name)).toEqual(["memory", "load_tools", "use_tool"]);
    expect([...route.routed].sort()).toEqual(["get_my_profile", "image_generate", "update_my_profile"]);
    const load = route.offered.find((t) => t.name === "load_tools")!;
    expect(load.description).toContain("profile (");
    expect(load.description).toContain("images (");
    expect(load.description).not.toContain("coworkers");
    expect(JSON.stringify(load.inputSchema)).toContain('"enum":["profile","images","page_design"]');
  });

  test("returns a group's full definitions, and refuses a group that is not available", () => {
    const route = routeTools([tool("memory"), tool("get_my_profile", "Read your profile in full.")]);
    const loaded = route.load({ groups: ["profile"] });
    expect(loaded.failed).toBe(false);
    expect(JSON.parse(loaded.output)).toEqual({
      loaded: [{ group: "profile", tools: [{ name: "get_my_profile", description: "Read your profile in full.", parameters: { type: "object" } }] }],
      run: "Call these with use_tool.",
    });
    expect(route.load({ groups: ["images"] })).toMatchObject({ failed: true, output: expect.stringContaining("profile") });
    expect(route.load({})).toMatchObject({ failed: true });
  });

  test("offers the HTML widget guide only with attach_file, whose description then points to it", () => {
    expect(routeTools([tool("memory")]).offered.map((t) => t.name)).toEqual(["memory", "load_tools"]);
    const route = routeTools([tool("attach_file", "Attach a file. Long rules about HTML pages.")]);
    expect(route.offered.map((t) => t.name)).toEqual(["attach_file", "load_tools"]);
    expect(route.offered[0]!.description).toContain("Load the html_widget guide with load_tools");
    expect(route.offered[0]!.description).not.toContain("Long rules");
    const guide = JSON.parse(route.load({ groups: ["html_widget"] }).output);
    expect(guide.loaded[0].guide).toContain("prefers-color-scheme");
    expect(guide.loaded[0].guide).toContain("only for widgets in a reply");
    expect(guide.run).toBeUndefined();
  });

  test("runs a use_tool call as the tool that it names", () => {
    const call = { call_id: "c1", name: "use_tool", arguments: JSON.stringify({ name: "get_my_profile", arguments: { full: true } }) };
    expect(unwrapUseTool(call)).toEqual({ call_id: "c1", name: "get_my_profile", arguments: '{"full":true}' });
    for (const args of ["not json", "{}", JSON.stringify({ name: "use_tool" }), JSON.stringify({ name: "load_tools", arguments: {} })]) {
      expect(unwrapUseTool({ call_id: "c2", name: "use_tool", arguments: args }).name).toBe("use_tool");
    }
    expect(unwrapUseTool({ call_id: "c3", name: "memory", arguments: "{}" }).name).toBe("memory");
  });

  test("routes tools that bring their own group, such as one for each MCP connection", () => {
    const mcp = (name: string, id: string) => ({ ...tool(name), group: { id, summary: `tools from ${id}` } });
    const route = routeTools([tool("memory"), mcp("mcp_remote_a", "mcp_tracker"), mcp("mcp_remote_b", "mcp_tracker"), mcp("mcp_remote_c", "mcp_mail"), mcp("mcp_remote_d", "profile")]);
    expect(route.offered.map((t) => t.name)).toEqual(["memory", "mcp_remote_d", "load_tools", "use_tool"]);
    expect([...route.routed].sort()).toEqual(["mcp_remote_a", "mcp_remote_b", "mcp_remote_c"]);
    expect(route.offered.find((t) => t.name === "load_tools")!.description).toContain("mcp_tracker (tools from mcp_tracker); mcp_mail (tools from mcp_mail)");
    expect(JSON.parse(route.load({ groups: ["mcp_tracker"] }).output).loaded[0].tools.map((t: { name: string }) => t.name)).toEqual(["mcp_remote_a", "mcp_remote_b"]);
  });
});
