# Superday frontend

Next.js (App Router, TypeScript) app for Superday. See [`docs/architecture.md`](../docs/architecture.md).

Requires Node.js 24.15 or later (`.nvmrc`); Vitest 5 and jsdom 31 need it.

```bash
cd frontend
cp .env.example .env.local
npm install
npm run dev         # http://localhost:3000
npm run test        # Vitest + React Testing Library
npm run format:check   # Prettier; `npm run format` writes
npm run lint
npm run typecheck
```

Screens: sign-in (`/sign-in`), practice with the track picker and question bank (`/practice`), the voice interview (`/interview/[id]`), feedback (`/feedback/[id]`) and progress (`/progress`). Visual rules are in [`DESIGN.md`](../DESIGN.md). For full local setup with Supabase and the backend, see the [root README](../README.md).
