# Superday architecture

Status: accepted (2026-12-11). Product context lives in [`PRODUCT.md`](../PRODUCT.md).

## Scale assumption

At most about 5 people use the app at the same time. One backend instance, no queue, cache or background workers. Revisit when that changes.

## Overview

```
Browser (Next.js app)
  ├─ Supabase Auth (@supabase/ssr) ── login; session JWT in a cookie
  ├─ Web Speech API ── transcribes answers in the browser (typing where it isn't available)
  └─ REST + JWT ⇄ FastAPI backend
                    ├─ verifies the Supabase JWT against Supabase's public signing keys (PyJWT)
                    ├─ reads questions aloud (OpenAI text-to-speech, gpt-4o-mini-tts)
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
| Auth | Supabase Auth, email + password | Owner's choice (works with Supabase's default emails). Any email address by default; `ALLOWED_EMAIL_DOMAINS` / `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` and the optional before-user-created hook can limit it to some domains. |
| Backend auth | FastAPI dependency that verifies the Supabase access token (JWKS, asymmetric keys) | The backend never trusts a user id sent by the browser. |
| Storage | Supabase Storage, not used in the MVP | Reserved for audio recordings and question images later. |
| Voice | Turn-based. The backend speaks each question (`POST /api/v1/sessions/{id}/speech`, OpenAI text-to-speech in the student's chosen voice); the browser transcribes the answer with the Web Speech API, with typing as the fallback | One question at a time, as in a real first round. Answer audio goes only to the browser's own speech service (in Chrome, Google's), never to our backend or OpenAI; only the text is stored and graded. `OPENAI_API_KEY` stays on the server. |
| Interviewer control | The backend picks the question set (a random draw of the chosen size, or a chosen list) and serves the spoken audio | Students can't change the questions or the interviewer's words client-side. |
| Transcripts | On Submit, the frontend posts the question and the answer as turns to `POST /api/v1/sessions/{id}/turns`; `POST /api/v1/sessions/{id}/complete` scores the session | The backend holds the record; a failed save keeps the answer on screen to retry. |
| Scoring | OpenAI Responses API with a JSON schema per rubric, run inside the request | A few seconds per session is acceptable at this scale. |
| Hosting | Vercel, one project with two services (`vercel.json`): `/api/…` goes to FastAPI, everything else to Next.js | One address, so no CORS between the two, and one place to deploy. The frontend's server reaches the backend through a service binding (`BACKEND_URL`). |

Model names are settings (`SCORING_MODEL`, `TTS_MODEL`); check OpenAI's model docs before changing them.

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
| POST | `/api/v1/submissions` | Add a question to the shared bank ("Add a question"). It is published at once, for every student, with no review. 409 if the firm already has that question; 429 with `Retry-After` past the daily limit (`SUBMISSIONS_PER_USER_DAY`, 10 by default, in any 24 hours). The student's own answer is kept but never shown. |
| POST | `/api/v1/sessions` | Start a mock interview on a track: the track's default set, up to 20 chosen `question_ids`, or `question_count` (1–20) questions drawn at random. The response lists the session's `questions` in order. |
| GET | `/api/v1/sessions/{id}` | One of the student's sessions, with its questions. |
| POST | `/api/v1/sessions/{id}/speech` | Read one of the session's questions aloud (`audio/mpeg`) in the chosen voice, with an optional interviewer lead-in. |
| POST | `/api/v1/sessions/{id}/turns` | Append transcript turns (questions asked and answers given). |
| GET | `/api/v1/sessions/{id}/turns` | The transcript, in spoken order. |
| POST | `/api/v1/sessions/{id}/complete` | End the session and score it: per question a score, sub-scores (content, structure, delivery, concision), a model answer and, for behavioural questions, STAR notes. |
| GET | `/api/v1/sessions/{id}/feedback` | Feedback for a session. |
| GET | `/api/v1/me/progress` | Scores over time: each session's overall and per-topic scores and how many of its questions were answered, plus per-topic averages. |

### Removing a question a student added

A submission and its question share one id, which is also in the question's address (`/questions/<id>`). To see who sent it, and when, run this in the SQL editor with that id. It changes nothing:

```sql
select u.email, s.firm, s.prompt, s.created_at
from question_submissions s join auth.users u on u.id = s.user_id
where s.id = '<id>';
```

Only once you are sure it should go, run this to delete it from the bank and from interviews. It can't be undone. The submission stays, as `rejected`:

```sql
begin;
update session_turns set question_id = null where question_id = '<id>';
delete from questions where id = '<id>';
update question_submissions set status = 'rejected' where id = '<id>';
commit;
```

The first update matters only if the question was asked in an interview: transcripts keep their text but no longer point to it. Interviews that included the question lose it from their list, and students lose their marks on it. To keep a question in the bank but out of new interviews, set `askable = false` on it instead.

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

See `.claude/skills/superday-workflow/SKILL.md`: issue first, separate frontend and backend PRs, unit tests per acceptance criterion, CI, and a Codex review (`.github/workflows/codex-review.yml`) on every PR before it is merged; each merged branch is deleted by `.github/workflows/delete-merged-branch.yml`. `main` is guarded locally by `.claude/hooks/block-main-push.sh` because GitHub branch protection is not available on this plan.
