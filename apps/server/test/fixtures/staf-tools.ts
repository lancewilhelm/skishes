import type { TurnRequest } from "../../src/harness/types.ts";

export type ToolReply = { isError: boolean; text: string; data: any };

/**
 * Calls one of Staf's tools during a turn, the way Staf's agent loop does. The reply has the
 * tool's text, and its data when the call succeeded.
 */
export async function callTool(request: TurnRequest, name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
  if (!request.stafTools) throw new Error("This turn has no Staf tools.");
  const result = await request.stafTools.call(name, args);
  switch (result.kind) {
    case "success":
      return { isError: false, text: JSON.stringify(result.data, null, 2), data: result.data };
    case "error":
      return { isError: true, text: result.message, data: null };
    case "unknown-tool":
      throw new Error(result.message);
  }
}

/** The names of the Staf tools that a turn offers. */
export function toolNames(request: TurnRequest): string[] {
  return (request.stafTools?.list() ?? []).map((tool) => tool.name);
}
