"""A hint for any interview question (#181)."""

import asyncio
import json
import uuid

import httpx
import pytest
from fastapi.testclient import TestClient

from app.auth import current_user
from app.config import Settings
from app.hints import HintClient, HintError, get_hint_client
from app.main import create_app
from app.openai_key import RequestSettingsDep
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


PASSED = {"gives_answer": False, "points_to_first_step": True}


def is_check(request: httpx.Request) -> bool:
    return "You check a hint" in json.loads(request.content)["instructions"]


class OpenAI:
    """Writes hints (``requests``), and passes them unless told otherwise (``checks``)."""

    def __init__(self, reply: httpx.Response | None = None, check: httpx.Response | None = None):
        self.reply = reply
        self.check = check
        self.requests: list[httpx.Request] = []
        self.checks: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if is_check(request):
            self.checks.append(request)
            return self.check or responses_api_reply(PASSED)
        self.requests.append(request)
        return self.reply or responses_api_reply(f"Hint {len(self.requests)}: name the states.")


def make_client(repo: FakeRepository, openai, *, user=ALICE, **settings) -> TestClient:
    app = create_app(Settings(environment="test", openai_api_key=None, **settings))
    app.dependency_overrides[get_repository] = lambda: repo
    app.dependency_overrides[current_user] = lambda: user

    def client(settings: RequestSettingsDep):
        made = get_hint_client(settings)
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
    # Checked before it is stored, by a model that works the question out itself.
    [check] = openai.checks
    asked = json.loads(check.content)["input"]
    assert "Expected flips to HH?" in asked and "Hint 1: name the states." in asked
    # Both run on the student's own account: neither is told the answer.
    assert "SECRET" not in (request.content + check.content).decode()
    # Nor kept there, where a refused hint could be read.
    assert [json.loads(r.content)["store"] for r in (request, check)] == [False, False]


@pytest.mark.parametrize(
    "check",
    [
        responses_api_reply({"gives_answer": True, "points_to_first_step": True}),
        responses_api_reply({"gives_answer": False, "points_to_first_step": False}),
        responses_api_reply({"gives_answer": 0, "points_to_first_step": 1}),
        responses_api_reply({}),
        responses_api_reply("fine by me"),
        httpx.Response(500),
    ],
    ids=["gives the answer", "no first step", "not booleans", "no verdict", "not json", "failed"],
)
def test_a_hint_that_fails_its_check_is_not_given_or_stored(
    repo: FakeRepository, check: httpx.Response
) -> None:
    giveaway = responses_api_reply("The expected number of flips is 6.")
    client = make_client(repo, OpenAI(giveaway, check))
    session_id = start(client)
    refused = ask(client, session_id)
    assert refused.status_code == 502
    assert "flips is 6" not in refused.text
    assert not repo.hints and not repo.pending_hints
    # Asked again, it is written anew.
    again = ask(make_client(repo, OpenAI()), session_id)
    assert again.json() == {"hint": "Hint 1: name the states."}


@pytest.mark.parametrize(
    ("verdict", "why"),
    [
        ({"gives_answer": True, "points_to_first_step": True}, "it gave the answer away"),
        ({"gives_answer": False, "points_to_first_step": False}, "it gave nothing concrete"),
    ],
)
def test_a_refused_hint_is_written_once_more(repo: FakeRepository, verdict: dict, why: str) -> None:
    openai = OpenAI()

    def refuses_the_first(request: httpx.Request) -> httpx.Response:
        openai.check = None if openai.checks else responses_api_reply(verdict)
        return openai(request)

    client = make_client(repo, refuses_the_first)
    session_id = start(client)
    response = ask(client, session_id)
    assert (response.status_code, response.json()) == (200, {"hint": "Hint 2: name the states."})
    first, second = (json.loads(r.content)["input"] for r in openai.requests)
    assert "refused" not in first
    assert why in second and "Hint 1: name the states." in second
    # The new one is checked on its own, and only it is stored; it counts as one request.
    assert "Hint 1" not in json.loads(openai.checks[1].content)["input"]
    assert ask(client, session_id).json() == response.json()
    assert len(openai.requests) == 2 and len(repo.hint_requests) == 1


def test_a_hint_refused_twice_is_not_given(repo: FakeRepository) -> None:
    openai = OpenAI(check=responses_api_reply({"gives_answer": True, "points_to_first_step": True}))
    client = make_client(repo, openai)
    assert ask(client, start(client)).status_code == 502
    assert len(openai.requests) == len(openai.checks) == 2


async def test_the_second_hint_shares_the_time_left(monkeypatch: pytest.MonkeyPatch) -> None:
    """60 of the 100 seconds go on the first, so 50 more end the second."""
    loop = asyncio.get_running_loop()
    real, passed = loop.time, 0
    monkeypatch.setattr(loop, "time", lambda: real() + passed)
    writes: list[str] = []

    async def slow(request: httpx.Request) -> httpx.Response:
        nonlocal passed
        if is_check(request):
            return responses_api_reply({"gives_answer": True, "points_to_first_step": True})
        writes.append("started")
        passed += 60 if len(writes) == 1 else 50
        if len(writes) == 2:
            try:
                await asyncio.sleep(1)  # a limit of its own would let it answer
            except asyncio.CancelledError:
                writes.append("cancelled")
                raise
        return responses_api_reply("The answer is 6.")

    hints = HintClient(
        Settings(environment="test", openai_api_key="sk-x"), httpx.MockTransport(slow)
    )
    with pytest.raises(HintError, match="reach OpenAI"):
        await hints.write(PLAIN, seconds=100)
    assert writes == ["started", "started", "cancelled"]


def test_the_check_lets_a_hint_name_the_idea_to_start_from(repo: FakeRepository) -> None:
    openai = OpenAI()
    client = make_client(repo, openai)
    ask(client, start(client))
    rules = json.loads(openai.checks[0].content)["instructions"]
    assert "That alone never gives the answer away" in rules
    assert "states the conclusion, the result, a number or formula that settles it" in rules


def test_asking_again_returns_the_same_hint_without_a_second_call(repo: FakeRepository) -> None:
    openai = OpenAI()
    client = make_client(repo, openai)
    session_id = start(client)
    first, second = ask(client, session_id), ask(client, session_id)
    assert first.json() == second.json()
    assert len(openai.requests) == 1
    # Another interview gets its own.
    assert ask(client, start(client)).json() != first.json()


@pytest.mark.parametrize("first_fails", [False, True])
async def test_two_requests_at_once_make_one_call_unless_it_fails(
    repo: FakeRepository, monkeypatch: pytest.MonkeyPatch, first_fails: bool
) -> None:
    monkeypatch.setattr("app.routers.sessions.HINT_POLL_SECONDS", 0)
    calling, answer_now = asyncio.Event(), asyncio.Event()
    calls = 0

    async def openai(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        if is_check(request):
            return responses_api_reply(PASSED)
        calls += 1
        if calls == 1:
            calling.set()
            await answer_now.wait()
            if first_fails:
                return httpx.Response(500)
        return responses_api_reply(f"Hint {calls}.")

    # With one place left, the second isn't refused: it takes none.
    client = make_client(repo, openai, hints_per_user_hour=2 if first_fails else 1)
    url = f"/api/v1/sessions/{start(client)}/questions/{PLAIN.id}/hint"
    transport = httpx.ASGITransport(app=client.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        first = asyncio.create_task(http.post(url, headers=KEY))
        await calling.wait()
        second = asyncio.create_task(http.post(url, headers=KEY))
        await asyncio.sleep(0.05)
        assert calls == 1 and not second.done()
        answer_now.set()
        replies = await asyncio.wait_for(asyncio.gather(first, second), 5)
    if first_fails:
        assert [r.status_code for r in replies] == [502, 200]
        assert calls == 2
    else:
        assert [r.json() for r in replies] == [{"hint": "Hint 1."}] * 2
        assert calls == len(repo.hint_requests) == 1


async def test_a_hint_written_late_still_reaches_the_request_waiting_for_it(
    repo: FakeRepository, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Past 0.1 s there is too little time left to start writing one, not to wait for one.
    monkeypatch.setattr("app.routers.sessions.HINT_POLL_SECONDS", 0.01)
    monkeypatch.setattr("app.routers.sessions.HINT_SECONDS", 5)
    monkeypatch.setattr("app.routers.sessions.HINT_WRITE_SECONDS", 4.9)
    calling, answer_now = asyncio.Event(), asyncio.Event()

    async def openai(request: httpx.Request) -> httpx.Response:
        calling.set()
        await answer_now.wait()
        return responses_api_reply(PASSED if is_check(request) else "Name the states.")

    client = make_client(repo, openai)
    url = f"/api/v1/sessions/{start(client)}/questions/{PLAIN.id}/hint"
    transport = httpx.ASGITransport(app=client.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        first = asyncio.create_task(http.post(url, headers=KEY))
        await calling.wait()
        second = asyncio.create_task(http.post(url, headers=KEY))
        await asyncio.sleep(0.3)
        assert not second.done()
        answer_now.set()
        replies = await asyncio.gather(first, second)
    assert [r.json() for r in replies] == [{"hint": "Name the states."}] * 2
    assert len(repo.hint_requests) == 1


def test_waiting_for_another_request_ends_in_time_to_answer(
    repo: FakeRepository, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.routers.sessions.HINT_POLL_SECONDS", 0.01)
    monkeypatch.setattr("app.routers.sessions.HINT_SECONDS", 0.1)
    openai = OpenAI()
    client = make_client(repo, openai)
    session_id = start(client)
    repo.pending_hints.add((uuid.UUID(session_id), PLAIN.id))
    assert ask(client, session_id).status_code == 502
    assert not openai.requests and not repo.hint_requests


async def test_writing_and_checking_share_the_time_left() -> None:
    async def slow(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.06)
        return responses_api_reply(PASSED if is_check(request) else "Name the states.")

    hints = HintClient(
        Settings(environment="test", openai_api_key="sk-x"), httpx.MockTransport(slow)
    )
    assert await hints.write(PLAIN, seconds=5) == "Name the states."
    with pytest.raises(HintError):
        await hints.write(PLAIN, seconds=0.1)


def test_a_request_that_lapsed_gives_the_hint_stored_first(repo: FakeRepository) -> None:
    client = make_client(repo, OpenAI())
    session_id = start(client)

    def other_finished_first(request: httpx.Request) -> httpx.Response:
        repo.hints[(uuid.UUID(session_id), PLAIN.id)] = "The other one."
        return responses_api_reply(PASSED if is_check(request) else "This one.")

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
        (httpx.Response(200, json={"output": None}), 502),
        (httpx.Response(200, json=["output"]), 502),
        (httpx.Response(200, json={"output": ["text"]}), 502),
        (
            httpx.Response(
                200, json={"output": [{"type": "message", "content": [{"type": "output_text"}]}]}
            ),
            502,
        ),
        (
            httpx.Response(
                200,
                json={
                    "output": [{"type": "message", "content": [{"type": "output_text", "text": 6}]}]
                },
            ),
            502,
        ),
        (responses_api_reply("  "), 502),
        (responses_api_reply("x" * 601), 502),
    ],
    ids=["rejected key", "rate limited", "not json", "no text", "null output", "a list"]
    + ["not items", "no text field", "text not text", "blank", "too long for a hint"],
)
def test_an_openai_failure_stores_nothing(
    repo: FakeRepository, reply: httpx.Response, status: int
) -> None:
    client = make_client(repo, OpenAI(reply))
    assert ask(client, start(client)).status_code == status
    assert not repo.hints and not repo.pending_hints


def test_without_a_key_is_503_and_not_counted(repo: FakeRepository) -> None:
    client = make_client(repo, OpenAI())
    assert ask(client, start(client), headers={}).status_code == 503
    assert not repo.hint_requests
