# Superday

Interview practice for students in the University of Toronto Master of Mathematical Finance (MMF) program. Students sign in with an email and password, pick a role track, browse its questions, run a spoken mock interview with an AI interviewer, and get per-question scores and next steps. Their progress is tracked by topic over time.

See [`PRODUCT.md`](PRODUCT.md) for who it's for and [`docs/architecture.md`](docs/architecture.md) for how it's built.

| Home | Question bank |
|---|---|
| ![Home page: "Get the quant offer.", with buttons to start a mock interview or browse questions, and the firms the questions come from](docs/images/home.webp) | ![Question bank: real interview questions grouped by firm, with filters by topic and firm](docs/images/question-bank.webp) |
| **Live interview** | **Score report** |
| ![Live mock interview: the question on screen, a hint from the AI interviewer, and the voice controls](docs/images/live-interview.webp) | ![Score report: an overall score of 86 out of 100, a summary with next steps, and marks for content, structure, delivery and concision](docs/images/score-report.webp) |

## Repository layout

| Path | What |
|---|---|
| `frontend/` | Next.js (App Router, TypeScript), Vitest |
| `backend/` | FastAPI, Python 3.13, `uv`, pytest, ruff (lint), black (format) |
| `supabase/` | Supabase CLI config, SQL migrations, seed data, pgTAP tests, email template |
| `docs/` | Architecture decision record |
| `.github/` | CI, PR checks, issue and PR templates |
| `.claude/` | Project skills (including the required [workflow](.claude/skills/superday-workflow/SKILL.md)) and hooks |

## Prerequisites

- Node.js 24.15 or later (`frontend/.nvmrc`)
- Python 3.13 and [`uv`](https://docs.astral.sh/uv/)
- Docker, for local Supabase (not needed if you use a hosted Supabase project: see below)
- Supabase CLI 3.6 (`npx supabase@3.6.0 …` works without installing it)

## Run it locally

**0. Git hook.** Once per clone, from the repo root: `git config core.hooksPath .githooks`. The pre-commit hook checks staged files before each commit (see `AGENTS.md`). Git then runs the hook from whatever branch is checked out, and the hook runs that branch's lint tools and their config (for example `frontend/eslint.config.mjs`). Before you commit on a branch you don't trust (for example a fork's PR), turn the hook off with `git config --unset core.hooksPath`, or use a separate clone without it. CI is the required gate either way.

**1. Database and auth (local Supabase).** From the repo root:

```bash
npx supabase@3.6.0 start
```

This applies the migrations, which load the question bank: the MMF '27 interview questions (297 from 21 firms, plus 172 mock-interview questions) and 25 brain teasers, in 8 topic tracks. It prints the API URL, the database URL and a **publishable key**; `npx supabase@3.6.0 status` shows them again. Auth emails go to Mailpit at http://127.0.0.1:54324.

**2. Backend.**

```bash
cd backend
cp .env.example .env        # local Supabase defaults are already filled in
uv sync
uv run uvicorn app.main:app --reload    # http://localhost:8000/health
```

**3. Frontend.**

```bash
cd frontend
cp .env.example .env.local  # set NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY from step 1
npm install
npm run dev                 # http://localhost:3000
```

**4. Sign in.** Open http://localhost:3000, choose **Create an account**, and enter your name, any email address and a password of at least 8 characters. If Supabase's **Confirm email** setting is on, the page asks for the 6-digit code from the confirmation email (Mailpit locally); typing it signs you in. If it is off, you are signed in straight away. Use http://localhost:3000, not the "Network" address `next dev` also prints (e.g. `http://127.0.2.2:3000`): Supabase only redirects email links (password reset) to allow-listed addresses, and sign-in cookies are kept per address. **Forgot your password?** on the sign-in page emails a link to choose a new one (also for accounts made with the old sign-in codes, which have no password). To limit sign-up to some domains, set `ALLOWED_EMAIL_DOMAINS` (backend) and `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` (frontend), e.g. `mail.utoronto.ca,utoronto.ca`.

### Without an OpenAI key

Sign-in, the track picker and question bank, and the progress page all work. Starting a voice interview says voice interviews aren't switched on (the backend answers 503), and scoring can't run. To enable both, set `OPENAI_API_KEY` in `backend/.env`. The key stays on the server: the browser only gets a short-lived Realtime client secret.

### With a hosted Supabase project (no Docker)

Use this instead of step 1 if you can't run Docker. You need a Supabase project and its database password. Everything else stays the same.

**a. Database.** In the dashboard, open **Connect** and copy the **Session pooler** connection string. It works on IPv4 networks; the "Direct connection" host is IPv6 only. Put your database password in place of `[YOUR-PASSWORD]`, percent-encoding any special characters. Then, from the repo root, apply the migrations and seed data:

```bash
npx supabase@3.6.0 db push --db-url "<session pooler connection string>" --include-seed
```

**b. Auth settings (dashboard).**
Sign-in is email + password. The Confirm signup template sends a code. Deploy the frontend first. Before switching the hosted template, use a test address in the running app and check that **Create account** opens the confirmation-code field. Save the previous email subject and body for rollback.

After switching, create a fresh test account, enter the emailed code, and confirm you can sign out and sign back in. If this fails, restore the previous subject and body before rolling back the frontend. Keep the code-capable page available while pending users finish. They can request another email after a minute and follow the restored link, then sign in with their password.

- **Auth → Emails → Confirm signup:** set the subject to `Your Superday confirmation code` and replace the body with the contents of `supabase/templates/confirmation.html`. It must contain `{{ .Token }}` (the 6-digit code) and no `{{ .ConfirmationURL }}`. Supabase's default template sends a link and no 6-digit code, so the code field on the sign-up page has nothing to take. Leave the other templates on their defaults: password reset still uses a link. **Free-plan projects created on or after 3 June 2026 can't change email templates while they use Supabase's built-in email** ([Supabase changelog](https://supabase.com/changelog/46599-changes-to-email-template-customisation-on-free-tier)): set up custom SMTP first (see Email sending below), then paste the template. Until then such a project sends the default email with a link; open the link to confirm the account, then return to the app and sign in with your password.
- **Auth → Sign In / Providers → Email:** **Confirm email** is on by default, so a new account must enter the code from its confirmation email before it can sign in. On the same page, keep **Email OTP Length** at 6 and set **Email OTP Expiration** to 600 seconds (10 minutes, as locally); the email itself names no duration. For quick local testing you can turn it off, and sign-up then signs you in straight away; turn it back on before real students use the site, or anyone could register an address they don't own.
- **Auth → URL Configuration:** set the site URL to `http://localhost:3000`, and add `http://localhost:3000/**` to the redirect URLs (the wildcard matters: the app sends `/auth/callback?next=…`, and an exact entry without the query string may not match, which drops the student on the home page). Password-reset links land on `/auth/callback` and sign the student in. If the browser shows the app at another address (such as the `Network:` one `next dev` prints), Supabase won't redirect there and falls back to the site URL: open the app at `http://localhost:3000`.
- **Email sending:** Supabase's built-in email only reaches addresses of members of your Supabase organisation (Organization → Team), a few per hour; any other address gets no email at all, whatever its domain. That's enough to test with your own address. Don't add people to the organisation just so they get emails: membership gives them access to your Supabase projects. To test with other addresses, use the local stack (every email lands in Mailpit) or a hosted project with custom SMTP. Custom SMTP (Auth → Emails → SMTP) removes that limit: with it, any address can receive the code. Set it up before real students sign up.
- **Optional, Auth → Hooks:** the before-user-created hook `public.hook_before_user_created` limits sign-up to UofT addresses. Leave it off to accept any email.
- **Upgrading a project set up for the old sign-in codes:** turn the before-user-created hook off (Auth → Hooks) unless you want UofT-only sign-up, set the Confirm signup template as above, and reset the Magic link template to Supabase's default (Auth → Emails). Then create an account to check the email arrives with a 6-digit code.

**c. `backend/.env`.** Copy `.env.example`, then set:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `DATABASE_URL` | the Session pooler string from (a) with `?sslmode=require` added at the end; `postgresql://` works as-is |

**d. `frontend/.env.local`.** Copy `.env.example`, then set `NEXT_PUBLIC_SUPABASE_URL` to `https://<project-ref>.supabase.co` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` to the project's publishable key (`sb_publishable_…`).

Then run steps 2–4 as above; confirmation emails arrive in your real inbox.

Before real students use it: set up custom SMTP, turn on CAPTCHA (Auth → Attack Protection) so the sign-in form can't be used to spam inboxes, and check **Advisors** in the dashboard after every migration. The browser uses Supabase only for sign-in, so signed-in users get read-only access to their own rows through the Data API and anonymous visitors get none (see `docs/architecture.md`). Superday doesn't use the project's **secret key** (`sb_secret_…`): the backend talks to Postgres directly. Never put the secret key or the database password in the frontend, in a `NEXT_PUBLIC_*` variable, or in git.

## Environment variables

| Where | Variable | Purpose |
|---|---|---|
| backend | `SUPABASE_URL` | Supabase project; access tokens are checked against its JWKS |
| backend | `DATABASE_URL` | Postgres connection (privileged role) |
| backend | `FRONTEND_ORIGIN` | Allowed CORS origin |
| backend | `ALLOWED_EMAIL_DOMAINS` | Optional email-domain allow-list for the API (blank: any email) |
| backend | `OPENAI_API_KEY` | Server-only. Voice interviews and scoring |
| backend | `OPENAI_KEY_ENCRYPTION_KEY` | Server-only. Encrypts the OpenAI keys students save: 32 random bytes in base64 (`openssl rand -base64 32`). Keep it out of the database; if it changes, students enter their key again |
| backend | `REALTIME_MODEL`, `REALTIME_VOICE`, `SCORING_MODEL` | OpenAI models and voice |
| frontend | `NEXT_PUBLIC_API_URL` | Backend URL |
| frontend | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase project and its public key |
| frontend | `NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS` | Optional email-domain allow-list for the sign-in form (blank: any email) |

Full lists with defaults: `backend/.env.example` and `frontend/.env.example`.

## Tests

```bash
cd frontend && npm run format:check && npm run lint && npm run typecheck && npm run build && npm run test   # `npm run format` formats
cd backend && uv run ruff check . && uv run black --check . && uv run pytest   # `uv run black .` formats
npx supabase@3.6.0 test db       # pgTAP: schema, row-level security, sign-up hook
```

Backend integration tests run against local Supabase when you set `TEST_DATABASE_URL=postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres`. CI runs all of these on every PR (`.github/workflows/ci.yml`).

## Contributing

Every change goes through the [workflow skill](.claude/skills/superday-workflow/SKILL.md): an issue first, a `claude/<fe|be|infra>-<issue>-<slug>` branch, unit tests for each acceptance criterion, then a PR. Frontend and backend changes go in separate PRs. Every PR gets CI and a Codex review (`.github/workflows/codex-review.yml`) before it is merged, and its branch is deleted after the merge by `.github/workflows/delete-merged-branch.yml`. Nothing is pushed straight to `main`.

## Setup outside the code

- **Hosted Supabase project:** `supabase/config.jsonc` only configures local Supabase. Follow "With a hosted Supabase project" above: paste the Confirm signup code template (new Free-plan projects need custom SMTP first) and set the email OTP length and expiry as described there. Set the site URL and the `http://localhost:3000/**` redirect URL, and set up custom SMTP before real students sign up: Supabase's built-in email reaches only your organisation's members.
- **Hosting:** see "Deploy to Vercel" below.

## Deploy to Vercel

`vercel.json` runs the frontend and the backend as two [services](https://vercel.com/docs/services) of one Vercel project, at one address: `/api/…` goes to the backend, everything else to the frontend.

**1. Import.** In Vercel, import this repository and keep the root directory as the repository root.

**2. Environment variables.** Add these for **Production** only, so previews of pull requests never reach the real database:

| Name | Value |
|---|---|
| `ENVIRONMENT` | `production` |
| `FRONTEND_ORIGIN` | the site's address, e.g. `https://<project>.vercel.app` |
| `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase → Settings → API Keys |
| `DATABASE_URL` | Supabase → Connect → **Transaction pooler** (the shared one: host `….pooler.supabase.com`, port 6543), with the database password (percent-encoded) and `?sslmode=require` at the end. Mark it Sensitive. |
| `OPENAI_KEY_ENCRYPTION_KEY` | `openssl rand -base64 32`. Mark it Sensitive, and keep the same value: keys already saved can't be read with another. |

Don't set `NEXT_PUBLIC_API_URL` or `BACKEND_URL`: `vercel.json` provides both. No `OPENAI_API_KEY` is needed: in production each student uses their own.

**3. Supabase.** Apply the migrations ("With a hosted Supabase project" above). In **Auth → URL Configuration**, set the site URL to the site's address and add `https://<site>/**` to the redirect URLs.

**4. Deploy.** Every push to `main` deploys. Check that `https://<site>/api/v1/catalog/summary` answers. The home page's counts appear about a minute after a deploy.

To run both services together on your computer: `NEXT_PUBLIC_API_URL=/ npx vercel dev --local` from the repo root, with the local values from "Run it locally" in `backend/.env` and `frontend/.env.local`, not the ones above.

Use the Transaction pooler here, not the Session pooler: Vercel runs several copies of the backend, each with up to 5 connections (`backend/app/db.py`). On the smallest Supabase projects the Transaction pooler takes 200 clients, the Session pooler only about 15. Migrations still go through the Session pooler, as in (a) above.

## Content

The question bank lives in `supabase/content/`: `question-bank.json` is the MMF '27 Interview Question Bank (real questions MMF students were asked, by firm, role and round, plus the mock-interview list) and `brain-teasers.json` holds the brain teasers. These are real questions; keep them. To change the content, edit the JSON and add a new migration rather than editing an applied one (`supabase/content/build_migration.py` shows how the SQL is generated).
