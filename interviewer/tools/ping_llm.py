import os, time
from openai import OpenAI

client = OpenAI(base_url=os.environ["LLM_BASE_URL"], api_key=os.environ["LLM_API_KEY"])
start, first, text = time.perf_counter(), None, ""
stream = client.chat.completions.create(
    model=os.environ.get("LLM_MODEL", "interviewer"),
    messages=[
        {"role": "system", "content": "You are a job interviewer. Reply in under 40 words, then ask one follow-up."},
        {"role": "user", "content": "I led a class project where we cut the report time in half."},
    ],
    max_tokens=120,
    stream=True,
)
for chunk in stream:
    if not chunk.choices:
        continue
    piece = chunk.choices[0].delta.content or ""
    if piece and first is None:
        first = time.perf_counter() - start
    text += piece
print(text)
print(f"first words after {first:.2f} s, full reply after {time.perf_counter() - start:.2f} s")