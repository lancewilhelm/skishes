# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = [
#   "sherpa-onnx==2.0.3", "numpy==2.2.6", "scipy==1.15.3", "soundfile==0.13.1", "pyloudnorm==0.2.0", "tokenizers==0.22.2",
#   "mlx==0.32.5; sys_platform == 'darwin'",
#   "mlx[cuda12]==0.32.5; sys_platform == 'linux'",
#   "nvidia-cuda-runtime-cu12>=12.9,<12.10; sys_platform == 'linux'",
# ]
# ///
"""Caramel-2 playback for the localhost speech process. It shares the rest of local-voice.py.

Caramel-2 comes from Cloudy (https://cloudy.so) under the Apache License 2.0. Setup downloads its
code, weights, license, and notice from a fixed revision, and checks each file's SHA-256.
"""

import importlib.util
from itertools import islice
import os
from pathlib import Path
import re
import runpy
import sys

SOURCE = "https://huggingface.co/naklecha/caramel-2/resolve/c9d3330b16626cbbf49339387c67386326aed792"
FILES = {
    "caramel.py": "d9950fcaf615df64dcf381fb87fc3a3ec9d662c6e0141121a87ee43009bae47b",
    "config.json": "8e1d5c0363d9cc824d7ac4030c7e67234c4a518566d9ad15b9275b634d2b937e",
    "tokenizer.json": "f8984687e4a92a3503d521396d454b7d68e9fdaab2a0288eb3536c7c1aa4bc20",
    "model.safetensors": "8b450164f911c252e4bf3c6814acc4baf7c1c77d9c991fa0c129da07a87ff08a",
    "vocoder.safetensors": "ca9f684d651c06ce388a091300afac81675102c10a11b39f4454adc721fe1e73",
    "voices.safetensors": "d7d9b56e15e1a2be6a4200cfae415a86f3c91ef6122a85a1a35ff747dd6f76f1",
    "LICENSE": "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    "NOTICE": "fbcaaf333db910e44f017df16ef68cc35e75f0e822a4a09b4f06dd9e67404ce1",
}
SPEAKERS = ("female", "male")
PATCH_SECONDS = 0.16
SEEDS = (697, 698, 699)
TONES = ("normal", "thinking", "happy", "excited", "serious")

shared = runpy.run_path(str(Path(__file__).with_name("local-voice.py")))


class Caramel:
    devices = ("metal", "cuda")
    sample_rate = 48_000
    # Keep this list in step with SPEECH_VOICES.caramel.
    voices = tuple(f"caramel_{speaker}_{tone}" for speaker in SPEAKERS for tone in TONES)

    @staticmethod
    def download(cache):
        folder = cache / "caramel-2"
        folder.mkdir(parents=True, exist_ok=True)
        for name, digest in FILES.items():
            shared["download"](f"{SOURCE}/{name}", folder / name, digest)

    def __init__(self, cache, device):
        folder = cache / "caramel-2"
        shared["require"](folder / name for name in FILES)
        if device == "cuda":
            # MLX compiles GPU code the first time it runs, which takes most of a minute, and needs the CUDA headers.
            [nvidia] = importlib.util.find_spec("nvidia").submodule_search_locations
            os.environ["CUDA_HOME"] = str(Path(nvidia) / "cuda_runtime")
            os.environ["MLX_PTX_CACHE_DIR"] = str(folder / "kernels")
        sys.path.insert(0, str(folder))
        import caramel
        import mlx.core as mx

        if mx.default_device() != mx.Device(mx.gpu):
            raise SystemExit("MLX could not find a usable GPU.")
        self.caramel = caramel
        self.concatenate = mx.concatenate
        self.model = caramel.CaramelEngine(folder)
        # A Mac makes audio more slowly, so it uses the step count that Caramel uses for live audio.
        self.steps = 16 if device == "cuda" else 7
        # The first clip prepares the model, so make it before a person waits for one.
        self.speak("Ready.", self.voices[0])

    def speak(self, text, voice):
        _, speaker, tone = voice.split("_")
        # Now and then a take drones on before or after its words. Stop one that runs far too long, and try another seed.
        limit = int((2 + 0.7 * len(re.findall(r"\w+", text))) / PATCH_SECONDS)
        for seed in SEEDS:
            take = self.model._patches(text, f"caramel-2-{speaker}", seed, self.steps, tone, "cosine125_180")
            patches = list(islice(take, limit))
            if len(patches) < limit:
                break
        audio = self.model.vocoder.decode(self.concatenate(patches, axis=1))
        return self.caramel._master_audio(audio)


if __name__ == "__main__":
    shared["main"](Caramel)
