import json
import uuid

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.auth import current_user
from app.config import Settings
from app.interviewer import build_instructions
from app.main import create_app
from app.realtime import RealtimeClient, get_realtime_client
from app.repository import get_repository
from app.schemas import InterviewMaterial, Question, Track
from tests.fakes import FakeRepository
from tests.test_sessions_api import ALICE, BOB

API_KEY = "sk-test-secret-key-never-leak"
TRACK = Track(id=uuid.uuid4(), slug="trading", name="Trading", kind="role", description=None)
QUESTION = Question(
    id=uuid.uuid4(), topic="probability", difficulty=2, prompt="Two heads in a row?"
)


class Recorder:
    def __init__(self, response: httpx.Response) -> None:
        self.response = response
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.response


def ok_response() -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "value": "ek_test_ephemeral",
            "expires_at": 1_900_000_000,
            "session": {"type": "realtime", "model": "gpt-realtime-2.1", "instructions": "..."},
        },
    )


@pytest.fixture
def repo() -> FakeRepository:
    repo = FakeRepository()
    repo.tracks = [TRACK]
    repo.questions = [(QUESTION, {"trading"})]
    return repo


def build_client(
    repo: FakeRepository, recorder: Recorder, *, api_key: str | None = API_KEY, user=ALICE
) -> TestClient:
    settings = Settings(
        environment="test",
        openai_api_key=SecretStr(api_key) if api_key else None,
    )
    app = create_app(settings)
    app.dependency_overrides[get_repository] = lambda: repo
    app.dependency_overrides[current_user] = lambda: user
    app.dependency_overrides[get_realtime_client] = lambda: RealtimeClient(
        settings, transport=httpx.MockTransport(recorder)
    )
    return TestClient(app)


async def start_session(repo: FakeRepository, user=ALICE) -> uuid.UUID:
    session = await repo.create_session(user_id=user.id, track_id=TRACK.id, mode="voice")
    return session.id


async def test_returns_short_lived_secret_without_api_key(repo: FakeRepository) -> None:
    recorder = Recorder(ok_response())
    client = build_client(repo, recorder)
    session_id = await start_session(repo)

    response = client.post(f"/api/v1/sessions/{session_id}/realtime-secret")

    assert response.status_code == 201
    data = response.json()
    assert data["client_secret"] == "ek_test_ephemeral"
    assert data["expires_at"] == 1_900_000_000
    assert data["model"] == "gpt-realtime-2.1"
    assert API_KEY not in response.text


async def test_returns_the_instructions_and_voice_sent_to_openai(repo: FakeRepository) -> None:
    # The browser SDK re-sends these in session.update, so they must match the secret's session.
    recorder = Recorder(ok_response())
    client = build_client(repo, recorder)
    session_id = await start_session(repo)

    data = client.post(f"/api/v1/sessions/{session_id}/realtime-secret").json()

    sent = json.loads(recorder.requests[0].content)["session"]
    assert data["instructions"] == sent["instructions"]
    assert "Two heads in a row?" in data["instructions"]
    assert data["voice"] == sent["audio"]["output"]["voice"] == "marin"


async def test_calls_openai_with_server_built_session(repo: FakeRepository) -> None:
    recorder = Recorder(ok_response())
    client = build_client(repo, recorder)
    session_id = await start_session(repo)

    client.post(f"/api/v1/sessions/{session_id}/realtime-secret")

    [request] = recorder.requests
    assert request.method == "POST"
    assert str(request.url) == "https://api.openai.com/v1/realtime/client_secrets"
    assert request.headers["Authorization"] == f"Bearer {API_KEY}"
    body = json.loads(request.content)
    assert body["expires_after"] == {"anchor": "created_at", "seconds": 600}
    assert body["session"]["type"] == "realtime"
    assert body["session"]["model"] == "gpt-realtime-2.1"
    assert body["session"]["audio"]["output"]["voice"] == "marin"
    assert "Two heads in a row?" in body["session"]["instructions"]
    assert "Trading" in body["session"]["instructions"]


async def test_ends_db_transaction_before_calling_openai(repo: FakeRepository) -> None:
    recorder = Recorder(ok_response())
    session_id = await start_session(repo)

    def call(request: httpx.Request) -> httpx.Response:
        repo.events.append("upstream")
        return recorder(request)

    client = build_client(repo, recorder)
    settings = client.app.state.settings
    client.app.dependency_overrides[get_realtime_client] = lambda: RealtimeClient(
        settings, transport=httpx.MockTransport(call)
    )

    response = client.post(f"/api/v1/sessions/{session_id}/realtime-secret")

    assert response.status_code == 201
    assert repo.events == ["release", "upstream"]


async def test_other_users_session_is_404(repo: FakeRepository) -> None:
    recorder = Recorder(ok_response())
    session_id = await start_session(repo, user=ALICE)

    response = build_client(repo, recorder, user=BOB).post(
        f"/api/v1/sessions/{session_id}/realtime-secret"
    )

    assert response.status_code == 404
    assert recorder.requests == []


async def test_finished_session_is_409(repo: FakeRepository) -> None:
    recorder = Recorder(ok_response())
    session_id = await start_session(repo)
    owner, session = repo.sessions[session_id]
    repo.sessions[session_id] = (owner, session.model_copy(update={"status": "completed"}))

    response = build_client(repo, recorder).post(f"/api/v1/sessions/{session_id}/realtime-secret")

    assert response.status_code == 409
    assert recorder.requests == []


async def test_missing_api_key_is_503(repo: FakeRepository) -> None:
    recorder = Recorder(ok_response())
    session_id = await start_session(repo)

    response = build_client(repo, recorder, api_key=None).post(
        f"/api/v1/sessions/{session_id}/realtime-secret"
    )

    assert response.status_code == 503
    assert recorder.requests == []


async def test_blank_api_key_from_env_example_is_503_not_502(
    repo: FakeRepository, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A fresh copy of .env.example has "OPENAI_API_KEY=" with nothing after it.
    monkeypatch.setenv("OPENAI_API_KEY", "")
    recorder = Recorder(ok_response())
    session_id = await start_session(repo)
    settings = Settings(_env_file=None, environment="test")
    app = create_app(settings)
    app.dependency_overrides[get_repository] = lambda: repo
    app.dependency_overrides[current_user] = lambda: ALICE
    app.dependency_overrides[get_realtime_client] = lambda: RealtimeClient(
        settings, transport=httpx.MockTransport(recorder)
    )

    response = TestClient(app).post(f"/api/v1/sessions/{session_id}/realtime-secret")

    assert response.status_code == 503
    assert recorder.requests == []


async def test_openai_error_is_502_and_hides_details(repo: FakeRepository) -> None:
    recorder = Recorder(httpx.Response(401, json={"error": {"message": f"bad key {API_KEY}"}}))
    session_id = await start_session(repo)

    response = build_client(repo, recorder).post(f"/api/v1/sessions/{session_id}/realtime-secret")

    assert response.status_code == 502
    assert API_KEY not in response.text


def test_instructions_include_track_and_questions_but_not_answers() -> None:
    question = Question(id=uuid.uuid4(), topic="risk", difficulty=3, prompt="Define VaR.")

    instructions = build_instructions(InterviewMaterial(track=TRACK, questions=[question]))

    assert "Trading" in instructions
    assert "Define VaR." in instructions
    assert "reference" not in instructions.lower()


def test_api_key_is_not_in_settings_repr() -> None:
    settings = Settings(environment="test", openai_api_key=SecretStr(API_KEY))

    assert API_KEY not in repr(settings)


def test_instructions_leave_out_difficulty_for_bank_questions() -> None:
    bank = QUESTION.model_copy(update={"difficulty": None, "topic": "behavioral"})
    instructions = build_instructions(InterviewMaterial(track=TRACK, questions=[bank]))
    assert f"1. [behavioral] {bank.prompt}" in instructions
    assert "None" not in instructions
