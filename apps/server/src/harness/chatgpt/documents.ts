import type { TurnRequest } from "../types.ts";
import type { InputFile } from "./model-codec.ts";

const PDF_MIME_TYPE = "application/pdf";
/** Every PDF starts with these bytes. A provider rejects the whole request for a file that does not. */
const PDF_MAGIC = "%PDF-";
const MAX_DOCUMENTS = 4;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_DOCUMENT_BYTES = 20 * 1024 * 1024;
/** Anthropic refuses a request over 32 MB. Images and PDFs share this much of it, as base64. */
const MAX_ENCODED_ATTACHMENTS = 28 * 1024 * 1024;
export const OMITTED_DOCUMENT_NOTE = "[A PDF attachment was omitted from this request. Use the copy in your workspace to read it.]";
const REMOVED_DOCUMENT_NOTE = "[Skishes: an attached PDF was removed because the model could not take it. Use the copy in your workspace to read it.]";

/** The largest PDF that a provider gets, and the most that all PDFs in one request may add up to. */
export interface DocumentLimits {
  maxBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_DOCUMENT_LIMITS: DocumentLimits = { maxBytes: MAX_DOCUMENT_BYTES, maxTotalBytes: MAX_TOTAL_DOCUMENT_BYTES };
/** Claude Code takes the whole conversation in a file of at most 2 MiB, and base64 adds a third to a PDF's size. */
export const CLAUDE_SUBSCRIPTION_DOCUMENT_LIMITS: DocumentLimits = { maxBytes: 1_200_000, maxTotalBytes: 1_400_000 };

interface PreparedDocument {
  filename: string;
  base64: string;
  size: number;
}

/** The PDFs that a turn has already read, by attachment, so that each request does not repeat the work. */
export type PreparedDocuments = Map<string, PreparedDocument | null>;

type DocumentReference = { type: "skishes_document"; attachmentId: string };

/** Whether a model can take an upload of this type as a document. */
export function isModelDocument(mimeType: string): boolean {
  return mimeType === PDF_MIME_TYPE;
}

export function documentReference(attachmentId: string): DocumentReference {
  return { type: "skishes_document", attachmentId };
}

/** Whether a resolved request carries the data of a PDF. */
export function hasDocuments(items: readonly unknown[]): boolean {
  return items.some((item) => isUserMessage(item) && item.content.some(isInputFile));
}

export function stripDocumentReferences<T>(items: readonly T[]): { items: T[]; removed: number } {
  let removed = 0;
  const next = items.map((item) => {
    if (!isUserMessage(item)) return item;
    let changed = false;
    const content = item.content.map((part) => {
      if (!isDocumentReference(part) && !isInputFile(part)) return part;
      changed = true;
      removed++;
      return { type: "input_text", text: REMOVED_DOCUMENT_NOTE };
    });
    return changed ? ({ ...item, content } as T) : item;
  });
  return { items: next, removed };
}

/**
 * Resolve host-owned PDFs at the provider boundary. SQLite keeps only the IDs. Images have to be
 * resolved first, because PDFs get the room that the images leave.
 */
export async function inputWithDocuments(
  items: readonly unknown[],
  documents: TurnRequest["documents"],
  limits: DocumentLimits,
  prepared: PreparedDocuments,
): Promise<unknown[]> {
  const input = [...items];
  let remainingBytes = Math.min(limits.maxTotalBytes, Math.floor((MAX_ENCODED_ATTACHMENTS - encodedImageLength(items)) * 3 / 4));
  let remainingDocuments = MAX_DOCUMENTS;
  for (let i = input.length - 1; i >= 0; i--) {
    const item = input[i];
    if (!isUserMessage(item) || !item.content.some(isDocumentReference)) continue;
    const content = [...item.content];
    // Give the newest uploads priority when replaying a conversation with many PDFs.
    for (let index = content.length - 1; index >= 0; index--) {
      const part = content[index];
      if (!isDocumentReference(part)) continue;
      content[index] = { type: "input_text", text: OMITTED_DOCUMENT_NOTE };
      if (!documents || remainingDocuments === 0) continue;
      let document = prepared.get(part.attachmentId);
      if (document === undefined) {
        const attachment = documents.file(part.attachmentId);
        document = attachment ? await prepareDocument(attachment, limits) : null;
        prepared.set(part.attachmentId, document);
      }
      if (!document || document.size > remainingBytes) continue;
      remainingDocuments--;
      remainingBytes -= document.size;
      content[index] = {
        type: "input_file",
        filename: document.filename,
        file_data: `data:${PDF_MIME_TYPE};base64,${document.base64}`,
      } satisfies InputFile;
    }
    input[i] = { ...item, content };
  }
  return input;
}

/** A PDF as a provider gets it, or null for a file that is missing, too large, or not a PDF. */
async function prepareDocument(attachment: { path: string; name: string }, limits: DocumentLimits): Promise<PreparedDocument | null> {
  try {
    const file = Bun.file(attachment.path);
    // Check the size and the first bytes before the whole file fills memory.
    if (file.size > limits.maxBytes || await file.slice(0, PDF_MAGIC.length).text() !== PDF_MAGIC) return null;
    const bytes = await file.bytes();
    return { filename: attachment.name, base64: Buffer.from(bytes).toString("base64"), size: bytes.byteLength };
  } catch {
    return null;
  }
}

function encodedImageLength(items: readonly unknown[]): number {
  let length = 0;
  for (const item of items) {
    if (!isUserMessage(item)) continue;
    for (const part of item.content) {
      if (isPart(part) && part.type === "input_image" && typeof part.image_url === "string") length += part.image_url.length;
    }
  }
  return length;
}

function isPart(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isUserMessage(value: unknown): value is { role: "user"; content: unknown[] } {
  return isPart(value) && value.role === "user" && Array.isArray(value.content);
}

function isDocumentReference(value: unknown): value is DocumentReference {
  return isPart(value) && value.type === "skishes_document" && typeof value.attachmentId === "string";
}

function isInputFile(value: unknown): boolean {
  return isPart(value) && value.type === "input_file";
}
