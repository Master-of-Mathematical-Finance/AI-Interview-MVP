import uuid

import pytest
from fastapi.testclient import TestClient

from app.auth import CurrentUser, current_user
from app.config import Settings
from app.main import create_app
from app.repository import get_repository
from app.schemas import Question, Track
from tests.fakes import FakeRepository

ALICE = CurrentUser(id=uuid.UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"), email="alice@utoronto.ca")
BOB = CurrentUser(id=uuid.UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"), email="bob@utoronto.ca")

TRADING = Track(id=uuid.uuid4(), slug="trading", name="Trading", kind="role", description=None)
RISK = Track(id=uuid.uuid4(), slug="risk", name="Risk", kind="role", description="Risk roles")


@pytest.fixture
def repo() -> FakeRepository:
    repo = FakeRepository()
    repo.tracks = [TRADING, RISK]
    repo.questions = [
        (
            Question(id=uuid.uuid4(), topic="probability", difficulty=2, prompt="Coin flips"),
            {"trading", "risk"},
        ),
        (
            Question(id=uuid.uuid4(), topic="derivatives", difficulty=3, prompt="Put-call parity"),
            {"trading"},
        ),
        (Question(id=uuid.uuid4(), topic="risk", difficulty=2, prompt="VaR"), {"risk"}),
    ]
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


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("get", "/api/v1/tracks"),
        ("get", "/api/v1/questions"),
        ("post", "/api/v1/sessions"),
        ("get", f"/api/v1/sessions/{uuid.uuid4()}"),
        ("post", f"/api/v1/sessions/{uuid.uuid4()}/turns"),
        ("get", f"/api/v1/sessions/{uuid.uuid4()}/turns"),
    ],
)
def test_endpoints_require_auth(make_client, method: str, path: str) -> None:
    response = getattr(make_client(user=None), method)(path)

    assert response.status_code == 401


def test_list_tracks(client: TestClient) -> None:
    response = client.get("/api/v1/tracks")

    assert response.status_code == 200
    assert [t["slug"] for t in response.json()] == ["risk", "trading"]


def test_list_questions_filters(client: TestClient) -> None:
    by_track = client.get("/api/v1/questions", params={"track": "trading"}).json()
    by_topic = client.get("/api/v1/questions", params={"topic": "risk"}).json()
    combined = client.get("/api/v1/questions", params={"track": "trading", "difficulty": 3}).json()

    assert {q["prompt"] for q in by_track} == {"Coin flips", "Put-call parity"}
    assert [q["prompt"] for q in by_topic] == ["VaR"]
    assert [q["prompt"] for q in combined] == ["Put-call parity"]


def test_questions_do_not_expose_answers_or_rubric(client: TestClient) -> None:
    question = client.get("/api/v1/questions").json()[0]

    assert "reference_answer" not in question and "rubric" not in question


def test_questions_reject_out_of_range_difficulty(client: TestClient) -> None:
    assert client.get("/api/v1/questions", params={"difficulty": 9}).status_code == 422


def test_create_session(client: TestClient, repo: FakeRepository) -> None:
    response = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)})

    assert response.status_code == 201
    body = response.json()
    assert body["track_id"] == str(TRADING.id)
    assert body["mode"] == "voice"
    assert body["status"] == "active"
    owner, _ = repo.sessions[uuid.UUID(body["id"])]
    assert owner == ALICE.id


def test_realtime_secrets_are_no_longer_minted(client: TestClient) -> None:
    session = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()

    response = client.post(f"/api/v1/sessions/{session['id']}/realtime-secret")

    assert response.status_code == 404


def test_create_session_unknown_track_is_422(client: TestClient) -> None:
    response = client.post("/api/v1/sessions", json={"track_id": str(uuid.uuid4())})

    assert response.status_code == 422


def test_get_own_session(client: TestClient) -> None:
    created = client.post(
        "/api/v1/sessions", json={"track_id": str(RISK.id), "mode": "text"}
    ).json()

    response = client.get(f"/api/v1/sessions/{created['id']}")

    assert response.status_code == 200
    assert response.json()["mode"] == "text"


def test_other_users_session_is_404(make_client) -> None:
    created = make_client(ALICE).post("/api/v1/sessions", json={"track_id": str(RISK.id)}).json()
    bob = make_client(BOB)

    assert bob.get(f"/api/v1/sessions/{created['id']}").status_code == 404
    turns = {"turns": [{"speaker": "candidate", "content": "hi"}]}
    assert bob.post(f"/api/v1/sessions/{created['id']}/turns", json=turns).status_code == 404
    assert bob.get(f"/api/v1/sessions/{created['id']}/turns").status_code == 404


def test_add_turns(client: TestClient, repo: FakeRepository) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    payload = {
        "turns": [
            {"speaker": "interviewer", "content": "What is 100! trailing zeros?"},
            {"speaker": "candidate", "content": "24"},
        ]
    }

    response = client.post(f"/api/v1/sessions/{created['id']}/turns", json=payload)

    assert response.status_code == 201
    assert response.json() == {"count": 2}
    assert [t.content for t in repo.turns[uuid.UUID(created["id"])]] == [
        "What is 100! trailing zeros?",
        "24",
    ]


def test_list_turns_in_order(client: TestClient) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    assert client.get(f"/api/v1/sessions/{created['id']}/turns").json() == []
    client.post(
        f"/api/v1/sessions/{created['id']}/turns",
        json={"turns": [{"speaker": "interviewer", "content": "Q1"}]},
    )
    client.post(
        f"/api/v1/sessions/{created['id']}/turns",
        json={"turns": [{"speaker": "candidate", "content": "A1"}]},
    )

    response = client.get(f"/api/v1/sessions/{created['id']}/turns")

    assert response.status_code == 200
    assert response.json() == [
        {
            "speaker": "interviewer",
            "content": "Q1",
            "question_id": None,
            "attempt_id": None,
            "kind": None,
            "began_at": None,
        },
        {
            "speaker": "candidate",
            "content": "A1",
            "question_id": None,
            "attempt_id": None,
            "kind": None,
            "began_at": None,
        },
    ]


def test_turns_keep_their_attempt(client: TestClient) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    attempt = str(uuid.uuid4())
    turns = [{"speaker": "candidate", "content": "A1", "attempt_id": attempt}]
    assert (
        client.post(f"/api/v1/sessions/{created['id']}/turns", json={"turns": turns}).status_code
        == 201
    )
    listed = client.get(f"/api/v1/sessions/{created['id']}/turns").json()
    assert listed == [
        {
            "speaker": "candidate",
            "content": "A1",
            "question_id": None,
            "attempt_id": attempt,
            "kind": None,
            "began_at": None,
        }
    ]


def test_turns_keep_their_kind(client: TestClient) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    turns = [
        {
            "speaker": "interviewer",
            "content": "Q1",
            "kind": "marker",
            "question_id": created["question_ids"][0],
        },
        {"speaker": "interviewer", "content": "Q1", "kind": "line"},
        {"speaker": "candidate", "content": "A1"},
        {
            "speaker": "interviewer",
            "content": "Explained.",
            "kind": "explained",
            "question_id": created["question_ids"][0],
            "attempt_id": str(uuid.uuid4()),
        },
    ]
    board = [
        {**turns[-1], "content": f"A {kind}.", "kind": kind, "attempt_id": str(uuid.uuid4())}
        for kind in ("hint", "point")
    ]
    turns += board
    url = f"/api/v1/sessions/{created['id']}/turns"
    assert client.post(url, json={"turns": turns}).status_code == 201
    saved = client.get(url).json()
    assert [t["kind"] for t in saved] == ["marker", "line", None, "explained", "hint", "point"]
    assert [{name: turn[name] for name in board[0]} for turn in saved[-2:]] == board


@pytest.mark.parametrize("kind", ["question", "", "MARKER", 1])
def test_an_unknown_turn_kind_is_422(client: TestClient, kind) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    turns = [{"speaker": "interviewer", "content": "Q1", "kind": kind}]
    response = client.post(f"/api/v1/sessions/{created['id']}/turns", json={"turns": turns})
    assert response.status_code == 422


@pytest.mark.parametrize("linked, speaker", [(False, "interviewer"), (True, "candidate")])
def test_a_marker_grading_would_ignore_is_422(
    client: TestClient, linked: bool, speaker: str
) -> None:
    """A marker says the interviewer put a question: it names the question."""
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    marker = {"speaker": speaker, "content": "Q1", "kind": "marker"}
    if linked:
        marker["question_id"] = created["question_ids"][0]
    response = client.post(f"/api/v1/sessions/{created['id']}/turns", json={"turns": [marker]})
    assert response.status_code == 422


@pytest.mark.parametrize("kind", ["explained", "hint", "point"])
@pytest.mark.parametrize("wrong", ["speaker", "question_id", "attempt_id"])
def test_an_explanation_or_point_that_is_not_the_interviewers_on_an_attempt_is_422(
    client: TestClient, wrong: str, kind: str
) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    record = {
        "speaker": "interviewer",
        "content": "Explained.",
        "kind": kind,
        "question_id": created["question_ids"][0],
        "attempt_id": str(uuid.uuid4()),
    }
    if wrong == "speaker":
        record["speaker"] = "candidate"
    else:
        del record[wrong]
    response = client.post(f"/api/v1/sessions/{created['id']}/turns", json={"turns": [record]})
    assert response.status_code == 422


def test_turns_keep_when_they_began(client: TestClient) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    url = f"/api/v1/sessions/{created['id']}/turns"
    turns = [
        {"speaker": "candidate", "content": "timed", "began_at": 1_765_000_000_000},
        {"speaker": "candidate", "content": "untimed"},
    ]

    assert client.post(url, json={"turns": turns}).status_code == 201

    assert [(t["content"], t["began_at"]) for t in client.get(url).json()] == [
        ("timed", 1_765_000_000_000),
        ("untimed", None),
    ]


@pytest.mark.parametrize("began_at", [0, 2**53 - 1])
def test_the_bounds_of_began_at_are_accepted(client: TestClient, began_at: int) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    url = f"/api/v1/sessions/{created['id']}/turns"
    turns = [{"speaker": "candidate", "content": "x", "began_at": began_at}]

    assert client.post(url, json={"turns": turns}).status_code == 201
    assert [t["began_at"] for t in client.get(url).json()] == [began_at]


def test_late_speech_reads_back_before_the_typed_answer(client: TestClient) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    url = f"/api/v1/sessions/{created['id']}/turns"
    attempt = str(uuid.uuid4())
    question = str(uuid.uuid4())

    def turn(speaker: str, content: str, began_at: int | None) -> dict:
        return {
            "speaker": speaker,
            "content": content,
            "question_id": question,
            "attempt_id": attempt,
            "began_at": began_at,
        }

    # The typed answer is saved first; the speech that began before it comes later.
    client.post(
        url, json={"turns": [turn("interviewer", "Q", None), turn("candidate", "typed", 2000)]}
    )
    client.post(url, json={"turns": [turn("candidate", "spoken", 1000)]})

    assert [t["content"] for t in client.get(url).json()] == ["Q", "spoken", "typed"]


def test_a_batch_already_stored_is_stored_once(client: TestClient, repo: FakeRepository) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    url = f"/api/v1/sessions/{created['id']}/turns"
    batch = {"batch_id": str(uuid.uuid4()), "turns": [{"speaker": "candidate", "content": "A1"}]}

    first = client.post(url, json=batch)
    retry = client.post(url, json=batch)  # the first landed, but its answer was lost

    assert (first.status_code, first.json()) == (201, {"count": 1})
    assert (retry.status_code, retry.json()) == (201, {"count": 0})
    assert [t.content for t in repo.turns[uuid.UUID(created["id"])]] == ["A1"]
    # Another batch, or one without an id, is stored as usual.
    other = {"batch_id": str(uuid.uuid4()), "turns": [{"speaker": "candidate", "content": "A2"}]}
    assert client.post(url, json=other).json() == {"count": 1}
    plain = {"turns": [{"speaker": "candidate", "content": "A3"}]}
    assert client.post(url, json=plain).json() == {"count": 1}
    assert client.post(url, json=plain).json() == {"count": 1}
    assert [t.content for t in repo.turns[uuid.UUID(created["id"])]] == ["A1", "A2", "A3", "A3"]


def test_a_retry_of_a_stored_batch_succeeds_after_the_interview_finishes(
    client: TestClient, repo: FakeRepository
) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    url = f"/api/v1/sessions/{created['id']}/turns"
    batch = {"batch_id": str(uuid.uuid4()), "turns": [{"speaker": "candidate", "content": "A1"}]}
    assert client.post(url, json=batch).status_code == 201
    owner, session = repo.sessions[uuid.UUID(created["id"])]
    repo.sessions[session.id] = (owner, session.model_copy(update={"status": "completed"}))

    retry = client.post(url, json=batch)  # the first landed, then the interview ended
    assert (retry.status_code, retry.json()) == (201, {"count": 0})
    fresh = {"batch_id": str(uuid.uuid4()), "turns": [{"speaker": "candidate", "content": "A2"}]}
    assert client.post(url, json=fresh).status_code == 409
    assert [t.content for t in repo.turns[session.id]] == ["A1"]


def test_add_turns_to_finished_session_is_409(client: TestClient, repo: FakeRepository) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()
    owner, session = repo.sessions[uuid.UUID(created["id"])]
    repo.sessions[session.id] = (owner, session.model_copy(update={"status": "completed"}))

    response = client.post(
        f"/api/v1/sessions/{created['id']}/turns",
        json={"turns": [{"speaker": "candidate", "content": "late"}]},
    )

    assert response.status_code == 409


@pytest.mark.parametrize(
    "payload",
    [
        {"turns": []},
        {"turns": [{"speaker": "candidate", "content": ""}]},
        {"turns": [{"speaker": "narrator", "content": "x"}]},
        {"turns": [{"speaker": "candidate", "content": "x"}], "batch_id": "not-a-uuid"},
        {"turns": [{"speaker": "candidate", "content": "x", "attempt_id": "nope"}]},
        {"turns": [{"speaker": "candidate", "content": "x", "began_at": -1}]},
        {"turns": [{"speaker": "candidate", "content": "x", "began_at": 2**53}]},
        {"turns": [{"speaker": "candidate", "content": "x", "began_at": "soon"}]},
        # Not coerced into a time (strict): a string of digits, a float, a boolean.
        {"turns": [{"speaker": "candidate", "content": "x", "began_at": "1000"}]},
        {"turns": [{"speaker": "candidate", "content": "x", "began_at": 1000.0}]},
        {"turns": [{"speaker": "candidate", "content": "x", "began_at": True}]},
    ],
)
def test_add_turns_validates_payload(client: TestClient, payload: dict) -> None:
    created = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()

    response = client.post(f"/api/v1/sessions/{created['id']}/turns", json=payload)

    assert response.status_code == 422


# Focused drills: sessions on questions the student chose.
def trading_questions(repo: FakeRepository) -> list[str]:
    return [str(q.id) for q, slugs in repo.questions if "trading" in slugs]


def test_full_interview_stores_the_tracks_default_set(
    client: TestClient, repo: FakeRepository
) -> None:
    body = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()

    # Stored when created, so the scorer reads the set the interviewer asked.
    assert body["question_ids"] == trading_questions(repo)


def test_drill_on_chosen_questions_keeps_their_order(
    client: TestClient, repo: FakeRepository
) -> None:
    chosen = list(reversed(trading_questions(repo)))

    response = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_ids": chosen}
    )

    assert response.status_code == 201
    body = response.json()
    assert body["question_ids"] == chosen
    assert client.get(f"/api/v1/sessions/{body['id']}").json()["question_ids"] == chosen


async def test_drill_material_uses_only_the_chosen_questions(
    client: TestClient, repo: FakeRepository
) -> None:
    second = trading_questions(repo)[1]
    body = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_ids": [second]}
    ).json()

    session_id = uuid.UUID(body["id"])
    interview = await repo.get_interview_material(session_id=session_id)
    scoring = await repo.get_scoring_material(session_id=session_id)

    assert [str(q.id) for q in interview.questions] == [second]
    assert [str(q.id) for q in scoring.questions] == [second]


def test_drill_questions_must_belong_to_the_track(client: TestClient, repo: FakeRepository) -> None:
    risk_only = next(str(q.id) for q, slugs in repo.questions if slugs == {"risk"})

    response = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_ids": [risk_only]}
    )

    assert response.status_code == 422
    assert response.json()["detail"] == "Every question must belong to the chosen track"
    assert repo.sessions == {}


def test_unknown_question_is_422(client: TestClient) -> None:
    response = client.post(
        "/api/v1/sessions",
        json={"track_id": str(TRADING.id), "question_ids": [str(uuid.uuid4())]},
    )

    assert response.status_code == 422


def test_drill_size_and_duplicates_are_validated(client: TestClient) -> None:
    def create(ids: list[str]) -> int:
        return client.post(
            "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_ids": ids}
        ).status_code

    same = str(uuid.uuid4())
    assert create([same, same]) == 422
    assert create([str(uuid.uuid4()) for _ in range(21)]) == 422


def test_drill_may_hold_up_to_twenty_questions(client: TestClient, repo: FakeRepository) -> None:
    extra = [
        Question(id=uuid.uuid4(), topic="quant", difficulty=None, prompt=f"Q{i}") for i in range(20)
    ]
    repo.questions += [(q, {"trading"}) for q in extra]
    ids = [str(q.id) for q in extra]

    response = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_ids": ids}
    )

    assert response.status_code == 201
    assert [q["id"] for q in response.json()["questions"]] == ids


# Random sets: question_count draws that many questions from the track.
def add_trading_questions(repo: FakeRepository, n: int) -> set[str]:
    extra = [
        Question(id=uuid.uuid4(), topic="quant", difficulty=None, prompt=f"Extra {i}")
        for i in range(n)
    ]
    repo.questions += [(q, {"trading"}) for q in extra]
    return set(trading_questions(repo))


def test_question_count_draws_distinct_questions_from_the_track(
    client: TestClient, repo: FakeRepository
) -> None:
    in_track = add_trading_questions(repo, 10)

    response = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_count": 5}
    )

    assert response.status_code == 201
    body = response.json()
    assert len(body["question_ids"]) == 5
    assert len(set(body["question_ids"])) == 5
    assert set(body["question_ids"]) <= in_track
    # The session's questions are stored, so the interviewer and scorer see the same set.
    assert [q["id"] for q in body["questions"]] == body["question_ids"]


def test_question_count_varies_between_sessions(client: TestClient, repo: FakeRepository) -> None:
    add_trading_questions(repo, 30)

    def draw() -> tuple[str, ...]:
        return tuple(
            client.post(
                "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_count": 5}
            ).json()["question_ids"]
        )

    assert len({draw() for _ in range(5)}) > 1


def test_question_count_larger_than_the_track_gives_all_of_it(
    client: TestClient, repo: FakeRepository
) -> None:
    body = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_count": 20}
    ).json()

    assert sorted(body["question_ids"]) == sorted(trading_questions(repo))


@pytest.mark.parametrize("count", [0, 21, -1])
def test_question_count_out_of_range_is_422(client: TestClient, count: int) -> None:
    response = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_count": count}
    )
    assert response.status_code == 422


def test_question_ids_and_count_together_is_422(client: TestClient, repo: FakeRepository) -> None:
    response = client.post(
        "/api/v1/sessions",
        json={
            "track_id": str(TRADING.id),
            "question_ids": trading_questions(repo)[:1],
            "question_count": 3,
        },
    )
    assert response.status_code == 422


def test_get_session_lists_its_questions_in_order(client: TestClient, repo: FakeRepository) -> None:
    chosen = list(reversed(trading_questions(repo)))
    created = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_ids": chosen}
    ).json()

    body = client.get(f"/api/v1/sessions/{created['id']}").json()

    assert [q["id"] for q in body["questions"]] == chosen
    first = body["questions"][0]
    assert {"id", "topic", "prompt", "firm", "role", "round", "title"} <= set(first)
    assert "reference_answer" not in first
    assert "rubric" not in first


def test_default_session_lists_the_tracks_default_set(client: TestClient) -> None:
    body = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()

    assert body["question_ids"] == [q["id"] for q in body["questions"]]
    assert [q["prompt"] for q in body["questions"]] == ["Coin flips", "Put-call parity"]


# Note-style rows (questions.askable = false, #88) are never drawn for a mock interview.
def add_note_row(repo: FakeRepository) -> str:
    note = Question(id=uuid.uuid4(), topic="behavioral", difficulty=None, prompt="Resume-based.")
    repo.questions.insert(0, (note, {"trading"}))
    repo.unaskable.add(note.id)
    return str(note.id)


def test_question_count_never_draws_a_note_row(client: TestClient, repo: FakeRepository) -> None:
    note = add_note_row(repo)

    for _ in range(10):
        body = client.post(
            "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_count": 20}
        ).json()
        assert note not in body["question_ids"]
        assert len(body["question_ids"]) == 2


def test_default_session_skips_note_rows(client: TestClient, repo: FakeRepository) -> None:
    note = add_note_row(repo)
    add_trading_questions(repo, 10)

    body = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id)}).json()

    assert note not in body["question_ids"]
    assert [q["prompt"] for q in body["questions"]][:2] == ["Coin flips", "Put-call parity"]
    assert len(body["questions"]) == 5


@pytest.mark.parametrize("extra", [{"question_count": 3}, {}])
def test_a_track_with_only_note_rows_gives_no_mock_set(
    client: TestClient, repo: FakeRepository, extra: dict
) -> None:
    repo.questions = []
    note = add_note_row(repo)
    before = len(repo.sessions)

    response = client.post("/api/v1/sessions", json={"track_id": str(TRADING.id), **extra})

    assert response.status_code == 422
    assert response.json()["detail"] == "This track has no questions to ask yet"
    assert len(repo.sessions) == before
    # A question the student chose is still asked.
    chosen = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_ids": [note]}
    )
    assert chosen.status_code == 201
    assert chosen.json()["question_ids"] == [note]


async def test_a_session_from_before_note_rows_keeps_the_set_it_was_shown(
    make_client, repo: FakeRepository
) -> None:
    note = add_note_row(repo)
    # Created before default sets were stored: nothing chosen, nothing stored.
    old = await repo.create_session(user_id=ALICE.id, track_id=TRADING.id, mode="voice")

    body = make_client().get(f"/api/v1/sessions/{old.id}").json()

    assert [q["id"] for q in body["questions"]][0] == note


def test_a_chosen_note_row_is_still_asked(client: TestClient, repo: FakeRepository) -> None:
    note = add_note_row(repo)

    response = client.post(
        "/api/v1/sessions", json={"track_id": str(TRADING.id), "question_ids": [note]}
    )

    assert response.status_code == 201
    assert [q["id"] for q in response.json()["questions"]] == [note]


def test_question_bank_still_lists_note_rows(client: TestClient, repo: FakeRepository) -> None:
    note = add_note_row(repo)

    listed = client.get("/api/v1/questions", params={"track": "trading"}).json()

    assert note in [q["id"] for q in listed]
