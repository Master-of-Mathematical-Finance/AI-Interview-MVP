"""Interviews run on the student's own OpenAI key: sent with each request (#173), or
saved once and kept encrypted (#228)."""

import base64
import logging
import uuid
from collections.abc import Iterator
from typing import ClassVar

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.auth import CurrentUser, CurrentUserDep, current_user
from app.config import Settings
from app.hints import get_hint_client
from app.key_encryption import decrypt_key, encrypt_key
from app.key_store import KeyStoreDep, get_key_store
from app.main import create_app
from app.openai_key import RequestSettingsDep, get_key_check_client
from app.repository import get_repository
from app.schemas import Question, TurnIn
from app.scoring import get_scoring_client
from app.speech import get_speech_client
from app.voice_agent import get_voice_agent_client
from tests.fakes import FakeKeyStore, FakeRepository
from tests.test_scoring import model_output, responses_api_reply
from tests.test_sessions_api import ALICE, TRADING
from tests.test_voice_agent import ANSWER, OFFER, TransportFailsToClose

STUDENT_KEY = "sk-student-own-key"
SERVER_KEY = "sk-server-key"
SAVED_KEY = "sk-saved-" + "0123456789wxyz"
OTHER_KEY = "sk-other-" + "0123456789abcd"
ENCRYPTION_KEY = base64.b64encode(bytes(range(32))).decode()
KEY = {"X-OpenAI-Key": STUDENT_KEY}
CANT_BE_KEYS = ["sk-two words", "sk-caf\u00e9", "k" * 513]
QUOTED_KEY = "\u201csk-quoted\u201d"
EVERY_KEY = [
    STUDENT_KEY,
    SERVER_KEY,
    SAVED_KEY,
    OTHER_KEY,
    ENCRYPTION_KEY,
    "sk-bad",
    "sk-good",
    "sk-quoted",
    *CANT_BE_KEYS,
]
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
    store: FakeKeyStore | None = None,
    encryption_key: str | None = ENCRYPTION_KEY,
) -> TestClient:
    app = create_app(
        Settings(
            environment=environment,
            openai_key_encryption_key=encryption_key,
            openai_api_key=SecretStr(server_key) if server_key else None,
        )
    )
    app.dependency_overrides[get_repository] = lambda: repo
    store = store or FakeKeyStore()
    app.dependency_overrides[get_key_store] = lambda: store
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
        get_hint_client,
    ):
        app.dependency_overrides[factory] = _mocked(factory, transport)

    async def key_check(request: Request, user: CurrentUserDep, store: KeyStoreDep):
        made = await get_key_check_client(request, user, store)
        if made is not None:
            made.transport = transport
        return made

    app.dependency_overrides[get_key_check_client] = key_check


def _mocked(factory, transport: httpx.MockTransport):
    def client(settings: RequestSettingsDep):
        made = factory(settings)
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
    repo.turns[uuid.UUID(session_id)] = [TurnIn(speaker="candidate", content="Six.")]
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


# Saved keys (#228)

URL = "/api/v1/openai-key"
BOB = CurrentUser(id=uuid.uuid4(), email="bob@mail.utoronto.ca")


@pytest.fixture
def store() -> FakeKeyStore:
    return FakeKeyStore()


def save(client: TestClient, key: str = SAVED_KEY) -> httpx.Response:
    return client.put(URL, headers={"X-OpenAI-Key": key})


@each_call
def test_a_saved_key_is_there_at_the_next_sign_in(
    repo: FakeRepository, store: FakeKeyStore, endpoint
) -> None:
    saved = save(make_client(repo, OpenAI(), store=store))
    assert saved.status_code == 200

    openai = OpenAI()
    later = make_client(repo, openai, store=store, server_key=SERVER_KEY, environment="development")
    assert later.get(URL).json() == {"can_save": True, "saved": saved.json()}
    assert endpoint(later, repo, start(later), {}).is_success
    assert openai.keys == {SAVED_KEY}


def test_a_written_hint_runs_on_the_saved_key(repo: FakeRepository, store: FakeKeyStore) -> None:
    openai = OpenAI()
    client = make_client(repo, openai, store=store)
    save(client)
    openai.requests.clear()
    client.post(f"/api/v1/sessions/{start(client)}/questions/{QUESTION.id}/hint")
    assert openai.keys == {SAVED_KEY}


def test_the_browser_learns_only_the_last_four_characters(
    repo: FakeRepository, store: FakeKeyStore
) -> None:
    """`no_key_leaks` checks every response and log here for the whole key."""
    client = make_client(repo, OpenAI(), store=store)
    assert client.get(URL).json() == {"can_save": True, "saved": None}
    body = save(client).json()
    assert body.keys() == {"last_four", "saved_at", "usable"} and body["last_four"] == "wxyz"


def test_the_database_has_only_the_encrypted_key(repo: FakeRepository, store: FakeKeyStore) -> None:
    client = make_client(repo, OpenAI(), store=store)
    save(client)
    first = store.rows[ALICE.id].encrypted_key
    assert first.startswith("v1:") and SAVED_KEY not in first
    assert SAVED_KEY.encode() not in base64.b64decode(first.removeprefix("v1:"))
    save(client)
    assert store.rows[ALICE.id].encrypted_key != first  # nothing to compare keys by


def test_an_encrypted_key_opens_only_with_its_secret_and_for_its_student() -> None:
    encrypted = encrypt_key(ENCRYPTION_KEY, SAVED_KEY, ALICE.id)
    another = base64.b64encode(bytes(32)).decode()
    assert decrypt_key(ENCRYPTION_KEY, encrypted, ALICE.id) == SAVED_KEY
    assert decrypt_key(another, encrypted, ALICE.id) is None
    assert decrypt_key(ENCRYPTION_KEY, encrypted, BOB.id) is None


@each_call
def test_only_its_owners_requests_use_a_saved_key(
    repo: FakeRepository, store: FakeKeyStore, endpoint
) -> None:
    openai = OpenAI()
    client = make_client(repo, openai, store=store)
    save(client)
    openai.requests.clear()
    client.app.dependency_overrides[current_user] = lambda: BOB
    assert client.get(URL).json()["saved"] is None
    assert endpoint(client, repo, start(client), {}).status_code == 503
    client.delete(URL)
    assert not openai.requests and ALICE.id in store.rows


def test_a_saved_key_can_be_replaced_and_deleted(repo: FakeRepository, store: FakeKeyStore) -> None:
    openai = OpenAI()
    client = make_client(repo, openai, store=store)
    save(client)
    assert save(client, OTHER_KEY).json()["last_four"] == "abcd"
    openai.requests.clear()
    assert client.post(f"{URL}/check").json() == {"status": "valid"}
    assert openai.keys == {OTHER_KEY}

    assert client.delete(URL).status_code == 204
    assert not store.rows
    assert client.get(URL).json()["saved"] is None
    assert client.post(f"{URL}/check").status_code == 503
    assert client.delete(URL).status_code == 204  # nothing left to delete is fine


def test_a_rejected_key_is_not_saved_and_the_earlier_one_stays(
    repo: FakeRepository, store: FakeKeyStore
) -> None:
    save(make_client(repo, OpenAI(), store=store))
    client = make_client(repo, OpenAI(401), store=store)
    for key in (OTHER_KEY, "two words", "short"):
        assert save(client, key).status_code == 424
    assert client.get(URL).json()["saved"]["last_four"] == "wxyz"


def test_a_key_openai_cant_check_now_is_saved(repo: FakeRepository, store: FakeKeyStore) -> None:
    assert save(make_client(repo, OpenAI(500), store=store)).status_code == 200


def check(client: TestClient, repo: FakeRepository, session_id: str, headers: dict):
    return client.post(f"{URL}/check", headers=headers)


def hint(client: TestClient, repo: FakeRepository, session_id: str, headers: dict):
    return client.post(
        f"/api/v1/sessions/{session_id}/questions/{QUESTION.id}/hint", headers=headers
    )


@pytest.mark.parametrize("endpoint", [voice_call, speech, scoring, hint, check])
def test_a_saved_key_openai_rejects_is_no_longer_used(
    repo: FakeRepository, store: FakeKeyStore, endpoint
) -> None:
    save(make_client(repo, OpenAI(), store=store))
    failing = make_client(repo, OpenAI(500), store=store)
    endpoint(failing, repo, start(failing), {})
    assert store.rows  # a passing failure says nothing about the key

    openai = OpenAI(401)
    client = make_client(repo, openai, store=store)
    endpoint(client, repo, start(client), KEY)
    assert store.rows  # nor does a rejected key that isn't the saved one

    openai.requests.clear()
    refused = endpoint(client, repo, start(client), {})
    assert refused.status_code == 424 or refused.json() == {"status": "rejected"}
    assert not store.rows
    assert endpoint(client, repo, start(client), {}).status_code == 503
    assert len(openai.requests) == 1


@pytest.mark.parametrize("endpoint", [voice_call, speech, scoring, hint, check])
def test_a_rejected_key_that_cant_be_deleted_is_still_reported(
    repo: FakeRepository, store: FakeKeyStore, endpoint
) -> None:
    save(make_client(repo, OpenAI(), store=store))

    async def down(**_: object) -> None:
        raise ConnectionError

    store.delete = down
    client = make_client(repo, OpenAI(401), store=store)
    refused = endpoint(client, repo, start(client), {})
    assert refused.status_code == 424 or refused.json() == {"status": "rejected"}


@each_call
def test_a_saved_key_rejected_when_sent_by_the_browser_is_no_longer_used(
    repo: FakeRepository, store: FakeKeyStore, endpoint
) -> None:
    save(make_client(repo, OpenAI(), store=store))
    client = make_client(repo, OpenAI(401), store=store)
    endpoint(client, repo, start(client), {"X-OpenAI-Key": SAVED_KEY})
    assert not store.rows


def test_a_saved_key_rejected_when_saved_again_is_no_longer_used(
    repo: FakeRepository, store: FakeKeyStore
) -> None:
    save(make_client(repo, OpenAI(), store=store))
    assert save(make_client(repo, OpenAI(401), store=store)).status_code == 424
    assert not store.rows


def test_a_rejected_key_that_couldnt_be_deleted_is_not_used_again(
    repo: FakeRepository, store: FakeKeyStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    save(make_client(repo, OpenAI(), store=store))
    openai = OpenAI(401)
    client = make_client(repo, openai, store=store)

    async def down(**_: object) -> None:
        raise ConnectionError

    with monkeypatch.context() as broken:
        broken.setattr(store, "delete", down)
        assert speech(client, repo, start(client), {}).status_code == 424
        assert speech(client, repo, start(client), {}).status_code == 503
    assert store.rows and len(openai.requests) == 1
    assert client.get(URL).json()["saved"]["usable"] is False
    openai.status = 500  # OpenAI can't say: its earlier answer stands
    assert save(client).status_code == 424
    openai.status = 401
    openai.requests.clear()
    assert speech(client, repo, start(client), {}).status_code == 503  # the database is back
    assert not store.rows and not openai.requests

    openai.status = None
    assert save(client).is_success  # OpenAI accepts it again
    assert speech(client, repo, start(client), {}).status_code != 503


def test_another_student_with_the_same_key_doesnt_clear_its_rejection(
    repo: FakeRepository, store: FakeKeyStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    save(make_client(repo, OpenAI(), store=store))
    openai = OpenAI(401)
    client = make_client(repo, openai, store=store)

    async def down(**_: object) -> None:
        raise ConnectionError

    with monkeypatch.context() as broken:
        broken.setattr(store, "delete", down)
        assert speech(client, repo, start(client), {}).status_code == 424
    client.app.dependency_overrides[current_user] = lambda: BOB
    same = {"X-OpenAI-Key": SAVED_KEY}
    assert client.post(f"{URL}/check", headers=same).json() == {"status": "rejected"}
    client.app.dependency_overrides[current_user] = lambda: ALICE
    openai.requests.clear()
    assert speech(client, repo, start(client), {}).status_code == 503
    assert not store.rows and not openai.requests


def test_after_a_restart_a_rejected_key_that_couldnt_be_deleted_goes_at_its_next_use(
    repo: FakeRepository, store: FakeKeyStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    save(make_client(repo, OpenAI(), store=store))

    async def down(**_: object) -> None:
        raise ConnectionError

    with monkeypatch.context() as broken:
        broken.setattr(store, "delete", down)
        client = make_client(repo, OpenAI(401), store=store)
        assert speech(client, repo, start(client), {}).status_code == 424
    openai = OpenAI(401)
    restarted = make_client(repo, openai, store=store)
    assert speech(restarted, repo, start(restarted), {}).status_code == 424
    assert speech(restarted, repo, start(restarted), {}).status_code == 503
    assert not store.rows and len(openai.requests) == 1


def test_a_key_replaced_while_the_earlier_one_is_rejected_stays(
    repo: FakeRepository, store: FakeKeyStore
) -> None:
    save(make_client(repo, OpenAI(), store=store))
    newer = make_client(repo, OpenAI(), store=store)

    def openai(request: httpx.Request) -> httpx.Response:
        save(newer, OTHER_KEY)  # saved in another tab, meanwhile
        return httpx.Response(401)

    client = make_client(repo, openai, store=store)
    assert speech(client, repo, start(client), {}).status_code == 424
    assert store.rows[ALICE.id].last_four == "abcd"


def test_a_saved_key_that_cant_be_decrypted_is_as_good_as_none(
    repo: FakeRepository, store: FakeKeyStore
) -> None:
    save(make_client(repo, OpenAI(), store=store))
    openai = OpenAI()
    changed = base64.b64encode(bytes(32)).decode()
    client = make_client(repo, openai, store=store, encryption_key=changed)
    assert speech(client, repo, start(client), {}).status_code == 503
    assert client.post(f"{URL}/check").status_code == 503
    assert not openai.requests
    assert client.get(URL).json()["saved"]["usable"] is False  # so the page asks for one
    assert store.rows  # kept: the change may be put right
    assert save(client, OTHER_KEY).status_code == 200


def test_without_an_encryption_key_none_is_saved(repo: FakeRepository, store: FakeKeyStore) -> None:
    client = make_client(repo, OpenAI(), store=store, encryption_key=None)
    assert client.get(URL).json() == {"can_save": False, "saved": None}
    assert save(client).status_code == 503
    assert not store.rows
    # One saved before the setting was removed is still shown, and can be deleted.
    save(make_client(repo, OpenAI(), store=store))
    assert client.get(URL).json()["saved"]["last_four"] == "wxyz"
    assert client.delete(URL).status_code == 204 and not store.rows
    assert speech(client, repo, start(client), KEY).is_success  # sent each time still works


def test_saving_needs_a_key(repo: FakeRepository, store: FakeKeyStore) -> None:
    client = make_client(repo, OpenAI(), server_key=SERVER_KEY, environment="development")
    assert client.put(URL).status_code == 422


@pytest.mark.parametrize("method", ["GET", "PUT", "DELETE"])
def test_a_saved_key_needs_sign_in(repo: FakeRepository, store: FakeKeyStore, method: str) -> None:
    client = make_client(repo, OpenAI(), store=store, signed_in=False)
    assert client.request(method, URL, headers=KEY).status_code == 401
    assert not store.rows
