# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["sherpa-onnx==2.0.3", "numpy==2.5.5", "pocket-tts==4.0.1", "torch==2.15.0"]
#
# [tool.uv.sources]
# torch = [{ index = "pytorch-cpu", marker = "sys_platform == 'linux'" }]
#
# [[tool.uv.index]]
# name = "pytorch-cpu"
# url = "https://download.pytorch.org/whl/cpu"
# explicit = true
# ///
"""Optional localhost speech process for Skishes Labs."""

import argparse
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import shutil
import sys
from threading import Lock, Thread
from urllib.request import urlopen
import wave

import numpy as np
import sherpa_onnx


SAMPLE_RATE = 16_000
PARAKEET = "parakeet-tdt-0.6b-v3-int8"
POCKET_LANGUAGE = "english_2026-10"
# Pocket TTS's English preset voices. Keep this list in step with LOCAL_SPEECH_VOICES.
POCKET_VOICES = (
    "alba", "anna", "azelma", "bill_boerst", "caro_davy", "charles", "cosette", "eponine", "eve", "fantine", "george",
    "jane", "javert", "jean", "marius", "mary", "michael", "paul", "peter_yearsley", "stuart_bell", "vera",
)
PARAKEET_FILES = ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt")
PARAKEET_SOURCE = (
    "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
    "/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8"
)
POCKET_VOICE_SOURCE = (
    "https://huggingface.co/kyutai/pocket-tts-without-voice-cloning"
    f"/resolve/0fc18535ef60b43603130f82832a2b6dbbe6b04b/languages/{POCKET_LANGUAGE}/embeddings"
)


def download(url, target):
    if target.is_file():
        return
    partial = target.with_suffix(target.suffix + ".download")
    print(f"Downloading {target.name}", flush=True)
    try:
        with urlopen(url, timeout=60) as response, partial.open("wb") as output:
            shutil.copyfileobj(response, output)
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)


def download_models(cache):
    parakeet = cache / PARAKEET
    parakeet.mkdir(parents=True, exist_ok=True)
    for name in PARAKEET_FILES:
        download(f"{PARAKEET_SOURCE}/{name}", parakeet / name)
    pocket = cache / "pocket-tts"
    pocket.mkdir(parents=True, exist_ok=True)
    for voice in POCKET_VOICES:
        name = f"{voice}.safetensors"
        download(f"{POCKET_VOICE_SOURCE}/{name}", pocket / name)
    load_pocket(offline=False)


def load_pocket(offline):
    # The setup command warms the Hugging Face cache. Calls only use cached weights.
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ["HF_HUB_DISABLE_IMPLICIT_TOKEN"] = "1"
    if offline:
        os.environ["HF_HUB_OFFLINE"] = "1"
    import torch
    from pocket_tts import TTSModel

    torch.set_num_threads(2)
    return TTSModel.load_model(language=POCKET_LANGUAGE)


class Speech:
    def __init__(self, cache, device):
        encoder, decoder, joiner, tokens = (str(cache / PARAKEET / name) for name in PARAKEET_FILES)
        pocket = cache / "pocket-tts"
        required = [Path(path) for path in (encoder, decoder, joiner, tokens)]
        required += [pocket / f"{voice}.safetensors" for voice in POCKET_VOICES]
        if not all(path.exists() for path in required):
            raise SystemExit("Speech models are missing. Run this script with --download first.")
        self.recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=encoder,
            decoder=decoder,
            joiner=joiner,
            tokens=tokens,
            model_type="nemo_transducer",
            num_threads=4,
        )
        self.synthesizer = load_pocket(offline=True)
        if device == "cuda":
            import torch

            if not torch.cuda.is_available():
                raise SystemExit("PyTorch could not find a usable NVIDIA GPU.")
            self.synthesizer.to("cuda")
        # Each voice loads on first use, so the worker starts quickly and keeps only the voices that people chose.
        self.pocket = pocket
        self.voices = {}
        self.recognizer_lock = Lock()
        self.synthesizer_lock = Lock()

    def transcribe(self, body):
        samples = np.frombuffer(body, dtype="<i2").astype(np.float32) / 32768
        with self.recognizer_lock:
            stream = self.recognizer.create_stream()
            stream.accept_waveform(SAMPLE_RATE, samples)
            self.recognizer.decode_stream(stream)
            return json.dumps({"text": stream.result.text.strip()}).encode()

    def speak(self, body, voice):
        with self.synthesizer_lock:
            state = self.voices.get(voice)
            if state is None:
                state = self.synthesizer.get_state_for_audio_prompt(self.pocket / f"{voice}.safetensors")
                self.voices[voice] = state
            samples = self.synthesizer.generate_audio(state, body.decode().strip()).detach().cpu().numpy()
        if not samples.size:
            raise ValueError("Speech model produced no audio")
        pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
        output = io.BytesIO()
        with wave.open(output, "wb") as wav:
            wav.setparams((1, 2, self.synthesizer.sample_rate, 0, "NONE", "not compressed"))
            wav.writeframes(pcm.tobytes())
        return output.getvalue()


def check_models(speech):
    with wave.open(io.BytesIO(speech.speak(b"The sky is blue.", "alba"))) as wav:
        rate = wav.getframerate()
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")
    resampled = np.interp(np.arange(0, len(samples), rate / SAMPLE_RATE), np.arange(len(samples)), samples)
    transcript = json.loads(speech.transcribe(resampled.astype("<i2").tobytes()))["text"].lower()
    if "sky" not in transcript or "blue" not in transcript:
        raise SystemExit("Parakeet could not transcribe the Pocket TTS check phrase.")


def serve(port, speech, token, ready_file):
    class Request(BaseHTTPRequestHandler):
        def allowed(self):
            supplied = self.headers.get("X-Skishes-Voice-Worker", "").encode("latin-1")
            if compare_digest(supplied, token) and "Origin" not in self.headers:
                return True
            self.send_error(403)
            return False

        def do_GET(self):
            if self.allowed():
                if self.path == "/health":
                    self.send_response(204)
                    self.end_headers()
                else:
                    self.send_error(404)

        def do_POST(self):
            if not self.allowed():
                return
            voice = self.headers.get("X-Skishes-Speech-Voice", "alba")
            if self.path == "/transcribe":
                media_type, limit = "application/json", 20 * SAMPLE_RATE * 2
            elif self.path == "/speak":
                if voice not in POCKET_VOICES:
                    return self.send_error(400, "Unknown local speech voice")
                media_type, limit = "audio/wav", 3000
            else:
                return self.send_error(404)
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= limit or (self.path == "/transcribe" and length % 2):
                    return self.send_error(400)
                self.connection.settimeout(5)
                body = self.rfile.read(length)
                if len(body) != length:
                    return self.send_error(400)
                result = speech.transcribe(body) if self.path == "/transcribe" else speech.speak(body, voice)
            except (ValueError, TimeoutError, RuntimeError):
                return self.send_error(422, "Speech processing failed")
            try:
                self.send_response(200)
                self.send_header("Content-Type", media_type)
                self.send_header("Content-Length", str(len(result)))
                self.end_headers()
                self.wfile.write(result)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", port), Request) as server:
        if ready_file:
            ready_file.write_text(str(server.server_port), encoding="ascii")
        else:
            print(f"Local speech is ready at 127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()


def stop_when_parent_exits():
    sys.stdin.buffer.read(1)
    os._exit(0)


def main():
    default_cache = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "skishes-voice"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", type=Path, default=default_cache)
    parser.add_argument("--port", type=int, default=8763)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--download", action="store_true")
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--ready-file", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.download:
        download_models(args.models)
    elif args.check:
        check_models(Speech(args.models, args.device))
        print(f"Local speech passed the check with {args.device.upper()} playback.", flush=True)
    else:
        token = os.environ["SKISHES_SPEECH_TOKEN"].encode() if args.ready_file else b"1"
        if args.ready_file:
            Thread(target=stop_when_parent_exits, daemon=True).start()
        serve(args.port, Speech(args.models, args.device), token, args.ready_file)


if __name__ == "__main__":
    main()
