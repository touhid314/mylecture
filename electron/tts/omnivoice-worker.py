"""Persistent local OmniVoice worker. JSON lines on stdout, model logs on stderr."""
import contextlib
import json
import os
from pathlib import Path
import re
import sys

import numpy as np

SENTENCE_GAP = 0.3  # seconds of silence between sentences

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")


def emit(value):
    print(json.dumps(value), flush=True)


try:
    with contextlib.redirect_stdout(sys.stderr):
        import torch
        import soundfile as sf
        from omnivoice import OmniVoice
        device = "cuda:0" if torch.cuda.is_available() else "cpu"
        model = OmniVoice.from_pretrained(
            "k2-fsa/OmniVoice", device_map=device,
            dtype=torch.float16 if torch.cuda.is_available() else torch.float32,
        )
    emit({"type": "ready", "device": device})
except Exception as exc:
    emit({"type": "init-error", "message": str(exc)})
    sys.exit(1)

for line in sys.stdin:
    job = {}
    try:
        job = json.loads(line)
        if not re.fullmatch(r"[\w-]+", job["voice"]):
            raise ValueError("Invalid reference voice")
        # Bundled voices and the user's own voices live in separate folders.
        roots = [Path(p) for p in os.environ["ML_OMNIVOICE_VOICES"].split(os.pathsep) if p]
        folder = next((r / job["voice"] for r in roots if (r / job["voice"] / "reference.wav").exists()), None)
        if folder is None:
            raise ValueError("Reference voice not found: " + job["voice"])
        audio = folder / "reference.wav"
        ref_text = (folder / "transcript.txt").read_text(encoding="utf-8").strip()
        text = job["text"]
        language = "Bengali" if re.search(r"[\u0980-\u09ff]", text) else "English"
        # OmniVoice sizes each clip from a character count in which a full stop
        # weighs half a letter, so multi-sentence text runs together with no
        # stops. Voice each sentence on its own (one batch) and join with a pause.
        sentences = [s for s in re.split(r"(?<=[.?!\u0964])\s+", text.strip()) if s]
        with contextlib.redirect_stdout(sys.stderr):
            samples = model.generate(text=sentences, language=language, speed=job["speed"],
                                     ref_audio=str(audio), ref_text=ref_text)
            gap = np.zeros(int(24000 * SENTENCE_GAP / job["speed"]), dtype=np.float32)
            parts = []
            for clip in samples:
                parts += [np.asarray(clip, dtype=np.float32).reshape(-1), gap]
            sf.write(job["file"], np.concatenate(parts[:-1]), 24000, subtype="PCM_16")
        emit({"type": "done", "id": job["id"]})
    except Exception as exc:
        emit({"type": "error", "id": job.get("id"), "message": str(exc)})
