import json

import pytest
from fastapi.testclient import TestClient
from livekit import api

from tools.token_server import app

KEY, SECRET = "devkey", "devsecret_devsecret_devsecret_0123"  # test values, not real keys


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("LIVEKIT_URL", "wss://example.invalid")
    monkeypatch.setenv("LIVEKIT_API_KEY", KEY)
    monkeypatch.setenv("LIVEKIT_API_SECRET", SECRET)
    return TestClient(app)


def test_get_says_live_mode_is_available_without_a_code(client):
    assert client.get("/api/livekit-token").json() == {"enabled": True, "needsCode": False}


def test_post_returns_a_room_token_carrying_the_setup(client):
    setup = {"topic": "Quant", "questions": [{"text": "What is a martingale?"}]}
    body = client.post("/api/livekit-token", json={"setup": setup}).json()
    assert body["serverUrl"] == "wss://example.invalid"
    claims = api.TokenVerifier(KEY, SECRET).verify(body["token"])
    assert claims.video.room == body["room"] and claims.video.room_join
    assert claims.video.can_publish and claims.video.can_subscribe
    assert json.loads(claims.metadata) == setup


def test_each_token_gets_its_own_room(client):
    rooms = {client.post("/api/livekit-token", json={}).json()["room"] for _ in range(3)}
    assert len(rooms) == 3


def test_oversized_setup_is_refused(client):
    response = client.post("/api/livekit-token", json={"setup": {"q": "x" * 9000}})
    assert response.status_code == 413


def test_only_the_app_dev_server_may_call_it_from_a_browser(client):
    def preflight(origin):
        return client.options(
            "/api/livekit-token",
            headers={"Origin": origin, "Access-Control-Request-Method": "POST"},
        )

    assert preflight("http://localhost:3000").status_code == 200
    assert preflight("https://evil.example").status_code == 400
