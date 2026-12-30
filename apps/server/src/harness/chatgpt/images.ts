import type { TurnRequest } from "../types.ts";

const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** An image with more pixels than this is not decoded, because its pixels fill the host's memory. */
const MAX_IMAGE_PIXELS = 64_000_000;
/** No provider needs a longer side than this, and Anthropic rejects one. */
const MAX_SENT_EDGE = 8_000;
export const OMITTED_IMAGE_NOTE = "[An image attachment was omitted from this request.]";
const REMOVED_IMAGE_NOTE = "[Skishes: an attached image was removed because the model rejected it.]";

/** The largest image file that a provider gets as it is, and the longest side of a smaller copy. */
export interface ImageLimits {
  maxBytes: number;
  copyEdge: number;
}

export const DEFAULT_IMAGE_LIMITS: ImageLimits = { maxBytes: 5 * 1024 * 1024, copyEdge: 4_096 };
/** Anthropic scales larger images down to 2,576 pixels itself, so a copy of that size loses nothing. */
export const ANTHROPIC_IMAGE_LIMITS: ImageLimits = { maxBytes: 5 * 1024 * 1024, copyEdge: 2_576 };
/** Claude Code takes the whole conversation in a file of at most 2 MiB, so each image has to be small. */
export const CLAUDE_SUBSCRIPTION_IMAGE_LIMITS: ImageLimits = { maxBytes: 350_000, copyEdge: 2_576 };

/** The share of `copyEdge` and the WebP quality of each try, until a copy is small enough. */
const COPY_STEPS = [[1, 85], [1, 70], [0.7, 70], [0.5, 70], [0.3, 70]] as const;

interface PreparedImage {
  mimeType: string;
  base64: string;
  size: number;
}

/** The images that a turn has already prepared, by attachment, so that each request does not repeat the work. */
export type PreparedImages = Map<string, PreparedImage | null>;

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
export async function inputWithImages(
  items: readonly unknown[],
  images: TurnRequest["images"],
  limits: ImageLimits,
  prepared: PreparedImages,
): Promise<unknown[]> {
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
      content[index] = { type: "input_text", text: OMITTED_IMAGE_NOTE };
      if (!images || remainingImages === 0) continue;
      let image = prepared.get(part.attachmentId);
      if (image === undefined) {
        const attachment = images.file(part.attachmentId);
        image = attachment ? await prepareImage(attachment, limits) : null;
        prepared.set(part.attachmentId, image);
      }
      if (!image || image.size > remainingBytes) continue;
      remainingImages--;
      remainingBytes -= image.size;
      content[index] = {
        type: "input_image",
        image_url: `data:${image.mimeType};base64,${image.base64}`,
        detail: "auto",
      };
    }
    input[i] = { ...item, content };
  }
  return input;
}

/**
 * An image as a provider gets it: the original when it is small enough, or else a smaller WebP copy,
 * which keeps transparency. Returns null for a file that is missing or that cannot be made small enough.
 */
async function prepareImage(attachment: { path: string; mimeType: string }, limits: ImageLimits): Promise<PreparedImage | null> {
  const original = await Bun.file(attachment.path).bytes().catch(() => null);
  if (!original?.byteLength) return null;
  const prepare = (mimeType: string, bytes: Uint8Array): PreparedImage =>
    ({ mimeType, base64: Buffer.from(bytes).toString("base64"), size: bytes.byteLength });
  const fits = original.byteLength <= limits.maxBytes;
  try {
    const { width, height } = await new Bun.Image(original, { maxPixels: MAX_IMAGE_PIXELS }).metadata();
    if (fits && Math.max(width, height) <= MAX_SENT_EDGE) return prepare(attachment.mimeType, original);
    for (const [scale, quality] of COPY_STEPS) {
      const edge = Math.round(limits.copyEdge * scale);
      const copy = await new Bun.Image(original, { maxPixels: MAX_IMAGE_PIXELS })
        .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
        .webp({ quality })
        .bytes();
      if (copy.byteLength <= limits.maxBytes) return prepare("image/webp", copy);
    }
    return null;
  } catch {
    // Bun cannot read the file. The provider may still read a small one, and the loop removes a rejected image.
    return fits ? prepare(attachment.mimeType, original) : null;
  }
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
