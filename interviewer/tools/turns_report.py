"""Summarise the agent's turn log.

Usage: uv run tools/turns_report.py logs/turns_2026-12-16.csv
"""

import csv
import statistics
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    rows = list(csv.DictReader(f))

for key in ["end_of_turn_delay", "transcription_delay", "llm_node_ttft", "tts_node_ttfb",
            "e2e_latency"]:
    xs = sorted(float(r[key]) for r in rows if r.get(key))
    if xs:
        p95 = xs[int(0.95 * (len(xs) - 1))]
        print(f"{key:20} n={len(xs):3}  median {statistics.median(xs):.2f} s  "
              f"slowest 5% {p95:.2f} s")


slow = [(i, r) for i, r in enumerate(rows) if r.get("e2e_latency") and float(r["e2e_latency"]) > 2.0]
print(f"\nreplies over 2.0 s: {len(slow)} of {sum(1 for r in rows if r.get('e2e_latency'))}")
for i, r in slow:
    before = rows[i - 1] if i > 0 else {}
    print(f"  {float(r['e2e_latency']):.2f} s | eot {before.get('end_of_turn_delay', '?')} "
          f"stt {before.get('transcription_delay', '?')} llm {r.get('llm_node_ttft', '?')} "
          f"tts {r.get('tts_node_ttfb', '?')} | after: {before.get('text', '')[:60]}")