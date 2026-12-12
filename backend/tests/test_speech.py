import json
import uuid

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.auth import current_user
from app.config import Settings
from app.main import create_app
from app.repository import get_repository
from app.schemas import Question
from app.speech import SpeechClient, get_speech_client, spoken_text
from tests.fakes import FakeRepository
from tests.test_sessions_api import ALICE, BOB, RISK, TRADING

API_KEY = "sk-test-speech-key"
MP3 = b"ID3\x04fake-mp3-bytes"


@pytest.fixture
def repo() -> FakeRepository:
    repo = FakeRepository()
    repo.tracks = [TRADING, RISK]
    repo.questions = [
        (
            Question(id=uuid.uuid4(), topic="quant", difficulty=None, prompt="Price $E[X]$."),
            {"trading"},
        ),
        (Question(id=uuid.uuid4(), topic="markets", difficulty=None, prompt="VaR?"), {"risk"}),
    ]
    return repo


def make_client(repo: FakeRepository, handler, *, key: str | None = API_KEY, user=ALICE):
    settings = Settings(environment="test", openai_api_key=SecretStr(key) if key else None)
    app = create_app(settings)
    app.dependency_overrides[get_repository] = lambda: repo
    app.dependency_overrides[current_user] = lambda: user
    app.dependency_overrides[get_speech_client] = lambda: SpeechClient(
        settings, transport=httpx.MockTransport(handler)
    )
    return TestClient(app)


def ok(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, content=MP3, headers={"content-type": "audio/mpeg"})


def start(client: TestClient) -> str:
    return client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()["id"]


def trading_question(repo: FakeRepository) -> str:
    return next(str(q.id) for q, slugs in repo.questions if "trading" in slugs)


def test_reads_the_question_aloud_as_mp3(repo: FakeRepository) -> None:
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return ok(request)

    client = make_client(repo, handler)
    session_id = start(client)

    response = client.post(
        f"/api/v1/sessions/{session_id}/speech",
        json={"question_id": trading_question(repo), "voice": "coral", "intro": "first"},
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.content == MP3
    request = sent[0]
    assert request.url.path.endswith("/audio/speech")
    assert request.headers["authorization"] == f"Bearer {API_KEY}"
    payload = json.loads(request.content)
    assert payload["model"] == "gpt-4o-mini-tts"
    assert payload["voice"] == "coral"
    assert payload["response_format"] == "mp3"
    assert (
        payload["input"] == "Hi, thanks for joining. Let's get started. First question. Price E[X]."
    )


def test_question_outside_the_session_is_404(repo: FakeRepository) -> None:
    client = make_client(repo, ok)
    session_id = start(client)
    risk_only = next(str(q.id) for q, slugs in repo.questions if slugs == {"risk"})

    for question_id in (risk_only, str(uuid.uuid4())):
        response = client.post(
            f"/api/v1/sessions/{session_id}/speech", json={"question_id": question_id}
        )
        assert response.status_code == 404


def test_other_users_session_is_404(repo: FakeRepository) -> None:
    session_id = start(make_client(repo, ok))
    response = make_client(repo, ok, user=BOB).post(
        f"/api/v1/sessions/{session_id}/speech", json={"question_id": trading_question(repo)}
    )
    assert response.status_code == 404


@pytest.mark.parametrize(
    "body",
    [
        {"voice": "nova"},  # a text-to-speech voice the realtime interviewer lacks
        {"voice": ""},
        {"intro": "middle"},
        {"speed": 2},
    ],
)
def test_unknown_voice_or_options_are_422(repo: FakeRepository, body: dict) -> None:
    client = make_client(repo, ok)
    session_id = start(client)
    response = client.post(
        f"/api/v1/sessions/{session_id}/speech",
        json={"question_id": trading_question(repo), **body},
    )
    assert response.status_code == 422


def test_without_an_openai_key_is_503(repo: FakeRepository) -> None:
    client = make_client(repo, ok, key=None)
    session_id = start(client)
    response = client.post(
        f"/api/v1/sessions/{session_id}/speech", json={"question_id": trading_question(repo)}
    )
    assert response.status_code == 503


def test_upstream_error_is_502_without_details(repo: FakeRepository) -> None:
    client = make_client(repo, lambda r: httpx.Response(500, text="secret upstream detail"))
    session_id = start(client)
    response = client.post(
        f"/api/v1/sessions/{session_id}/speech", json={"question_id": trading_question(repo)}
    )
    assert response.status_code == 502
    assert "secret" not in response.text


def test_ends_db_transaction_before_calling_openai(repo: FakeRepository) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        repo.events.append("openai")
        return ok(request)

    client = make_client(repo, handler)
    session_id = start(client)
    client.post(
        f"/api/v1/sessions/{session_id}/speech", json={"question_id": trading_question(repo)}
    )

    assert repo.events[-2:] == ["release", "openai"]


@pytest.mark.parametrize(
    ("intro", "lead"),
    [("none", ""), ("next", "Thanks. Next question. "), ("last", "Thanks. Last question. ")],
)
def test_spoken_text_intros(intro, lead) -> None:
    q = Question(id=uuid.uuid4(), topic="quant", difficulty=None, prompt="Why?")
    assert spoken_text(q, intro) == f"{lead}Why?"


def test_spoken_text_reads_brain_teasers_as_plain_words() -> None:
    q = Question(
        id=uuid.uuid4(),
        topic="brainteasers",
        difficulty=3,
        source="brainteaser",
        title="Ants",
        prompt="<p>Three ants &amp; a <strong>triangle</strong>: is $p &lt; 1/2$?</p>",
    )
    assert spoken_text(q, "none") == "Ants. Three ants & a triangle : is p < 1/2?"


@pytest.mark.parametrize(
    "voice",
    ["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"],
)
def test_reads_aloud_in_every_realtime_voice(repo: FakeRepository, voice: str) -> None:
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return ok(request)

    client = make_client(repo, handler)
    session_id = start(client)
    response = client.post(
        f"/api/v1/sessions/{session_id}/speech",
        json={"question_id": trading_question(repo), "voice": voice},
    )
    assert response.status_code == 200
    assert json.loads(sent[0].content)["voice"] == voice


def test_the_default_voice_is_marin(repo: FakeRepository) -> None:
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return ok(request)

    client = make_client(repo, handler)
    session_id = start(client)
    client.post(
        f"/api/v1/sessions/{session_id}/speech", json={"question_id": trading_question(repo)}
    )
    assert json.loads(sent[0].content)["voice"] == "marin"
