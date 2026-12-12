import type { TurnRequest } from "../../src/harness/types.ts";

export type ToolReply = { isError: boolean; text: string; data: any; activity: Record<string, any> | null };

/**
 * Calls one of Skishes' tools during a turn, the way Skishes' agent loop does. The reply has the
 * tool's text, its data when the call succeeded, and the activity that the tool reported.
 */
export async function callTool(request: TurnRequest, name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
  if (!request.skishesTools) throw new Error("This turn has no Skishes tools.");
  const result = await request.skishesTools.call(name, args);
  switch (result.kind) {
    case "success":
      return { isError: false, text: JSON.stringify(result.data, null, 2), data: result.data, activity: result.activity ?? null };
    case "error":
      return { isError: true, text: result.message, data: null, activity: result.activity ?? null };
    case "unknown-tool":
      throw new Error(result.message);
  }
}

/** The names of the Skishes tools that a turn offers. */
export function toolNames(request: TurnRequest): string[] {
  return (request.skishesTools?.list() ?? []).map((tool) => tool.name);
}
