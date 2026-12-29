"""Time speech-to-text on voice-server.

Usage (Git Bash, from the repo):
  uv run --env-file .env tools/ping_stt.py data/private/test_audio/answer_en_10s.wav [runs]
"""

import os
import statistics
import sys
import time
from pathlib import Path

from openai import OpenAI

path = Path(sys.argv[1])
runs = int(sys.argv[2]) if len(sys.argv) > 2 else 10
audio = path.read_bytes()  # read once, so disk time isn't counted

client = OpenAI(base_url=os.environ["VOICE_BASE_URL"], api_key=os.environ["VOICE_API_KEY"])

totals, servers = [], []
for i in range(runs):
    start = time.perf_counter()
    raw = client.audio.transcriptions.with_raw_response.create(
        model="parakeet", file=(path.name, audio, "audio/wav")
    )
    total = time.perf_counter() - start
    server = float(raw.headers["x-stt-seconds"])
    text = raw.parse().text
    totals.append(total)
    servers.append(server)
    print(f"run {i + 1:2}: total {total:.3f} s = server {server:.3f} + network {total - server:.3f}")

print(f"\ntext: {text}")
for name, xs in (("total", totals), ("server", servers)):
    xs.sort()
    p95 = xs[int(0.95 * (len(xs) - 1))]
    print(f"{name:6}: median {statistics.median(xs):.3f} s, slowest 5% {p95:.3f} s")