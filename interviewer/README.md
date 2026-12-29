# Self-hosted voice interviewer

Matthieu's own AI interviewer for Superday mock interviews. It talks with the student by voice in real time, pushes back on vague answers and asks follow-ups, in Matthieu's cloned voice. Every model runs on our own hardware (a Mac Studio), with no paid AI API:

| Job | Model | Where |
|---|---|---|
| Interviewer (LLM) | Gemma 4 26B-A4B (or Qwen3.6-35B-A3B) through `llama-server` | Mac GPU, port 8080 |
| Speech-to-text | NVIDIA Parakeet TDT 0.6B v3 (ONNX, onnx-asr) | Mac CPU, `voice-server` port 8090 |
| Text-to-speech, Matthieu's voice | Kyutai Pocket TTS | Mac CPU, `voice-server` port 8090 |
| Turn taking, interruptions | LiveKit Agents, Silero VAD, turn detector `v1-mini` | Mac CPU, the agent process |

LiveKit Cloud (free plan) carries the audio between the student's browser and the agent; it runs no AI. The Mac only makes outgoing connections, so nothing on it is exposed to the internet.

It isn't wired into the Superday app yet. The plan to put it live on Vercel, behind a setting that stays off until its quality passes, is in [AGENTS.md](AGENTS.md#going-live-in-the-app-vercel).

## Layout

```
services/agent/main.py      the interview agent (LiveKit Agents) + per-turn timing log (logs/turns_<date>.csv)
services/agent/prompts.py   interviewer rules, the setup a web client sends, greeting
services/voice/server.py    voice-server: OpenAI-compatible /v1/audio/transcriptions and /v1/audio/speech
services/voice/stt.py       Parakeet on the CPU
services/voice/tts.py       Pocket TTS worker pool (one process per interview)
tools/token_server.py       local LiveKit token server, to test a browser client on the PC
tools/turns_report.py       latency summary of a turns CSV (median, slowest 5%, replies over 2 s)
tools/ping_llm.py, ping_stt.py, ping_tts.py, bench_parallel.py   speed tests
tests/                      unit tests (uv run python -m pytest)
infra/models.yaml           every model we download, with licence and revision
infra/start-llm.sh          llama-server's launch settings, as the Mac runs them
infra/llm.env.example, voice.env.example   the Mac's ~/ai-server settings files, names only
config/profiles/runpod.yaml GPU rental profile (Stage 3, not used yet)
.env.example                the settings names; copy to .env (git-ignored)
data/private/               voice recordings and test audio (git-ignored: biometrics)
```

Everything runs from **this folder**: `uv`, `.env`, `data/` and `logs/` are relative to it. It's its own `uv` project (Python 3.12, dependency groups `agent`, `voice` and `dev`), separate from `backend/`. Vercel builds only `frontend/` and `backend/` (`vercel.json`), so none of this is deployed.

## Running it

### On the Mac (zsh), each in its own tmux window

```zsh
# llm: llama-server on port 8080 (settings and model path in ~/ai-server/llm.env)
~/ai-server/start-llm.sh

# voice: speech-to-text and text-to-speech on port 8090. One process only, never --workers.
cd ~/AI-Interview-MVP/interviewer && git pull && uv sync --group voice --group agent
VOICE_ENV_FILE=~/ai-server/voice.env uv run uvicorn services.voice.server:app --host 0.0.0.0 --port 8090

# agent: joins the LiveKit rooms and runs the interviews
cd ~/AI-Interview-MVP/interviewer
uv run python -m services.agent.main dev
```

Sync every group in use at once (`--group voice --group agent`): syncing one group removes the other's packages from under the running servers.

### Talking to it

Until the app has the live option, use the **LiveKit Agent Console** (in the LiveKit Cloud dashboard, or the link `dev` mode prints). With no setup sent, the agent runs its default scenario. A browser client under development can get tokens from the local token server (PC, Git Bash, from `interviewer/`):

```bash
uv run --env-file .env python -m uvicorn tools.token_server:app --port 8787
```

After a session, on the Mac: `uv run tools/turns_report.py logs/turns_<date>.csv`.

### Tests

```bash
uv run python -m pytest     # from interviewer/
uv run ruff check .
```

## Moving the Mac over from the old repo (once)

Until 2026-12-28 this code lived in `interview.ai_repo_test`. Once this branch is on GitHub (or merged into `main`), on the Mac:

```zsh
cd ~
git clone https://github.com/Master-of-Mathematical-Finance/AI-Interview-MVP.git
cd AI-Interview-MVP && git switch mat/local-interviewer
cp ~/interview.ai_repo_test/.env interviewer/.env
mkdir -p interviewer/data && cp -R ~/interview.ai_repo_test/data/private interviewer/data/
cd interviewer && uv sync --group voice --group agent
```

Then stop the old `voice` and `agent` windows and start them again from `interviewer/` (above). If `TTS_VOICE` in `~/ai-server/voice.env` is a relative path, it now resolves inside `interviewer/`, which is why `data/private` is copied.
