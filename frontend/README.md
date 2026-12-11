# Superday frontend

Next.js (App Router, TypeScript) app for Superday. See [`docs/architecture.md`](../docs/architecture.md).

Requires Node.js 24.15 or later (`.nvmrc`); Vitest 5 and jsdom 31 need it.

```bash
cd frontend
cp .env.example .env.local
npm install
npm run dev         # http://localhost:3000
npm run test        # Vitest + React Testing Library
npm run lint
npm run typecheck
```

The current home page is a placeholder; the visual design is set with `/impeccable shape` per UI issue.
