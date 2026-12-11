import type { TurnRequest } from "../types.ts";

const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const REMOVED_IMAGE_NOTE = "[Skishes: an attached image was removed because the model rejected it.]";

type ImageReference = { type: "skishes_image"; attachmentId: string };

export function imageReference(attachmentId: string): ImageReference {
  return { type: "skishes_image", attachmentId };
}

export function stripImageReferences<T>(items: readonly T[]): { items: T[]; removed: number } {
  let removed = 0;
  const next = items.map((item) => {
    if (!isUserMessage(item)) return item;
    let changed = false;
    const content = item.content.map((part) => {
      if (!isImageReference(part) && !isInputImage(part)) return part;
      changed = true;
      removed++;
      return { type: "input_text", text: REMOVED_IMAGE_NOTE };
    });
    return changed ? ({ ...item, content } as T) : item;
  });
  return { items: next, removed };
}

/** Resolve host-owned uploads at the provider boundary. SQLite keeps only the IDs. */
export async function inputWithImages(items: readonly unknown[], images: TurnRequest["images"]): Promise<unknown[]> {
  const input = [...items];
  let remainingBytes = MAX_IMAGE_BYTES;
  let remainingImages = MAX_IMAGES;
  for (let i = input.length - 1; i >= 0; i--) {
    const item = input[i];
    if (!isUserMessage(item) || !item.content.some(isImageReference)) continue;
    const content = [...item.content];
    // Give the newest uploads priority when replaying a conversation with many images.
    for (let index = content.length - 1; index >= 0; index--) {
      const part = content[index];
      if (!isImageReference(part)) continue;
      content[index] = { type: "input_text", text: "[An image attachment was omitted from this request.]" };
      if (!images || remainingImages === 0 || remainingBytes === 0) continue;
      const attachment = images.file(part.attachmentId);
      if (!attachment) continue;
      const file = Bun.file(attachment.path);
      if (file.size === 0 || file.size > remainingBytes) continue;
      const bytes = await file.arrayBuffer().catch(() => null);
      if (!bytes || bytes.byteLength === 0 || bytes.byteLength > remainingBytes) continue;
      remainingImages--;
      remainingBytes -= bytes.byteLength;
      content[index] = {
        type: "input_image",
        image_url: `data:${attachment.mimeType};base64,${Buffer.from(bytes).toString("base64")}`,
        detail: "auto",
      };
    }
    input[i] = { ...item, content };
  }
  return input;
}

function isUserMessage(value: unknown): value is { role: "user"; content: unknown[] } {
  return value !== null && typeof value === "object" && "role" in value && value.role === "user"
    && "content" in value && Array.isArray(value.content);
}

function isImageReference(value: unknown): value is ImageReference {
  // Sessions saved before Staf became Skishes call the reference staf_image.
  return value !== null && typeof value === "object" && "type" in value && (value.type === "skishes_image" || value.type === "staf_image")
    && "attachmentId" in value && typeof value.attachmentId === "string";
}

function isInputImage(value: unknown): boolean {
  return value !== null && typeof value === "object" && "type" in value && value.type === "input_image";
}
