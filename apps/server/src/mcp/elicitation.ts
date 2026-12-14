import type { QuestionItem } from "@skishes/protocol";

/** A server's request for input during a tool call, in the shape that Skishes shows the person. */
export type McpElicitation =
  | { kind: "form"; message: string; fields: McpElicitationField[] }
  | { kind: "url"; message: string; url: string };

export interface McpElicitationField {
  name: string;
  label: string;
  description?: string;
  type: "string" | "number" | "integer" | "boolean" | "choice" | "choices";
  required: boolean;
  options: Array<{ value: string; label: string }>;
  format?: "email" | "uri" | "date" | "date-time";
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  default?: string | number | boolean | string[];
}

export type McpElicitationValue = string | number | boolean | string[];

/** What Skishes sends back to the server. */
export type McpElicitationResult =
  | { action: "accept"; content?: Record<string, McpElicitationValue> }
  | { action: "decline" | "cancel" };

/** One answered question, as the question card returns it. */
export interface ElicitationAnswer {
  chosen: string[];
  text?: string;
  skipped: boolean;
}

const MAX_FIELDS = 8;
const MAX_OPTIONS = 12;
const MAX_MESSAGE = 600;
const MAX_TEXT = 300;

/** Reads `elicitation/create` parameters. It returns an error message for a request that Skishes cannot show. */
export function readElicitation(params: unknown): McpElicitation | { error: string } {
  if (!isObject(params)) return { error: "The request has no parameters." };
  const message = clip(typeof params.message === "string" ? params.message : "", MAX_MESSAGE);
  if (!message) return { error: "The request has no message." };
  if (params.mode === "url") {
    if (typeof params.url !== "string") return { error: "The request has no URL." };
    let url: URL;
    try {
      url = new URL(params.url);
    } catch {
      return { error: "The request's URL is invalid." };
    }
    if (url.protocol !== "https:" || url.username || url.password) return { error: "Skishes opens only HTTPS pages without credentials." };
    return { kind: "url", message, url: url.href };
  }
  if (params.mode !== undefined && params.mode !== "form") return { error: "The request uses an unknown mode." };
  const schema = params.requestedSchema;
  if (!isObject(schema) || schema.type !== "object" || !isObject(schema.properties)) return { error: "The request's form is invalid." };
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((name): name is string => typeof name === "string") : []);
  const entries = Object.entries(schema.properties);
  if (entries.length === 0) return { error: "The request's form has no fields." };
  if (entries.length > MAX_FIELDS) return { error: `Skishes shows forms with up to ${MAX_FIELDS} fields.` };
  const fields: McpElicitationField[] = [];
  for (const [name, raw] of entries) {
    const field = readField(name, raw, required.has(name));
    if ("error" in field) return field;
    fields.push(field);
  }
  return { kind: "form", message, fields };
}

function readField(name: string, raw: unknown, required: boolean): McpElicitationField | { error: string } {
  if (!isObject(raw)) return { error: `The field "${name}" is invalid.` };
  const label = clip(typeof raw.title === "string" && raw.title.trim() ? raw.title : name, 80);
  const description = typeof raw.description === "string" ? clip(raw.description, MAX_TEXT) : "";
  const base = { name, label, required, ...(description ? { description } : {}) };
  const number = (key: string) => typeof raw[key] === "number" && Number.isFinite(raw[key]) ? { [key]: raw[key] as number } : {};
  if (raw.type === "boolean") {
    return { ...base, type: "boolean", options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }],
      ...(typeof raw.default === "boolean" ? { default: raw.default } : {}) };
  }
  if (raw.type === "number" || raw.type === "integer") {
    return { ...base, type: raw.type, options: [], ...number("minimum"), ...number("maximum"),
      ...(typeof raw.default === "number" ? { default: raw.default } : {}) };
  }
  if (raw.type === "array") {
    const items = isObject(raw.items) ? raw.items : {};
    const options = readOptions(items.enum, items.anyOf ?? items.oneOf);
    if (!options) return { error: `The field "${name}" has no choices.` };
    return { ...base, type: "choices", options, ...(Array.isArray(raw.default) ? { default: raw.default.filter((value): value is string => typeof value === "string") } : {}) };
  }
  if (raw.type === "string") {
    const options = raw.enum !== undefined || raw.oneOf !== undefined ? readOptions(raw.enum, raw.oneOf, raw.enumNames) : [];
    if (!options) return { error: `The field "${name}" has invalid choices.` };
    const format = raw.format === "email" || raw.format === "uri" || raw.format === "date" || raw.format === "date-time" ? raw.format : undefined;
    return { ...base, type: options.length ? "choice" : "string", options, ...(format ? { format } : {}),
      ...number("minLength"), ...number("maxLength"), ...(typeof raw.default === "string" ? { default: raw.default } : {}) };
  }
  return { error: `The field "${name}" has a type that Skishes cannot show.` };
}

function readOptions(values: unknown, titled: unknown, names?: unknown): McpElicitationField["options"] | null {
  let options: McpElicitationField["options"] = [];
  if (Array.isArray(titled)) {
    options = titled.flatMap((entry) => isObject(entry) && typeof entry.const === "string"
      ? [{ value: entry.const, label: clip(typeof entry.title === "string" && entry.title.trim() ? entry.title : entry.const, 80) }] : []);
  } else if (Array.isArray(values)) {
    const labels = Array.isArray(names) ? names : [];
    options = values.flatMap((value, index) => typeof value === "string"
      ? [{ value, label: clip(typeof labels[index] === "string" && labels[index] ? labels[index] : value, 80) }] : []);
  }
  const unique = new Set(options.map(({ label }) => label));
  return options.length > 0 && options.length <= MAX_OPTIONS && unique.size === options.length ? options : null;
}

/** Turns a form into the questions that dock on the person's message box. */
export function elicitationQuestions(server: string, form: Extract<McpElicitation, { kind: "form" }>, problems: Record<string, string> = {}): QuestionItem[] {
  const fields = form.fields.filter((field) => Object.keys(problems).length === 0 || problems[field.name]);
  return fields.map((field, index) => {
    const ask = [field.description || field.label, hint(field)].filter(Boolean).join(" ");
    const lead = index === 0 ? `${server} asks: ${form.message}${fields.length === 1 && !field.description ? "" : ` · ${ask}`}` : ask;
    const problem = problems[field.name];
    return {
      id: field.name,
      header: clip(field.label, 24),
      question: clip(problem ? `${lead} (${problem})` : lead, MAX_TEXT),
      multiSelect: field.type === "choices",
      options: field.options.map(({ label }) => ({ label })),
    };
  });
}

function hint(field: McpElicitationField): string {
  const parts: string[] = [];
  if (field.format === "email") parts.push("an email address");
  if (field.format === "uri") parts.push("a web address");
  if (field.format === "date") parts.push("a date as YYYY-MM-DD");
  if (field.format === "date-time") parts.push("a date and time");
  if (field.type === "integer") parts.push("a whole number");
  if (field.type === "number") parts.push("a number");
  if (field.minimum !== undefined && field.maximum !== undefined) parts.push(`from ${field.minimum} to ${field.maximum}`);
  else if (field.minimum !== undefined) parts.push(`at least ${field.minimum}`);
  else if (field.maximum !== undefined) parts.push(`at most ${field.maximum}`);
  if (!field.required) parts.push("optional");
  return parts.length ? `(${parts.join(", ")})` : "";
}

/**
 * Checks the person's answers against the form. It returns the content to send, the fields
 * that need another answer, or a decline when the person skipped a required field.
 */
export function readElicitationAnswers(form: Extract<McpElicitation, { kind: "form" }>, answers: Record<string, ElicitationAnswer>,
  earlier: Record<string, McpElicitationValue> = {}):
  | { content: Record<string, McpElicitationValue> }
  | { problems: Record<string, string>; content: Record<string, McpElicitationValue> }
  | { declined: true } {
  const content: Record<string, McpElicitationValue> = { ...earlier };
  const problems: Record<string, string> = {};
  const asked = form.fields.filter((field) => answers[field.name] !== undefined);
  if (asked.length > 0 && asked.every((field) => answers[field.name]!.skipped)) return { declined: true };
  for (const field of asked) {
    const answer = answers[field.name]!;
    if (answer.skipped) {
      if (field.default !== undefined) content[field.name] = field.default;
      else if (field.required) return { declined: true };
      continue;
    }
    const value = readValue(field, answer);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) problems[field.name] = value.problem;
    else content[field.name] = value;
  }
  return Object.keys(problems).length ? { problems, content } : { content };
}

function readValue(field: McpElicitationField, answer: ElicitationAnswer): McpElicitationValue | { problem: string } {
  const text = answer.text?.trim() ?? "";
  const match = (word: string) => field.options.find(({ label, value }) =>
    label.toLowerCase() === word.toLowerCase() || value.toLowerCase() === word.toLowerCase());
  if (field.type === "boolean") {
    const chosen = answer.chosen[0] ?? text;
    if (/^(yes|y|true)$/iu.test(chosen)) return true;
    if (/^(no|n|false)$/iu.test(chosen)) return false;
    return { problem: "answer yes or no" };
  }
  if (field.type === "choice" || field.type === "choices") {
    const words = answer.chosen.length ? answer.chosen : field.type === "choices" ? text.split(",").map((word) => word.trim()).filter(Boolean) : [text];
    const values = words.map((word) => match(word)?.value);
    if (values.some((value) => value === undefined)) return { problem: "choose one of the options" };
    return field.type === "choice" ? values[0]! : values as string[];
  }
  if (field.type === "number" || field.type === "integer") {
    const value = Number(text);
    if (!text || !Number.isFinite(value)) return { problem: "enter a number" };
    if (field.type === "integer" && !Number.isInteger(value)) return { problem: "enter a whole number" };
    if (field.minimum !== undefined && value < field.minimum) return { problem: `enter at least ${field.minimum}` };
    if (field.maximum !== undefined && value > field.maximum) return { problem: `enter at most ${field.maximum}` };
    return value;
  }
  if (field.minLength !== undefined && text.length < field.minLength) return { problem: `enter at least ${field.minLength} characters` };
  if (field.maxLength !== undefined && text.length > field.maxLength) return { problem: `enter at most ${field.maxLength} characters` };
  if (field.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(text)) return { problem: "enter an email address" };
  if (field.format === "uri" && !URL.canParse(text)) return { problem: "enter a full web address" };
  if (field.format === "date" && !/^\d{4}-\d{2}-\d{2}$/u.test(text)) return { problem: "enter a date as YYYY-MM-DD" };
  if (field.format === "date-time" && Number.isNaN(Date.parse(text))) return { problem: "enter a date and time" };
  return text;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
