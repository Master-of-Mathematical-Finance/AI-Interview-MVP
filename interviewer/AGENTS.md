# interviewer/: the self-hosted voice interviewer

Matthieu's own real-time voice interviewer: a LiveKit agent with a local LLM (llama-server), local speech-to-text (Parakeet) and his cloned voice (Pocket TTS), all on his Mac Studio. No paid AI API. It is a separate `uv` project (Python 3.12), not part of `backend/`. How to run it: [README.md](README.md). The root `AGENTS.md` rules (issues, PRs, secrets) apply here too.

**The full plan** (stages, status, latency and memory budgets, components and why, decisions) is `doc_for_claude/START_PLAN.md`. It's git-ignored and lives only on Matthieu's PC; if it's missing, ask him rather than guess. When a step is done, a number measured or a decision taken, update its §3 status, §15 decisions and "Last updated" line.

## Status (2026-12-29)

- Stage 1, voice on the Mac, mostly works: llama-server, voice-server and the agent run by hand on the Mac, and full conversations work through the LiveKit Agent Console.
- **Measured** (21 replies, test calls on 2026-12-15 to 17, `logs/turns_*.csv` on the Mac):
  - whole reply: median 1.67 s, slowest 5% **2.15 s**, so just over the 2.0 s budget
  - end of turn and transcription: median ~0.8 s, slowest 1.18 s (budget 0.7 s), the slow part
  - LLM first words: median 0.49 s, slowest 0.69 s
  - voice first audio: median 0.10 s, slowest 0.12 s
  - The plan's first fix is `STT_QUANT=int8` in `~/ai-server/voice.env`.
- The code moved here from `interview.ai_repo_test` (an archive now). The Mac still runs the old copy until it's moved over (README, "Moving the Mac over").
- Not in the app yet. See "Going live in the app" below.
- Still to do from the plan: step 1.5 (end-to-end timing), 1.6 (3 interviews at once), 1.7 (start at boot), 1.1 (choose the model by quality; its bake-off doc is missing), then Stage 2 (the face).

## Hard rules (don't break without asking Matthieu)

- **No paid AI APIs** in this folder: every model runs on our hardware. Don't use LiveKit Inference either. In `services/agent/main.py`, keep `inference.TurnDetector(version="v1-mini")` and interruptions in `mode="vad"`; the defaults use paid LiveKit Cloud inference.
- **Commercial-use licences only**, for the code **and** the weights. Write the licence in `infra/models.yaml` before adding a model. Parakeet and Pocket TTS are CC BY 4.0: credit NVIDIA and Kyutai in the app before students use it.
- **Matthieu's voice and face are biometrics.** Recordings stay in `data/private/` (git-ignored), secrets in `.env` (git-ignored). Check `git status` before every commit.
- **2-second reply budget**, from the end of the student's answer to the first word heard. Re-measure after any change on the reply path (`logs/turns_<date>.csv`, `tools/turns_report.py`). Time things on the Mac, not from the PC (the link uploads at ~1 Mbit/s).
- Every new service gets `/health`, an API key and a ping script in `tools/`.
- Don't change Mac system settings (`pmset`, firewall, `sysctl`) without saying so first.

## Checks

From `interviewer/`: `uv run python -m pytest` and `uv run ruff check .` (line length 100). On Windows, application control may block the `pytest.exe` launcher in a fresh `.venv`; `python -m pytest` works. CI doesn't run these yet: they need a job in `.github/workflows/ci.yml` (an infra change). Ruff still reports old findings in `tools/` and the deliberate long lines of the `RULES` prompt text.

## The contract with a web client

- **Setup**, in the LiveKit token's metadata: `{"topic": str, "questions": [{"text": str, "followUps": [str], "keyPoints": [str]}]}`, at most `MAX_QUESTIONS` (8) questions. `parse_setup()` in `services/agent/prompts.py` reads it and falls back to `DEFAULT_SETUP`.
- **Back to the browser:** both sides of the conversation as LiveKit text streams on topic `lk.transcription`, keyed by the `lk.segment_id` attribute. The agent's lines stream as deltas; the student's come as interim, then final, versions of one segment. `lk.transcription_final` is only reliable at the **end** of a stream, because it's in the trailer. The agent's state (`initializing`, `listening`, `thinking`, `speaking`) is the participant attribute `lk.agent.state`.
- **Rooms:** the agent has no `agent_name`, so LiveKit sends it into every room of the project. Give it a name and dispatch it explicitly from the token before the app shares the LiveKit project.
- Lessons from the first browser client (a static-site version, 2026-12-28; its code is in `doc_for_claude/reference/` on Matthieu's PC):
  - A failed `room.connect()` fires `Disconnected` before it rejects.
  - `AudioPlaybackStatusChanged` also fires while a room is torn down.
  - Load the LiveKit SDK only when a call starts.

## Going live in the app (Vercel)

The goal: students choose this interviewer in the deployed Superday app once its quality is good enough. Vercel can't run the agent, which needs an always-on machine with the models (the Mac now, maybe a rented GPU in Stage 3). Vercel only hosts the glue, which ships **dark**: merged and deployed, but off until a setting turns it on.

**Quality gate** (from the plan; all must pass before the setting is turned on in production):
1. Step 1.5: three full 10-minute interviews. Slowest 5% of replies ≤ 2.0 s (`e2e_latency`), no cut-off words, no jumping in during pauses, and the voice sounds like Matthieu.
2. Step 1.6: three interviews at once. Slowest 5% ≤ 2.0 s, median ≤ 1.5 s, memory pressure green, no audio gaps, no errors in 15 minutes.
3. Step 1.7: the Mac brings every service back by itself after a reboot.
4. The app credits Parakeet (NVIDIA) and Pocket TTS (Kyutai) and tells students the interviewer is an AI using Matthieu's voice.
5. The team agrees: it's their app (open the issues below, get them reviewed).

**Work to do**, as issues and PRs under the repo rules (backend first, then frontend):

| # | Side | Issue | Main points |
|---|---|---|---|
| 1 | infra | Add `interviewer/` (this folder) | tests pass; no secret or recording tracked; `vercel.json` unchanged |
| 2 | infra | The agent says which question it's on | below |
| 3 | backend | Token for a live call with the self-hosted interviewer | below |
| 4 | frontend | Choose the self-hosted interviewer (beta) | below |

- **Agent (2):**
  - The app scores each answer against its question. Its OpenAI interviewer tells the page when it moves on through browser tools (`next_question`, `go_to_question`, `end_interview`; see `frontend/src/lib/interview/voice-agent.ts`), and the page tags each turn with its question.
  - This agent has no such signal yet. Give it LLM function tools that set a participant attribute (or send an RPC) with the current question's id and the end of the interview, so the page can tag turns the same way.
  - The setup must then carry the question ids.

- **Backend (3):**
  - A route such as `POST /api/sessions/{session_id}/local-call`, beside `/voice-agent`, behind `CurrentUserDep`, for the student's own session only.
  - It counts the call against the same hourly voice-call caps (`reserve_pending_voice_call`).
  - It builds the setup **server-side** from the session's questions, never from the browser.
  - It returns `{serverUrl, token}`. Sign the token with `pyjwt`, already a dependency: an HS256 JWT with `iss` = API key, `sub` = identity, `nbf`/`exp`, `metadata`, and `video` grants `roomJoin`, `room`, `canPublish`, `canSubscribe`, `canPublishData`.
  - New settings: `livekit_url`, `livekit_api_key`, `livekit_api_secret` (server only, never `NEXT_PUBLIC_`), and `local_interviewer_enabled: bool = False`. The route answers 404 or 403 while it's off.
  - Tests: verify the token with known test keys; cover the refusals (signed out, another user's session, setting off, cap reached).
- **Frontend (4):**
  - Offer a third interviewer next to Standard and Mini, shown only when the backend says it's enabled.
  - Run the call with `livekit-client` (Apache-2.0) in the existing call screen, using the contract above.
  - Send the transcript through the existing turns and scoring flow, so the student gets the usual score report.
  - Vitest with a mocked LiveKit room.
- **Turning it on:**
  - Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` and `LOCAL_INTERVIEWER_ENABLED=true` on the backend service in Vercel.
  - Check that the Mac services are up, and give the agent its `agent_name` first.
  - Turning it off needs no code change: set the variable back to `false` and redeploy the backend service.
- LiveKit Cloud's free plan (5,000 participant minutes a month) allows about 125 twenty-minute interviews a month; requests fail, without a bill, beyond that.

## Working conventions

- Run everything from `interviewer/`: `uv`, `.env`, `data/` and `logs/` are relative to it.
- PC commands for Git Bash, Mac commands for zsh. On the Mac, sync every group in use at once: `uv sync --group voice --group agent`.
