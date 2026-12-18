import captureSource from "../../web/src/voice-capture.worklet.js" with { type: "text" };
import { DEFAULT_SPEECH_VOICE, isLocalSpeechVoice, speechEngine, type UserPreferences } from "@skishes/protocol";
import { ChatError } from "./chat.ts";
import type { SpeechWorker } from "./speech-setup.ts";
import { spellOut } from "./spell-out.ts";

type Operation = "health" | "transcribe" | "speak";
const NO_STORE = { "cache-control": "no-store" };
const WORKER_MISSING = "The local speech process is unavailable. Start it on the Skishes host.";
const MAX_AUDIO_BYTES = 20 * 16_000 * 2;
const MAX_SPEECH_BYTES = 3_000;

export function voiceCapture(): Response {
  return new Response(captureSource, { headers: { ...NO_STORE, "content-type": "text/javascript" } });
}

export async function localVoice(
  req: Request,
  operation: Operation,
  preferences: Pick<UserPreferences, "localVoice">,
  worker: SpeechWorker,
): Promise<Response> {
  if (!preferences.localVoice) throw new ChatError(403, "Enable Local voice calls in Settings → Labs.");

  let body: ArrayBuffer | undefined;
  if (operation !== "health") {
    const mediaType = operation === "transcribe" ? "application/octet-stream" : "text/plain";
    if (req.headers.get("content-type") !== mediaType) throw new ChatError(415, "Unsupported voice data.");
    body = await readBounded(req, operation === "transcribe" ? MAX_AUDIO_BYTES : MAX_SPEECH_BYTES);
    if (!body.byteLength || (operation === "transcribe" && body.byteLength % 2)) {
      throw new ChatError(400, "Invalid voice data.");
    }
  }

  // The web app names the voice of the agent on the call, or the voice that the person previews.
  const requested = new URL(req.url).searchParams.get("voice");
  if (requested !== null && !isLocalSpeechVoice(requested)) throw new ChatError(400, "Unknown local speech voice.");

  const endpoint = await worker.endpoint(requested ?? DEFAULT_SPEECH_VOICE);
  // Caramel garbles digits and symbols, so it gets them as words.
  const input = body && operation === "speak" && speechEngine(endpoint.voice) === "caramel"
    ? spellOut(new TextDecoder().decode(body))
    : body;
  let response: Response;
  try {
    response = await fetch(`${endpoint.url}/${operation}`, {
      method: operation === "health" ? "GET" : "POST",
      headers: {
        "x-skishes-voice-worker": endpoint.token,
        ...(operation === "speak" ? { "x-skishes-speech-voice": endpoint.voice } : {}),
      },
      body: input,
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
