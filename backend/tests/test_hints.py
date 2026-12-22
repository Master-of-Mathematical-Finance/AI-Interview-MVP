"""A hint for any interview question (#181)."""

import json
import uuid

import httpx
import pytest
from fastapi import Request
from fastapi.testclient import TestClient

from app.auth import current_user
from app.config import Settings
from app.hints import get_hint_client
from app.main import create_app
from app.repository import get_repository
from app.schemas import Question
from tests.fakes import FakeRepository
from tests.test_scoring import responses_api_reply
from tests.test_sessions_api import ALICE, BOB, RISK, TRADING

KEY = {"X-OpenAI-Key": "sk-student-hint-key"}
TEASER = Question(
    id=uuid.uuid4(), topic="brainteasers", difficulty=None, prompt="Two ropes.", hint="Both ends."
)
PLAIN = Question(
    id=uuid.uuid4(),
    topic="quant",
    difficulty=None,
    prompt="Expected flips to HH?",
    solution="SECRET SOLUTION",
)
OTHER = Question(id=uuid.uuid4(), topic="risk", difficulty=None, prompt="What is VaR?")


@pytest.fixture
def repo() -> FakeRepository:
    repo = FakeRepository()
    repo.tracks = [TRADING, RISK]
    repo.questions = [(TEASER, {"trading"}), (PLAIN, {"trading"}), (OTHER, {"risk"})]
    repo.reference_answers[PLAIN.id] = ("SECRET ANSWER", ["SECRET RUBRIC"])
    return repo


class OpenAI:
    def __init__(self, reply: httpx.Response | None = None):
        self.reply = reply
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.reply or responses_api_reply(f"Hint {len(self.requests)}: name the states.")


def make_client(repo: FakeRepository, openai, *, user=ALICE, **settings) -> TestClient:
    app = create_app(Settings(environment="test", openai_api_key=None, **settings))
    app.dependency_overrides[get_repository] = lambda: repo
    app.dependency_overrides[current_user] = lambda: user

    def client(request: Request):
        made = get_hint_client(request)
        made.transport = httpx.MockTransport(openai)
        return made

    app.dependency_overrides[get_hint_client] = client
    return TestClient(app)


def start(client: TestClient) -> str:
    return client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()["id"]


def ask(client: TestClient, session_id: str, question: Question = PLAIN, headers=KEY):
    return client.post(
        f"/api/v1/sessions/{session_id}/questions/{question.id}/hint", headers=headers
    )


def test_a_stored_hint_is_returned_without_openai_or_a_key(repo: FakeRepository) -> None:
    openai = OpenAI()
    client = make_client(repo, openai)
    response = ask(client, start(client), TEASER, headers={})
    assert (response.status_code, response.json()) == (200, {"hint": "Both ends."})
    assert not openai.requests and not repo.hint_requests


def test_a_question_without_one_gets_a_generated_hint(repo: FakeRepository) -> None:
    openai = OpenAI()
    client = make_client(repo, openai)
    response = ask(client, start(client))
    assert (response.status_code, response.json()) == (200, {"hint": "Hint 1: name the states."})
    [request] = openai.requests
    assert request.url.path == "/v1/responses"
    assert request.headers["authorization"] == "Bearer sk-student-hint-key"
    body = json.loads(request.content)
    assert "Expected flips to HH?" in body["input"]
    assert "points to the first step" in body["instructions"]
    assert "Never state the answer" in body["instructions"]
    # What it could give away, it is never told.
    assert "SECRET" not in request.content.decode()


def test_asking_again_returns_the_same_hint_without_a_second_call(repo: FakeRepository) -> None:
    openai = OpenAI()
    client = make_client(repo, openai)
    session_id = start(client)
    first, second = ask(client, session_id), ask(client, session_id)
    assert first.json() == second.json()
    assert len(openai.requests) == 1
    # Another interview gets its own.
    assert ask(client, start(client)).json() != first.json()


def test_two_requests_at_once_get_the_same_hint(repo: FakeRepository) -> None:
    client = make_client(repo, OpenAI())
    session_id = start(client)

    def other_finished_first(request: httpx.Request) -> httpx.Response:
        repo.hints[(uuid.UUID(session_id), PLAIN.id)] = "The other one."
        return responses_api_reply("This one.")

    response = ask(make_client(repo, other_finished_first), session_id)
    assert response.json() == {"hint": "The other one."}


def test_generated_hints_are_limited_per_student_per_hour(repo: FakeRepository) -> None:
    openai = OpenAI()
    client = make_client(repo, openai, hints_per_user_hour=2)
    session_id = start(client)
    assert ask(client, session_id).status_code == 200
    assert ask(client, start(client)).status_code == 200
    refused = ask(client, start(client))
    assert refused.status_code == 429
    assert int(refused.headers["Retry-After"]) > 0
    assert len(openai.requests) == 2
    # One already given, and a stored one, are still there; so is another student's.
    assert ask(client, session_id).status_code == 200
    assert ask(client, session_id, TEASER).status_code == 200
    bob = make_client(repo, openai, user=BOB, hints_per_user_hour=2)
    assert ask(bob, start(bob)).status_code == 200


def test_a_failed_generation_counts_and_can_be_tried_again(repo: FakeRepository) -> None:
    failing = make_client(repo, OpenAI(httpx.Response(500)), hints_per_user_hour=2)
    session_id = start(failing)
    assert ask(failing, session_id).status_code == 502
    working = make_client(repo, OpenAI(), hints_per_user_hour=2)
    assert ask(working, session_id).status_code == 200
    assert ask(working, start(working)).status_code == 429


@pytest.mark.parametrize("question", [PLAIN, TEASER])
def test_another_students_session_is_404(repo: FakeRepository, question: Question) -> None:
    openai = OpenAI()
    session_id = start(make_client(repo, openai))
    assert ask(make_client(repo, openai, user=BOB), session_id, question).status_code == 404
    assert not openai.requests


def test_a_question_outside_the_session_is_404(repo: FakeRepository) -> None:
    openai = OpenAI()
    client = make_client(repo, openai)
    assert ask(client, start(client), OTHER).status_code == 404
    assert ask(client, str(uuid.uuid4())).status_code == 404
    assert not openai.requests


@pytest.mark.parametrize(
    ("reply", "status"),
    [
        (httpx.Response(401), 424),
        (httpx.Response(429), 502),
        (httpx.Response(200, text="not json"), 502),
        (httpx.Response(200, json={"output": []}), 502),
        (responses_api_reply("  "), 502),
        (responses_api_reply("x" * 601), 502),
    ],
    ids=["rejected key", "rate limited", "not json", "no text", "blank", "too long for a hint"],
)
def test_an_openai_failure_stores_nothing(
    repo: FakeRepository, reply: httpx.Response, status: int
) -> None:
    client = make_client(repo, OpenAI(reply))
    assert ask(client, start(client)).status_code == status
    assert not repo.hints


def test_without_a_key_is_503_and_not_counted(repo: FakeRepository) -> None:
    client = make_client(repo, OpenAI())
    assert ask(client, start(client), headers={}).status_code == 503
    assert not repo.hint_requests
