import captureSource from "../../web/src/voice-capture.worklet.js" with { type: "text" };
import type { UserPreferences } from "@staf/protocol";
import { ChatError } from "./chat.ts";

type Operation = "health" | "transcribe" | "speak";
const NO_STORE = { "cache-control": "no-store" };
const WORKER_MISSING = "The local speech process is unavailable. Start it on the Staf host.";
const MAX_AUDIO_BYTES = 20 * 16_000 * 2;
const MAX_SPEECH_BYTES = 3_000;

export function voiceCapture(): Response {
  return new Response(captureSource, { headers: { ...NO_STORE, "content-type": "text/javascript" } });
}

export async function localVoice(
  req: Request,
  operation: Operation,
  preferences: Pick<UserPreferences, "localVoice" | "localSpeechVoice">,
): Promise<Response> {
  if (!preferences.localVoice) throw new ChatError(403, "Enable Local voice calls in Settings → Labs.");
  const port = Number(process.env.STAF_VOICE_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ChatError(503, "Local speech is not set up on the Staf host.");
  }

  let body: ArrayBuffer | undefined;
  if (operation !== "health") {
    const mediaType = operation === "transcribe" ? "application/octet-stream" : "text/plain";
    if (req.headers.get("content-type") !== mediaType) throw new ChatError(415, "Unsupported voice data.");
    body = await readBounded(req, operation === "transcribe" ? MAX_AUDIO_BYTES : MAX_SPEECH_BYTES);
    if (!body.byteLength || (operation === "transcribe" && body.byteLength % 2)) {
      throw new ChatError(400, "Invalid voice data.");
    }
  }

  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/${operation}`, {
      method: operation === "health" ? "GET" : "POST",
      headers: {
        "x-staf-voice-worker": "1",
        ...(operation === "speak" ? { "x-staf-speech-voice": preferences.localSpeechVoice } : {}),
      },
      body,
      redirect: "error",
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(operation === "health" ? 1500 : 30_000)]),
    });
  } catch {
    throw new ChatError(503, WORKER_MISSING);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new ChatError(503, WORKER_MISSING);
  }
  if (operation === "health") return new Response(null, { status: 204, headers: NO_STORE });
  if (operation === "speak") {
    if (response.headers.get("content-type") !== "audio/wav") {
      await response.body?.cancel();
      throw new ChatError(502, "The local speech process did not return audio.");
    }
    return new Response(response.body, { headers: { ...NO_STORE, "content-type": "audio/wav" } });
  }
  const transcript: unknown = await response.json().catch(() => null);
  if (!transcript || typeof transcript !== "object" || !("text" in transcript) || typeof transcript.text !== "string") {
    throw new ChatError(502, "The local speech process did not return a transcript.");
  }
  return Response.json({ text: transcript.text }, { headers: NO_STORE });
}

async function readBounded(req: Request, limit: number): Promise<ArrayBuffer> {
  if (Number(req.headers.get("content-length")) > limit) throw new ChatError(413, "Voice input is too long.");
  if (!req.body) throw new ChatError(400, "Send voice data.");
  const reader = req.body.getReader();
  const data = new Uint8Array(limit);
  let offset = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (offset + chunk.value.byteLength > limit) {
        await reader.cancel();
        throw new ChatError(413, "Voice input is too long.");
      }
      data.set(chunk.value, offset);
      offset += chunk.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return data.buffer.slice(0, offset);
}
