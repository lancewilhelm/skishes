# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["sherpa-onnx==2.0.3", "numpy==2.5.5", "pocket-tts==4.0.1", "torch==2.15.0"]
# ///

from pathlib import Path
import runpy

runpy.run_path(str(Path(__file__).with_name("local-voice.py")), run_name="__main__")
