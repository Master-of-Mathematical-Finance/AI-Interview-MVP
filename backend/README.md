# Superday backend

FastAPI service for Superday. See [`docs/architecture.md`](../docs/architecture.md).

```bash
cd backend
cp .env.example .env
uv sync
uv run uvicorn app.main:app --reload   # http://localhost:8000/health
uv run pytest                          # unit tests (integration tests skip)

# Integration tests need the local database: `supabase db start` from the repo root, then
TEST_DATABASE_URL=postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres uv run pytest
uv run ruff check . && uv run black --check .   # `uv run black .` formats
```
