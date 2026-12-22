"""Interviews run on the student's own OpenAI key, sent with each request (#173)."""

import logging
import uuid
from collections.abc import Iterator
from typing import ClassVar

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.auth import current_user
from app.config import Settings
from app.main import create_app
from app.openai_key import get_key_check_client
from app.repository import get_repository
from app.schemas import Question, TurnIn
from app.scoring import get_scoring_client
from app.speech import get_speech_client
from app.voice_agent import get_voice_agent_client
from tests.fakes import FakeRepository
from tests.test_scoring import model_output, responses_api_reply
from tests.test_sessions_api import ALICE, TRADING
from tests.test_voice_agent import ANSWER, OFFER, TransportFailsToClose

STUDENT_KEY = "sk-student-own-key"
SERVER_KEY = "sk-server-key"
KEY = {"X-OpenAI-Key": STUDENT_KEY}
CANT_BE_KEYS = ["sk-two words", "sk-caf\u00e9", "k" * 513]
QUOTED_KEY = "\u201csk-quoted\u201d"
EVERY_KEY = [STUDENT_KEY, SERVER_KEY, "sk-bad", "sk-good", "sk-quoted", *CANT_BE_KEYS]
QUESTION = Question(id=uuid.uuid4(), topic="quant", difficulty=None, prompt="Coin flips")


@pytest.fixture
def repo() -> FakeRepository:
    repo = FakeRepository()
    repo.tracks = [TRADING]
    repo.questions = [(QUESTION, {"trading"})]
    return repo


class WatchedClient(TestClient):
    """Keeps every response, for `no_key_leaks`."""

    responses: ClassVar[list[httpx.Response]] = []

    def request(self, *args, **kwargs) -> httpx.Response:
        response = super().request(*args, **kwargs)
        self.responses.append(response)
        return response


@pytest.fixture(autouse=True)
def no_key_leaks(caplog: pytest.LogCaptureFixture) -> Iterator[None]:
    """In every test here, no key is in any response (body or headers) or log,
    whatever the outcome. OpenAI's own errors echo the key they were sent."""
    caplog.set_level(logging.DEBUG)
    WatchedClient.responses.clear()
    yield
    seen = [r.text + str(r.headers) for r in WatchedClient.responses]
    seen += [record.getMessage() + str(record.exc_text) for record in caplog.get_records("call")]
    assert not [text for text in seen if any(key in text for key in EVERY_KEY)]


class OpenAI:
    """OpenAI's side: answers every endpoint, or `status` for all of them."""

    def __init__(self, status: int | None = None):
        self.status = status
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.status is not None:
            sent = request.headers["authorization"]
            return httpx.Response(self.status, json={"error": {"message": f"bad: {sent}"}})
        path = request.url.path
        if path.endswith("/audio/speech"):
            return httpx.Response(200, content=b"mp3")
        if path.endswith("/responses"):
            return responses_api_reply(model_output())
        if path.endswith("/realtime/calls"):
            return httpx.Response(
                201, text=ANSWER, headers={"Location": "/v1/realtime/calls/rtc_1"}
            )
        return httpx.Response(200, json={"data": []})

    @property
    def keys(self) -> set[str]:
        return {r.headers["authorization"].removeprefix("Bearer ") for r in self.requests}


def make_client(
    repo: FakeRepository,
    openai: OpenAI,
    *,
    server_key: str | None = None,
    environment: str = "test",
    signed_in: bool = True,
) -> TestClient:
    app = create_app(
        Settings(
            environment=environment,
            openai_api_key=SecretStr(server_key) if server_key else None,
        )
    )
    app.dependency_overrides[get_repository] = lambda: repo
    if signed_in:
        app.dependency_overrides[current_user] = lambda: ALICE
    use_transport(app, httpx.MockTransport(openai))
    return WatchedClient(app)


def use_transport(app: FastAPI, transport: httpx.MockTransport) -> None:
    """The app's own client factories, which choose the key, with only OpenAI mocked."""
    for factory in (
        get_voice_agent_client,
        get_speech_client,
        get_scoring_client,
        get_key_check_client,
    ):
        app.dependency_overrides[factory] = _mocked(factory, transport)


def _mocked(factory, transport: httpx.MockTransport):
    def client(request: Request):
        made = factory(request)
        if made is not None:
            made.transport = transport
        return made

    return client


def start(client: TestClient) -> str:
    return client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()["id"]


def voice_call(client: TestClient, repo: FakeRepository, session_id: str, headers: dict):
    return client.post(
        f"/api/v1/sessions/{session_id}/voice-call",
        content=OFFER.encode(),
        headers={"Content-Type": "application/sdp", **headers},
    )


def speech(client: TestClient, repo: FakeRepository, session_id: str, headers: dict):
    return client.post(
        f"/api/v1/sessions/{session_id}/speech",
        json={"question_id": str(QUESTION.id)},
        headers=headers,
    )


def scoring(client: TestClient, repo: FakeRepository, session_id: str, headers: dict):
    repo.turns[uuid.UUID(session_id)] = [
        TurnIn(speaker="candidate", content="Six.", question_id=QUESTION.id)
    ]
    return client.post(f"/api/v1/sessions/{session_id}/complete", headers=headers)


each_call = pytest.mark.parametrize("endpoint", [voice_call, speech, scoring])


@each_call
@pytest.mark.parametrize("environment", ["development", "test", "production"])
def test_each_call_uses_the_students_key(repo: FakeRepository, endpoint, environment: str) -> None:
    openai = OpenAI()
    client = make_client(repo, openai, server_key=SERVER_KEY, environment=environment)
    response = endpoint(client, repo, start(client), KEY)
    assert response.is_success
    assert openai.keys == {STUDENT_KEY}


@each_call
def test_a_rejected_key_is_424_and_not_a_passing_failure(repo: FakeRepository, endpoint) -> None:
    client = make_client(repo, OpenAI(401), server_key=SERVER_KEY)
    response = endpoint(client, repo, start(client), KEY)
    assert response.status_code == 424
    assert response.json() == {"detail": "OpenAI didn't accept this API key"}
    assert not repo.voice_calls  # a refused call gives its slot back

    failing = make_client(repo, OpenAI(500))
    assert endpoint(failing, repo, start(failing), KEY).status_code == 502


@each_call
def test_without_any_key_is_503(repo: FakeRepository, endpoint) -> None:
    openai = OpenAI()
    client = make_client(repo, openai)
    assert endpoint(client, repo, start(client), {}).status_code == 503
    assert endpoint(client, repo, start(client), {"X-OpenAI-Key": "  "}).status_code == 503
    assert not openai.requests


@each_call
@pytest.mark.parametrize("environment", ["test", "production"])
def test_the_servers_key_stands_in_only_in_development(
    repo: FakeRepository, endpoint, environment: str
) -> None:
    openai = OpenAI()
    local = make_client(repo, openai, server_key=SERVER_KEY, environment="development")
    response = endpoint(local, repo, start(local), {})
    assert response.is_success
    assert openai.keys == {SERVER_KEY}

    unasked = OpenAI()
    deployed = make_client(repo, unasked, server_key=SERVER_KEY, environment=environment)
    assert endpoint(deployed, repo, start(deployed), {}).status_code == 503
    assert not unasked.requests


@each_call
@pytest.mark.parametrize("bad", CANT_BE_KEYS)
def test_a_key_that_cant_be_one_is_rejected_without_calling_openai(
    repo: FakeRepository, endpoint, bad: str
) -> None:
    openai = OpenAI()
    client = make_client(repo, openai)
    headers = {"X-OpenAI-Key": bad.encode("latin-1")}
    call = endpoint(client, repo, start(client), headers)
    check = client.post("/api/v1/openai-key/check", headers=headers)
    assert call.status_code == 424
    assert check.json() == {"status": "rejected"}
    assert not openai.requests


@each_call
def test_a_malformed_server_key_is_rejected_without_calling_openai(
    repo: FakeRepository, endpoint
) -> None:
    openai = OpenAI()
    client = make_client(repo, openai, server_key=QUOTED_KEY, environment="development")
    call = endpoint(client, repo, start(client), {})
    check = client.post("/api/v1/openai-key/check")
    assert call.status_code == 424
    assert check.json() == {"status": "rejected"}
    assert not openai.requests


def test_a_rejected_key_whose_refusal_fails_to_close_is_still_424(repo: FakeRepository) -> None:
    client = make_client(repo, OpenAI())
    use_transport(client.app, TransportFailsToClose(OpenAI(401)))
    assert voice_call(client, repo, start(client), KEY).status_code == 424


def test_an_unscored_interview_is_scored_with_a_replacement_key_and_no_key_is_kept(
    repo: FakeRepository,
) -> None:
    """One running app and session: a rejected key, then none, then a good one."""
    answer = OpenAI()
    seen: list[str] = []

    def openai(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers["authorization"])
        return httpx.Response(401) if seen[-1] == "Bearer sk-bad" else answer(request)

    client = make_client(repo, openai)
    session_id = start(client)
    assert scoring(client, repo, session_id, {"X-OpenAI-Key": "sk-bad"}).status_code == 424
    assert repo.sessions[uuid.UUID(session_id)][1].status == "failed"
    assert scoring(client, repo, session_id, {}).status_code == 503
    assert seen == ["Bearer sk-bad"]
    assert scoring(client, repo, session_id, {"X-OpenAI-Key": "sk-good"}).status_code == 200
    assert seen == ["Bearer sk-bad", "Bearer sk-good"]

    assert scoring(client, repo, start(client), {}).status_code == 503
    assert len(seen) == 2


@pytest.mark.parametrize(
    ("status", "answer"),
    [(None, "valid"), (401, "rejected"), (403, "unknown"), (429, "unknown"), (500, "unknown")],
)
def test_a_key_can_be_checked_before_an_interview(
    repo: FakeRepository, status: int | None, answer: str
) -> None:
    openai = OpenAI(status)  # its errors echo the credential
    client = make_client(repo, openai, server_key=SERVER_KEY, environment="development")
    response = client.post("/api/v1/openai-key/check", headers=KEY)
    assert response.status_code == 200
    assert response.json() == {"status": answer}
    [request] = openai.requests
    assert (request.method, request.url.path) == ("GET", "/v1/models")
    assert openai.keys == {STUDENT_KEY}


def test_a_check_that_cant_reach_openai_is_unknown(repo: FakeRepository) -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route")

    response = make_client(repo, down).post("/api/v1/openai-key/check", headers=KEY)
    assert response.json() == {"status": "unknown"}


class Breaks(httpx.AsyncByteStream):
    async def __aiter__(self):
        raise httpx.ReadError("connection lost")
        yield b""

    async def aclose(self) -> None:
        raise httpx.ReadError("connection lost")


@each_call
@pytest.mark.parametrize(("status", "answer"), [(401, 424), (500, 502)])
def test_a_calls_rejection_whose_connection_then_breaks_is_still_a_rejection(
    repo: FakeRepository, endpoint, status: int, answer: int
) -> None:
    client = make_client(repo, lambda request: httpx.Response(status, stream=Breaks()))
    assert endpoint(client, repo, start(client), KEY).status_code == answer


def test_a_check_whose_connection_then_breaks_is_still_a_rejection(repo: FakeRepository) -> None:
    client = make_client(repo, lambda request: httpx.Response(401, stream=Breaks()))
    response = client.post("/api/v1/openai-key/check", headers=KEY)
    assert response.json() == {"status": "rejected"}


def test_checking_a_malformed_or_missing_key(repo: FakeRepository) -> None:
    openai = OpenAI()
    client = make_client(repo, openai)
    malformed = client.post("/api/v1/openai-key/check", headers={"X-OpenAI-Key": "two words"})
    assert malformed.json() == {"status": "rejected"}
    assert client.post("/api/v1/openai-key/check").status_code == 503
    assert not openai.requests


def test_checking_a_key_needs_sign_in(repo: FakeRepository) -> None:
    openai = OpenAI()
    client = make_client(repo, openai, signed_in=False)
    assert client.post("/api/v1/openai-key/check", headers=KEY).status_code == 401
    assert not openai.requests


def test_the_browser_may_send_the_key_header(repo: FakeRepository) -> None:
    response = make_client(repo, OpenAI()).options(
        "/api/v1/openai-key/check",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "x-openai-key",
        },
    )
    assert response.status_code == 200
