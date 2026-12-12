from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.config import Settings, get_settings
from app.db import create_engine
from app.routers import catalog, me, sessions, submissions
from app.voice_agent import CallLimiter


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    engine = create_engine(settings)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        yield
        await engine.dispose()

    app = FastAPI(title="Superday API", version="0.1.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
    app.state.voice_calls = CallLimiter(
        per_session=settings.realtime_calls_per_session_hour,
        per_user=settings.realtime_calls_per_user_hour,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.frontend_origin],
        allow_credentials=True,
        allow_methods=["*"],
        # The Agents SDK tags its WebRTC offer (POST /sessions/{id}/voice-call).
        allow_headers=["Authorization", "Content-Type", "X-OpenAI-Agents-SDK"],
        # So the app can read how long to wait after a 429.
        expose_headers=["Retry-After"],
    )

    @app.get("/health", tags=["meta"])
    def health() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(me.router)
    app.include_router(catalog.router)
    app.include_router(sessions.router)
    app.include_router(submissions.router)

    return app


app = create_app()
