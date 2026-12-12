# Superday architecture

Status: accepted (2026-12-11). Product context lives in [`PRODUCT.md`](../PRODUCT.md).

## Scale assumption

At most about 5 people use the app at the same time. One backend instance, no queue, cache or background workers. Revisit when that changes.

## Overview

```
Browser (Next.js app)
  ├─ Supabase Auth (@supabase/ssr) ── login; session JWT in a cookie
  ├─ WebRTC audio ⇄ OpenAI Realtime (gpt-realtime-2.1) using a short-lived client secret
  └─ REST + JWT ⇄ FastAPI backend
                    ├─ verifies the Supabase JWT against Supabase's public signing keys (PyJWT)
                    ├─ mints Realtime client secrets (POST /v1/realtime/client_secrets)
                    ├─ scores transcripts (OpenAI Responses API, structured output)
                    └─ Supabase Postgres (SQLAlchemy 2 async + asyncpg)
```

## Decisions

| Area | Choice | Why |
|---|---|---|
| Frontend | Next.js (App Router, TypeScript) in `frontend/` | Owner's choice. |
| Backend | FastAPI, Python 3.13, `uv` in `backend/` | Owner's choice; Python suits the quant/scoring logic. |
| Database | Supabase Postgres, row-level security on user-owned tables | Managed Postgres with auth built in; plenty for 5 users. |
| Migrations | SQL files in `supabase/migrations/`, applied with the Supabase CLI | One migration system for schema and RLS policies. The backend does not run migrations. |
| Auth | Supabase Auth, email one-time codes | Owner's choice. Sign-up limited to `@mail.utoronto.ca` and `@utoronto.ca` by default (a before-user-created hook). |
| Backend auth | FastAPI dependency that verifies the Supabase access token (JWKS, asymmetric keys) | The backend never trusts a user id sent by the browser. |
| Storage | Supabase Storage, not used in the MVP | Reserved for audio recordings and question images later. |
| Voice | OpenAI Realtime, speech-to-speech over WebRTC, via `@openai/agents-realtime` (`RealtimeAgent`, `RealtimeSession`) | Lowest latency and natural interruptions. Browser talks to OpenAI directly. |
| Interviewer control | The backend builds the interviewer instructions from the track and question set and mints the client secret | `OPENAI_API_KEY` never reaches the browser; prompts can't be tampered with client-side. |
| Transcripts | Frontend posts each finished turn to `POST /api/v1/sessions/{id}/turns`; `POST /api/v1/sessions/{id}/complete` scores the session | Keeps the voice path direct while the backend holds the record. |
| Scoring | OpenAI Responses API with a JSON schema per rubric, run inside the request | A few seconds per session is acceptable at this scale. |
| Hosting | Deferred. Likely Vercel (frontend) and Render or Fly (backend) | Not needed until the first deploy. |

Model names come from `@openai/agents-realtime@0.23.2`; check OpenAI's voice agents guide when implementing the voice feature.

## Data model (first migration)

- `profiles`: one row per auth user (display name, program year).
- `tracks`: role or firm tracks (e.g. trading, quant research, risk, structuring).
- `questions`: topic, difficulty, prompt, reference answer, rubric.
- `track_questions`: which questions belong to which track.
- `interview_sessions`: user, track, mode (voice or text), status, started and ended times.
- `session_turns`: session, speaker (interviewer or candidate), text, timestamp.
- `session_questions`: the questions a focused-drill session covers, in order. Sessions without rows use their track's default set.
- `feedback`: session, overall and per-question scores (jsonb), summary, next steps.

The browser uses Supabase only for sign-in; all app data goes through the backend, which connects to Postgres with a privileged role. Through the Data API, signed-in users can only read: their own profile, sessions, turns, session questions and feedback (RLS), plus every track and question. They have no insert, update or delete privileges, and anonymous visitors have none at all. New tables and functions in `public` are not exposed by default; a migration that needs Data API access grants it explicitly (and enables RLS).

## API (v1, initial)

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness. |
| GET | `/api/v1/catalog/summary` | Public. Counts of interview questions and brain teasers, and the firms in the bank (home page). |
| GET | `/api/v1/me` | The signed-in student's profile (id, email, display name, cohort). |
| GET | `/api/v1/tracks` | Topic tracks in display order, with question counts. |
| GET | `/api/v1/questions` | The question bank, filterable by track, topic, difficulty and `source` (repeatable: interview, mock, brainteaser). Never includes reference answers or rubrics. |
| GET | `/api/v1/me/marks` | The questions the student marked solved or saved. |
| PUT | `/api/v1/me/marks/{question_id}` | Set `solved` and/or `saved` on a question. |
| POST | `/api/v1/submissions` | Submit a question for review ("Add a question"). |
| POST | `/api/v1/sessions` | Start a mock interview on a track: the track's default set, up to 20 chosen `question_ids`, or `question_count` (1–20) questions drawn at random. The response lists the session's `questions` in order. |
| GET | `/api/v1/sessions/{id}` | One of the student's sessions, with its questions. |
| POST | `/api/v1/sessions/{id}/speech` | Read one of the session's questions aloud (`audio/mpeg`) in the chosen voice, with an optional interviewer lead-in. |
| POST | `/api/v1/sessions/{id}/realtime-secret` | Mint a Realtime client secret with server-built instructions (the earlier realtime interview). Also returns those instructions and the voice, because the browser SDK re-sends them when it connects. |
| POST | `/api/v1/sessions/{id}/turns` | Append transcript turns (questions asked and answers given). |
| GET | `/api/v1/sessions/{id}/turns` | The transcript, in spoken order. |
| POST | `/api/v1/sessions/{id}/complete` | End the session and score it: per question a score, sub-scores (content, structure, delivery, concision), a model answer and, for behavioural questions, STAR notes. |
| GET | `/api/v1/sessions/{id}/feedback` | Feedback for a session. |
| GET | `/api/v1/me/progress` | Scores over time: each session's overall and per-topic scores and how many of its questions were answered, plus per-topic averages. |

## Repository layout

```
frontend/   Next.js app, Vitest + React Testing Library
backend/    FastAPI app, pytest + httpx, ruff
supabase/   config.toml, migrations/, seed.sql
docs/       architecture and decision records
.github/    CI, AI review, issue and PR templates
.claude/    skills (including superday-workflow) and hooks
```

## Development workflow

See `.claude/skills/superday-workflow/SKILL.md`: issue first, separate frontend and backend PRs, unit tests per acceptance criterion, CI, and a Claude Sonnet review on every PR (`.github/workflows/ai-review.yml`) before a human merges. `main` is guarded locally by `.claude/hooks/block-main-push.sh` because GitHub branch protection is not available on this plan.
