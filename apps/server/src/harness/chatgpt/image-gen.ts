import { VERSION } from "../../config.ts";
import { ChatGptAuth, ChatGptAuthError, type Credentials } from "./auth.ts";

// ChatGPT image generation via the Codex backend's native `images/generations` and
// `images/edits` endpoints, matching Hermes Agent's `openai-codex` image_gen plugin.
// Uses Skishes' existing ChatGPT subscription OAuth tokens — no OpenAI API key needed.
const DEFAULT_BASE_URL = "https://chatgpt.com/backend-api/codex";
const API_MODEL = "gpt-image-2";
const TIMEOUT_MS = 300_000;
const MAX_ERROR_BODY_CHARS = 500;
export const MAX_IMAGE_INPUT_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGE_REFERENCES = 16;

export const IMAGE_ASPECT_RATIOS = ["landscape", "square", "portrait"] as const;
export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number];
export const DEFAULT_IMAGE_ASPECT_RATIO: ImageAspectRatio = "landscape";

export const IMAGE_QUALITIES = ["low", "medium", "high"] as const;
export type ImageQuality = (typeof IMAGE_QUALITIES)[number];
export const DEFAULT_IMAGE_QUALITY: ImageQuality = "medium";

export const IMAGE_BACKGROUNDS = ["opaque", "transparent", "auto"] as const;
export type ImageBackground = (typeof IMAGE_BACKGROUNDS)[number];
export const DEFAULT_IMAGE_BACKGROUND: ImageBackground = "opaque";

const ASPECT_SIZES: Record<ImageAspectRatio, string> = {
  landscape: "1536x1024",
  square: "1024x1024",
  portrait: "1024x1536",
};

export interface ImageFormat {
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  ext: ".png" | ".jpg" | ".webp" | ".gif";
}

export class ChatGptImageGenError extends Error {}

export interface ChatGptImageGenOptions {
  auth: ChatGptAuth;
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface GenerateImageInput {
  prompt: string;
  aspectRatio?: ImageAspectRatio;
  quality?: ImageQuality;
  background?: ImageBackground;
  /** Canonical base64 `data:image/...` URLs for image-to-image editing. */
  inputImages?: readonly string[];
  signal?: AbortSignal;
}

export interface GenerateImageOutput {
  bytes: Uint8Array;
  mimeType: ImageFormat["mimeType"];
  ext: ImageFormat["ext"];
  model: string;
  aspectRatio: ImageAspectRatio;
  quality: ImageQuality;
  background: ImageBackground;
  modality: "text" | "image";
  requestedSize: string;
  pixelSize: string | null;
  reportedQuality: string | null;
  reportedSize: string | null;
  inputImageCount: number;
  requestId: string | null;
}

/** Identifies a supported raster image format from its magic bytes. */
export function sniffRasterImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes.byteLength < 8) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: ".png" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: ".jpg" };
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mimeType: "image/webp", ext: ".webp" };
  }
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { mimeType: "image/gif", ext: ".gif" };
  }
  return null;
}

/** Validates image bytes and encodes them as a canonical base64 data URL for `images/edits`. */
export function encodeInputImageDataUrl(bytes: Uint8Array, label: string): string {
  if (bytes.byteLength === 0) {
    throw new ChatGptImageGenError(`${label} is empty.`);
  }
  if (bytes.byteLength > MAX_IMAGE_INPUT_BYTES) {
    throw new ChatGptImageGenError(`${label} exceeds the 25 MB input image limit.`);
  }
  const format = sniffRasterImageFormat(bytes);
  if (!format) {
    throw new ChatGptImageGenError(`${label} must be a PNG, JPEG, WebP, or GIF image.`);
  }
  return `data:${format.mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
}

/** Validates a base64 `data:image/...` URL and normalizes it from its actual image bytes. */
export function normalizeDataImageUrl(value: string): string {
  const comma = value.indexOf(",");
  if (comma < 0) {
    throw new ChatGptImageGenError("The image data URL is missing a comma separator.");
  }
  const header = value.slice(0, comma).toLowerCase();
  if (!header.startsWith("data:image/") || !header.includes(";base64")) {
    throw new ChatGptImageGenError("Only base64 data:image URLs are supported as inline image inputs.");
  }
  const rawBase64 = value.slice(comma + 1).replace(/\s+/g, "");
  if (!rawBase64 || rawBase64.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(rawBase64)) {
    throw new ChatGptImageGenError("The image data URL is not valid base64.");
  }
  const bytes = new Uint8Array(Buffer.from(rawBase64, "base64"));
  return encodeInputImageDataUrl(bytes, "The image data URL");
}

/** Reads `"{width}x{height}"` from a PNG IHDR chunk, or returns null for other formats. */
export function pngPixelSize(bytes: Uint8Array): string | null {
  if (
    bytes.byteLength < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return width > 0 && height > 0 ? `${width}x${height}` : null;
}

export class ChatGptImageGen {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: ChatGptImageGenOptions) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  }

  /** Whether the host has a signed-in ChatGPT subscription available for image generation. */
  isAvailable(): boolean {
    return this.options.auth.signedIn();
  }

  async generate(input: GenerateImageInput): Promise<GenerateImageOutput> {
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new ChatGptImageGenError("Provide a non-empty prompt describing the image to generate or edit.");
    }
    if (!this.options.auth.signedIn()) {
      throw new ChatGptImageGenError(
        "Image generation requires a signed-in ChatGPT subscription. Sign in under Settings → Providers, or run `skishes login chatgpt`.",
      );
    }

    const aspectRatio = input.aspectRatio ?? DEFAULT_IMAGE_ASPECT_RATIO;
    const quality = input.quality ?? DEFAULT_IMAGE_QUALITY;
    const background = input.background ?? DEFAULT_IMAGE_BACKGROUND;
    const requestedSize = ASPECT_SIZES[aspectRatio];
    const inputImages = input.inputImages ?? [];
    if (inputImages.length > MAX_IMAGE_REFERENCES) {
      throw new ChatGptImageGenError(`Provide at most ${MAX_IMAGE_REFERENCES} source images.`);
    }

    const isEdit = inputImages.length > 0;
    const endpoint = isEdit ? "/images/edits" : "/images/generations";
    const body: Record<string, unknown> = {
      prompt,
      model: API_MODEL,
      n: 1,
      quality,
      size: requestedSize,
      background,
      ...(isEdit ? { images: inputImages.map((image_url) => ({ image_url })) } : {}),
    };

    const res = await this.call(endpoint, body, input.signal);
    if (!res.ok) {
      throw new ChatGptImageGenError(await describeFailure(res));
    }

    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      throw new ChatGptImageGenError("ChatGPT's image endpoint returned invalid JSON.");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new ChatGptImageGenError("ChatGPT's image endpoint returned an unexpected response.");
    }

    const record = payload as {
      data?: unknown;
      quality?: unknown;
      size?: unknown;
    };
    const first = Array.isArray(record.data) ? record.data[0] : null;
    const b64 =
      first && typeof first === "object" && !Array.isArray(first) && typeof (first as { b64_json?: unknown }).b64_json === "string"
        ? (first as { b64_json: string }).b64_json
        : "";
    if (!b64) {
      throw new ChatGptImageGenError("ChatGPT's image response contained no image data.");
    }

    const bytes = new Uint8Array(Buffer.from(b64, "base64"));
    if (bytes.byteLength === 0) {
      throw new ChatGptImageGenError("ChatGPT returned empty image data.");
    }
    const format = sniffRasterImageFormat(bytes);
    if (!format) {
      throw new ChatGptImageGenError("ChatGPT returned image data in an unsupported format.");
    }

    return {
      bytes,
      mimeType: format.mimeType,
      ext: format.ext,
      model: API_MODEL,
      aspectRatio,
      quality,
      background,
      modality: isEdit ? "image" : "text",
      requestedSize,
      pixelSize: pngPixelSize(bytes),
      reportedQuality: typeof record.quality === "string" ? record.quality : null,
      reportedSize: typeof record.size === "string" ? record.size : null,
      inputImageCount: inputImages.length,
      requestId: res.headers.get("x-codex-imagegen-request-id"),
    };
  }

  /** Sends one request, refreshing the token once if ChatGPT answers HTTP 401. */
  private async call(endpoint: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const turnId = crypto.randomUUID();
    const send = (credentials: Credentials) =>
      this.fetchImpl(`${this.baseUrl}${endpoint}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${credentials.accessToken}`,
          originator: "skishes",
          "user-agent": `Skishes/${VERSION}`,
          "content-type": "application/json",
          "x-codex-image-turn-id": turnId,
          ...(credentials.accountId ? { "ChatGPT-Account-ID": credentials.accountId } : {}),
          ...(credentials.residency ? { "x-openai-internal-codex-residency": credentials.residency } : {}),
        },
        body: JSON.stringify(body),
        signal: combinedSignal,
      });

    try {
      const res = await send(await this.options.auth.credentials());
      if (res.status !== 401) return res;
      void res.body?.cancel().catch(() => {});
      return await send(await this.options.auth.refresh());
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof ChatGptAuthError) throw new ChatGptImageGenError(error.message);
      if (timeout.aborted) {
        throw new ChatGptImageGenError(`ChatGPT image generation timed out after ${Math.round(this.timeoutMs / 1000)} seconds.`);
      }
      throw new ChatGptImageGenError(
        `ChatGPT image generation request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

async function describeFailure(res: Response): Promise<string> {
  const text = (await res.text().catch(() => "")).slice(0, MAX_ERROR_BODY_CHARS);
  let detail = text;
  try {
    const body = JSON.parse(text) as { detail?: unknown; error?: { message?: string } };
    if (typeof body.error?.message === "string" && body.error.message.trim()) {
      detail = body.error.message.trim();
    } else if (typeof body.detail === "string" && body.detail.trim()) {
      detail = body.detail.trim();
    }
  } catch {
    // Use the raw bounded body text.
  }
  detail = detail.slice(0, MAX_ERROR_BODY_CHARS).trim();
  if (res.status === 429) {
    return `ChatGPT's image usage limit is reached.${detail ? ` ${detail}` : ""}`;
  }
  return `ChatGPT image generation returned HTTP ${res.status}.${detail ? ` ${detail}` : ""}`;
}
