"""Time text-to-speech on voice-server and save what it says.

Usage: uv run --env-file .env tools/ping_tts.py [parallel] [rounds]
  parallel: requests at the same time, like several interviews (default 1)
"""

import os
import statistics
import sys
import time
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from openai import OpenAI

SENTENCES = [
    "Okay.",
    "Interesting, but what did you do yourself?",
    "Can you put a number on that improvement?",
    "Tell me about a time you disagreed with your manager.",
    "Walk me through how you would value a company with negative earnings.",
]
parallel = int(sys.argv[1]) if len(sys.argv) > 1 else 1
rounds = int(sys.argv[2]) if len(sys.argv) > 2 else 5
out_dir = Path("data/private/tts_out")
out_dir.mkdir(parents=True, exist_ok=True)
client = OpenAI(base_url=os.environ["VOICE_BASE_URL"], api_key=os.environ["VOICE_API_KEY"])


def one(i: int) -> tuple[float, float, float]:
    """Returns (seconds to first audio, total seconds, seconds of speech)."""
    start, first, audio = time.perf_counter(), None, b""
    with client.audio.speech.with_streaming_response.create(
        model="pocket", voice="interviewer", input=SENTENCES[i % len(SENTENCES)],
        response_format="pcm",
    ) as response:
        for chunk in response.iter_bytes():
            if first is None:
                first = time.perf_counter() - start
            audio += chunk
    total = time.perf_counter() - start
    with wave.open(str(out_dir / f"{i:02}.wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(24000)
        w.writeframes(audio)
    return first, total, len(audio) / 2 / 24000


firsts = []
with ThreadPoolExecutor(parallel) as pool:
    for r in range(rounds):
        for first, total, speech in pool.map(one, range(r * parallel, (r + 1) * parallel)):
            firsts.append(first)
            print(f"first audio {first:.3f} s | {speech:.1f} s of speech in {total:.2f} s "
                  f"({speech / total:.1f}x real time)")
firsts.sort()
p95 = firsts[int(0.95 * (len(firsts) - 1))]
print(f"\nfirst audio: median {statistics.median(firsts):.3f} s, slowest 5% {p95:.3f} s")