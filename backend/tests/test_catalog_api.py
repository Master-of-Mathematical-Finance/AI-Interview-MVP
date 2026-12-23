"""Question bank catalog, solved/saved marks, profile and submissions (issue #54)."""

import uuid

import pytest
from fastapi.testclient import TestClient

from app.auth import CurrentUser, current_user
from app.config import Settings
from app.main import create_app
from app.repository import get_repository
from app.schemas import Question, Track
from tests.fakes import FakeRepository
from tests.test_sessions_api import ALICE, BOB

MIXED = Track(id=uuid.uuid4(), slug="mixed", name="Mixed", kind="topic", description="", position=0)
QUANT = Track(id=uuid.uuid4(), slug="quant", name="Quant", kind="topic", description="", position=5)
CODING = Track(
    id=uuid.uuid4(), slug="coding", name="Coding", kind="topic", description="", position=6
)
EMPTY = Track(id=uuid.uuid4(), slug="trading", name="Trading", kind="role", description=None)

ASKED = Question(
    id=uuid.uuid4(),
    topic="quant",
    difficulty=None,
    prompt="What's the expected number of flips to get two heads?",
    slug="iq-rbc-001",
    source="interview",
    firm="RBC",
    role="Quant Analyst Intern",
    round="Round 2",
)
ASKED_AGAIN = ASKED.model_copy(
    update={"id": uuid.uuid4(), "slug": "iq-aon-002", "firm": "AON", "topic": "coding"}
)
MOCK = Question(
    id=uuid.uuid4(),
    topic="quant",
    difficulty=None,
    prompt="Explain Ito",
    slug="mq-1",
    source="mock",
)
TEASER = Question(
    id=uuid.uuid4(),
    topic="brainteasers",
    difficulty=1,
    prompt="100 lockers",
    slug="lockers",
    source="brainteaser",
    title="The 100 lockers",
    hint="Count divisors.",
    solution="<p>Perfect squares.</p>",
    follow_ups=["Which lockers have been toggled exactly twice?"],
)


@pytest.fixture
def repo() -> FakeRepository:
    repo = FakeRepository()
    repo.tracks = [QUANT, EMPTY, CODING, MIXED]
    repo.questions = [
        (ASKED, {"mixed", "quant"}),
        (ASKED_AGAIN, {"mixed", "coding"}),
        (MOCK, {"mixed", "quant"}),
        (TEASER, {"mixed"}),
    ]
    repo.reference_answers[ASKED.id] = ("Six flips", ["Sets up states"])
    return repo


@pytest.fixture
def make_client(repo: FakeRepository):
    def _make(user: CurrentUser | None = ALICE) -> TestClient:
        app = create_app(Settings(environment="test"))
        app.dependency_overrides[get_repository] = lambda: repo
        if user is not None:
            app.dependency_overrides[current_user] = lambda: user
        return TestClient(app)

    return _make


@pytest.fixture
def client(make_client) -> TestClient:
    return make_client()


# --- catalog ---------------------------------------------------------------


def test_interview_questions_carry_firm_role_and_round(client: TestClient) -> None:
    response = client.get("/api/v1/questions", params={"source": "interview"})

    assert response.status_code == 200
    body = response.json()
    assert [q["slug"] for q in body] == ["iq-rbc-001", "iq-aon-002"]
    first = body[0]
    assert (first["firm"], first["role"], first["round"]) == (
        "RBC",
        "Quant Analyst Intern",
        "Round 2",
    )
    assert first["source"] == "interview"
    assert "reference_answer" not in first and "rubric" not in first


def test_questions_filter_by_several_sources_and_topic(client: TestClient) -> None:
    both = client.get("/api/v1/questions", params=[("source", "interview"), ("source", "mock")])
    quant = client.get("/api/v1/questions", params={"topic": "quant", "source": "mock"})

    assert {q["slug"] for q in both.json()} == {"iq-rbc-001", "iq-aon-002", "mq-1"}
    assert [q["slug"] for q in quant.json()] == ["mq-1"]


def test_unknown_source_is_422(client: TestClient) -> None:
    assert client.get("/api/v1/questions", params={"source": "secret"}).status_code == 422


def test_brain_teasers_show_title_hint_and_solution(client: TestClient) -> None:
    teaser = client.get("/api/v1/questions", params={"source": "brainteaser"}).json()[0]

    assert teaser["title"] == "The 100 lockers"
    assert teaser["hint"] == "Count divisors."
    assert teaser["solution"] == "<p>Perfect squares.</p>"


def test_questions_carry_follow_ups_defaulting_to_empty(client: TestClient) -> None:
    teaser = client.get("/api/v1/questions", params={"source": "brainteaser"}).json()[0]
    mock = client.get("/api/v1/questions", params={"source": "mock"}).json()[0]

    assert teaser["follow_ups"] == ["Which lockers have been toggled exactly twice?"]
    assert mock["follow_ups"] == []


def test_tracks_skip_empty_ones_in_position_order_with_counts(client: TestClient) -> None:
    tracks = client.get("/api/v1/tracks").json()

    assert [(t["slug"], t["question_count"]) for t in tracks] == [
        ("mixed", 4),
        ("quant", 2),
        ("coding", 1),
    ]


def test_catalog_summary_is_public(make_client) -> None:
    response = make_client(user=None).get("/api/v1/catalog/summary")

    assert response.status_code == 200
    assert response.json() == {
        "interview_questions": 2,
        "brain_teasers": 1,
        "firms": ["AON", "RBC"],
    }


# --- profile ---------------------------------------------------------------


def test_me_includes_name_and_cohort(client: TestClient, repo: FakeRepository) -> None:
    repo.profiles[ALICE.id] = {"display_name": "Alice", "cohort": "MMF ’27"}

    assert client.get("/api/v1/me").json() == {
        "id": str(ALICE.id),
        "email": ALICE.email,
        "display_name": "Alice",
        "cohort": "MMF ’27",
    }


# --- marks -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("get", "/api/v1/me/marks"),
        ("put", f"/api/v1/me/marks/{uuid.uuid4()}"),
        ("post", "/api/v1/submissions"),
    ],
)
def test_student_endpoints_require_auth(make_client, method: str, path: str) -> None:
    assert getattr(make_client(user=None), method)(path).status_code == 401


def test_marking_solved_then_saved_keeps_both(client: TestClient) -> None:
    path = f"/api/v1/me/marks/{ASKED.id}"

    solved = client.put(path, json={"solved": True})
    saved = client.put(path, json={"saved": True})

    assert solved.status_code == 200 and solved.json()["solved"] is True
    assert saved.json()["solved"] is True and saved.json()["saved"] is True
    assert saved.json()["solved_at"] == solved.json()["solved_at"]


def test_unmarking_clears_and_drops_from_the_list(client: TestClient) -> None:
    path = f"/api/v1/me/marks/{ASKED.id}"
    client.put(path, json={"solved": True})

    cleared = client.put(path, json={"solved": False})

    assert cleared.json()["solved"] is False and cleared.json()["solved_at"] is None
    assert client.get("/api/v1/me/marks").json() == []


def test_marks_are_per_student(make_client) -> None:
    alice, bob = make_client(ALICE), make_client(BOB)
    alice.put(f"/api/v1/me/marks/{ASKED.id}", json={"saved": True})
    bob.put(f"/api/v1/me/marks/{TEASER.id}", json={"solved": True})

    assert [m["question_id"] for m in alice.get("/api/v1/me/marks").json()] == [str(ASKED.id)]
    assert [m["question_id"] for m in bob.get("/api/v1/me/marks").json()] == [str(TEASER.id)]


def test_marking_an_unknown_question_is_404(client: TestClient) -> None:
    response = client.put(f"/api/v1/me/marks/{uuid.uuid4()}", json={"solved": True})

    assert response.status_code == 404


def test_marks_reject_unknown_fields(client: TestClient) -> None:
    response = client.put(f"/api/v1/me/marks/{ASKED.id}", json={"solved": True, "user_id": "x"})

    assert response.status_code == 422


# --- submissions -------------------------------------------------------------

SUBMISSION = {
    "title": "Two heads in a row",
    "prompt": "Expected flips until HH?",
    "topic": "quant",
    "firm": "RBC Capital Markets",
    "role": "Quant Trader Intern",
    "round": "Superday",
    "difficulty": "medium",
    "solution": "Six.",
    "follow_ups": ["What about HT?", "  "],
    "year_asked": 2026,
    "cohort": "MMF ’27",
    "anonymous": True,
}


def test_a_submission_joins_the_bank_at_once(make_client, repo: FakeRepository) -> None:
    response = make_client(ALICE).post("/api/v1/submissions", json=SUBMISSION)

    assert response.status_code == 201
    assert response.json()["status"] == "accepted"
    owner, stored = repo.submissions[0]
    assert owner == ALICE.id
    assert stored.firm == "RBC Capital Markets"
    assert stored.follow_ups == ["What about HT?"]
    # Another student sees it.
    listed = make_client(BOB).get("/api/v1/questions?source=interview").json()
    [added] = [q for q in listed if q["id"] == response.json()["id"]]
    for field in ("prompt", "topic", "firm", "role", "round"):
        assert added[field] == SUBMISSION[field]


def test_neither_the_response_nor_the_bank_says_who_sent_it(client: TestClient) -> None:
    created = client.post("/api/v1/submissions", json=SUBMISSION | {"anonymous": False})
    assert set(created.json()) == {"id", "status", "created_at"}
    listed = client.get("/api/v1/questions")
    for sent in (str(ALICE.id), ALICE.email, SUBMISSION["cohort"], SUBMISSION["solution"]):
        assert sent not in created.text
        assert sent not in listed.text


def test_a_question_already_in_the_bank_is_409(client: TestClient, repo: FakeRepository) -> None:
    client.post("/api/v1/submissions", json=SUBMISSION)
    again = client.post("/api/v1/submissions", json=SUBMISSION)
    assert again.status_code == 409
    assert again.json()["detail"] == "This question is already in the bank for this firm."
    assert len(repo.submissions) == 1


def test_a_student_can_add_ten_questions_a_day(client: TestClient, repo: FakeRepository) -> None:
    for n in range(10):
        sent = client.post("/api/v1/submissions", json=SUBMISSION | {"prompt": f"Question {n}?"})
        assert sent.status_code == 201
    refused = client.post("/api/v1/submissions", json=SUBMISSION)
    assert refused.status_code == 429
    assert refused.json()["detail"] == "You can add 10 questions a day. Try again later."
    assert refused.headers["Retry-After"] == "3600"
    assert len(repo.submissions) == 10


@pytest.mark.parametrize(
    "change",
    [
        {"prompt": "   "},
        {"title": ""},
        {"firm": ""},
        {"topic": "astrology"},
        {"prompt": "x" * 5001},
        {"follow_ups": ["x"] * 11},
        {"difficulty": "impossible"},
        {"status": "accepted"},
    ],
)
def test_submission_validation(client: TestClient, change: dict) -> None:
    assert client.post("/api/v1/submissions", json=SUBMISSION | change).status_code == 422
