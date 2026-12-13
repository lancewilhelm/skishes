import { expect, test } from "bun:test";
import { elicitationQuestions, readElicitation, readElicitationAnswers } from "../src/mcp/elicitation.ts";

const form = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ mode: "form", message: "Fill this in.", requestedSchema: { type: "object", properties, required } });

test("reads the field types that MCP forms allow and refuses the rest", () => {
  expect(readElicitation(form({ name: { type: "string" } }))).toMatchObject({ kind: "form", fields: [{ name: "name", type: "string", required: false }] });
  expect(readElicitation(form({ size: { type: "string", enum: ["s", "m"], enumNames: ["Small", "Medium"] } })))
    .toMatchObject({ fields: [{ type: "choice", options: [{ value: "s", label: "Small" }, { value: "m", label: "Medium" }] }] });
  expect(readElicitation(form({ tags: { type: "array", items: { anyOf: [{ const: "a", title: "A" }, { const: "b", title: "B" }] } } })))
    .toMatchObject({ fields: [{ type: "choices" }] });
  expect(readElicitation(form({ nested: { type: "object" } }))).toEqual({ error: 'The field "nested" has a type that Skishes cannot show.' });
  expect(readElicitation(form(Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`f${index}`, { type: "string" }])))))
    .toEqual({ error: "Skishes shows forms with up to 8 fields." });
  expect(readElicitation({ mode: "url", message: "Open it.", url: "http://example.com/" })).toEqual({ error: "Skishes opens only HTTPS pages without credentials." });
  expect(readElicitation({ mode: "url", message: "Open it.", url: "https://user:pw@example.com/" })).toMatchObject({ error: expect.any(String) });
  expect(readElicitation({ mode: "url", message: "Open it.", url: "https://example.com/a" })).toEqual({ kind: "url", message: "Open it.", url: "https://example.com/a" });
});

test("checks answers, keeps defaults for skipped fields, and declines when a required field is skipped", () => {
  const request = readElicitation(form({
    age: { type: "integer", title: "Age", minimum: 18 },
    agree: { type: "boolean", title: "Agree", default: true },
    when: { type: "string", title: "When", format: "date" },
  }, ["age"]));
  if ("error" in request || request.kind !== "form") throw new Error("Expected a form.");
  expect(elicitationQuestions("Server", request)[0]!.question).toBe("Server asks: Fill this in. · Age (a whole number, at least 18)");
  expect(readElicitationAnswers(request, { age: { chosen: [], text: "17", skipped: false }, agree: { chosen: [], skipped: true }, when: { chosen: [], skipped: true } }))
    .toEqual({ problems: { age: "enter at least 18" }, content: { agree: true } });
  expect(readElicitationAnswers(request, { age: { chosen: [], text: "30", skipped: false }, agree: { chosen: ["No"], skipped: false }, when: { chosen: [], text: "2027-01-02", skipped: false } }))
    .toEqual({ content: { age: 30, agree: false, when: "2027-01-02" } });
  expect(readElicitationAnswers(request, { age: { chosen: [], skipped: true }, agree: { chosen: ["Yes"], skipped: false }, when: { chosen: [], skipped: true } }))
    .toEqual({ declined: true });
});
