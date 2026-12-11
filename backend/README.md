# Superday backend

FastAPI service for Superday. See [`docs/architecture.md`](../docs/architecture.md).

```bash
cd backend
cp .env.example .env
uv sync
uv run uvicorn app.main:app --reload   # http://localhost:8000/health
uv run pytest
uv run ruff check . && uv run ruff format --check .
```
