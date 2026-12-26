"""An opt-in smoke test of a real browser voice call against the live OpenAI Realtime API.

Skipped unless `OPENAI_LIVE_BROWSER_TEST=1` and `OPENAI_API_KEY` are set: it
opens a real call (billed) and hangs it up. It checks what
`test_openai_live.py` can't: that the media connect. The backend runs on a
local port with a fake repository and a signed-in student; a headless Chromium
with a fake microphone opens the call the way the app does, with the Agents
SDK's WebRTC transport (the frontend's own copy, from `npm ci` in `frontend/`)
pointed at `POST /sessions/{id}/voice-call`. It waits for the connection and
the `oai-events` data channel, then for OpenAI's `session.updated` after the
SDK's first `session.update`, with no `error` event.

It needs direct UDP (or TCP) egress to OpenAI's media servers, so it runs in
the `Voice smoke` workflow (`.github/workflows/voice-smoke.yml`), not in the
cloud sandbox:

    (cd ../frontend && npm ci)
    OPENAI_LIVE_BROWSER_TEST=1 OPENAI_API_KEY=... \\
      uv run --with playwright==1.63.0 pytest tests/test_voice_call_browser_live.py
"""

import asyncio
import os
import socket
import threading
import time
from pathlib import Path

import pytest
import uvicorn
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import SecretStr

from app.auth import current_user
from app.config import Settings
from app.main import create_app
from app.repository import get_repository
from app.voice_agent import StartedCall, VoiceAgentClient, get_voice_agent_client
from tests.fakes import FakeRepository
from tests.test_sessions_api import ALICE, TRADING
from tests.test_voice_agent import PRICE

WORKFLOW = Path(__file__).parents[2] / ".github" / "workflows" / "voice-smoke.yml"
# How long the media may take to connect, and OpenAI to confirm the config (ms).
TIME_LIMIT_MS = 20_000

live = pytest.mark.skipif(
    os.environ.get("OPENAI_LIVE_BROWSER_TEST") != "1" or not os.environ.get("OPENAI_API_KEY"),
    reason="live browser voice test: set OPENAI_LIVE_BROWSER_TEST=1 and OPENAI_API_KEY",
)

SDK_BUNDLE = (
    Path(__file__).parents[2]
    / "frontend/node_modules/@openai/agents-realtime/dist/bundle/openai-realtime-agents.umd.js"
)

# The page opens the call as the app does (frontend/src/lib/interview/realtime-session.ts):
# the Agents SDK's WebRTC transport, pointed at our API, with the app's session config
# and tools. The SDK sends its own first `session.update`; the page logs what it sends
# and what OpenAI sends back. `window.pc` and `window.voiceSession` are closed by the
# test at the end, whatever happened.
CALL = """
async ({ sessionId, limitMs }) => {
  const { RealtimeAgent, RealtimeSession, OpenAIRealtimeWebRTC, tool } =
    window.OpenAIAgentsRealtime;
  const within = (promise, what) =>
    Promise.race([
      promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`no ${what} within ${limitMs} ms`)), limitMs)),
    ]);
  const until = (done) =>
    new Promise((resolve) => {
      const check = () => (done() ? resolve() : setTimeout(check, 50));
      check();
    });

  const setupResponse = await fetch(`/api/v1/sessions/${sessionId}/voice-agent`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  if (!setupResponse.ok) throw new Error(`voice-agent: ${setupResponse.status}`);
  const payload = (await setupResponse.json()).session;

  // As sessionConfig() in frontend/src/lib/interview/voice-agent.ts.
  const input = payload.audio?.input;
  const turn = input?.turn_detection;
  const config = {
    model: payload.model,
    instructions: payload.instructions,
    outputModalities: payload.output_modalities ?? ["audio"],
    audio: {
      input: {
        ...(input?.transcription !== undefined ? { transcription: input.transcription } : {}),
        ...(input?.noise_reduction !== undefined ? { noiseReduction: input.noise_reduction } : {}),
        ...(turn !== undefined
          ? {
              turnDetection: turn === null ? null : {
                type: turn.type,
                eagerness: turn.eagerness,
                createResponse: turn.create_response,
                interruptResponse: turn.interrupt_response,
                silenceDurationMs: turn.silence_duration_ms,
                prefixPaddingMs: turn.prefix_padding_ms,
                threshold: turn.threshold,
                idleTimeoutMs: turn.idle_timeout_ms,
              },
            }
          : {}),
      },
      output: { voice: payload.audio?.output?.voice, speed: payload.audio?.output?.speed },
    },
    ...(payload.reasoning ? { reasoning: payload.reasoning } : {}),
  };

  const log = [];
  const transport = new OpenAIRealtimeWebRTC({
    baseUrl: `${location.origin}/api/v1/sessions/${sessionId}/voice-call`,
    useInsecureApiKey: true,
    changePeerConnection(pc) {
      window.pc = pc;
      return pc;
    },
  });
  const send = transport.sendEvent.bind(transport);
  transport.sendEvent = (event) => {
    // The config update, not a tracing-only one.
    const full = event.type === "session.update" && event.session?.audio !== undefined;
    log.push({ sent: event.type, full });
    return send(event);
  };
  transport.on("*", (event) => log.push({ got: event.type, event }));

  const strict = (properties) => ({
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  });
  const agent = new RealtimeAgent({
    name: "Interviewer",
    instructions: payload.instructions,
    voice: payload.audio?.output?.voice,
    tools: [
      tool({
        name: "next_question",
        description: "Move to the next interview question.",
        parameters: strict({ reason: { type: "string", enum: ["answered", "skipped"] } }),
        strict: true,
        execute: async () => "ok",
      }),
      tool({
        name: "end_interview",
        description: "End the interview.",
        parameters: strict({}),
        strict: true,
        execute: async () => "ok",
      }),
    ],
  });
  const session = new RealtimeSession(agent, {
    model: payload.model,
    config,
    transport,
    tracingDisabled: true,
  });
  window.voiceSession = session;

  // Our server is the SDK's base URL: the bearer it sends is never OpenAI's key.
  await within(
    Promise.all([
      session.connect({ apiKey: "signed-in-student" }),
      until(() => {
        if (window.pc?.connectionState === "failed") throw new Error("the connection failed");
        return window.pc?.connectionState === "connected";
      }),
    ]),
    "connection and open oai-events channel",
  );
  const firstUpdate = () => log.findIndex((e) => e.full);
  await within(
    until(() => {
      const i = firstUpdate();
      return i >= 0 && log.slice(i).some((e) => e.got === "session.updated" || e.got === "error");
    }),
    "reply to the SDK's first session.update",
  );
  // An error can follow the update's confirmation: give it a moment to arrive.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  return {
    firstUpdate: firstUpdate(),
    log: log.map((e) => (e.sent ? `> ${e.sent}` : `< ${e.got}`)),
    errors: log.filter((e) => e.got === "error").map((e) => e.event),
  };
}
"""


class RecordingVoiceAgent(VoiceAgentClient):
    """The real client, noting each call it opens so the test can hang it up."""

    def __init__(self, settings: Settings, started: list[str]):
        super().__init__(settings)
        self.started = started

    async def start_call(self, *args, **kwargs) -> StartedCall:
        call = await super().start_call(*args, **kwargs)
        self.started.append(call.call_id)
        return call


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@live
async def test_a_browser_call_connects_and_openai_confirms_the_first_session_update() -> None:
    # Under the flag a missing Playwright or SDK bundle fails the test, never skips it.
    from playwright.async_api import async_playwright

    assert SDK_BUNDLE.is_file(), "run `npm ci` in frontend/ for the Agents SDK bundle"

    settings = Settings(environment="test", openai_api_key=SecretStr(os.environ["OPENAI_API_KEY"]))
    repo = FakeRepository()
    repo.tracks = [TRADING]
    repo.questions = [(PRICE, {"trading"})]
    started: list[str] = []
    app = create_app(settings)
    app.dependency_overrides[get_repository] = lambda: repo
    app.dependency_overrides[current_user] = lambda: ALICE
    app.dependency_overrides[get_voice_agent_client] = lambda: RecordingVoiceAgent(
        settings, started
    )
    # Same origin as the API: the page needs no CORS.
    app.add_api_route(
        "/harness",
        lambda: HTMLResponse('<!doctype html><title>call</title><script src="/sdk.js"></script>'),
    )
    app.add_api_route("/sdk.js", lambda: FileResponse(SDK_BUNDLE, media_type="text/javascript"))

    port = free_port()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started:
        assert time.monotonic() < deadline, "the backend didn't start"
        await asyncio.sleep(0.05)

    try:
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(
                args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]
            )
            try:
                page = await browser.new_page()
                await page.goto(f"http://127.0.0.1:{port}/harness")
                created = await page.evaluate(
                    """async (trackId) => (await fetch("/api/v1/sessions", {
                         method: "POST", headers: { "Content-Type": "application/json" },
                         body: JSON.stringify({ track_id: trackId }) })).json()""",
                    str(TRADING.id),
                )
                try:
                    result = await page.evaluate(
                        CALL, {"sessionId": created["id"], "limitMs": TIME_LIMIT_MS}
                    )
                finally:
                    await page.evaluate(
                        "() => { window.voiceSession?.close(); window.pc?.close(); }"
                    )
            finally:
                await browser.close()
        assert result["errors"] == [], result["errors"]
        assert result["firstUpdate"] >= 0, result["log"]
        assert "< session.updated" in result["log"][result["firstUpdate"] :], result["log"]
        assert len(started) == 1
    finally:
        # The call is hung up on OpenAI's side too, also when the test failed.
        for call_id in started:
            await VoiceAgentClient(settings).hang_up_regardless(call_id)
        server.should_exit = True
        thread.join(10)


def test_the_smoke_workflow_is_manual_only_and_reads_the_key_only_from_secrets() -> None:
    text = WORKFLOW.read_text()
    triggers = text.split("\non:", 1)[1].split("\npermissions:", 1)[0]
    # Only by hand: the repository needs no OpenAI key until someone starts a run.
    assert triggers.split() == ["workflow_dispatch:"]
    lines = [line.strip() for line in text.splitlines()]
    secret_lines = [line for line in lines if "secrets." in line]
    # The key comes only from the repository secret, handed to a step's environment.
    assert secret_lines and set(secret_lines) == {"OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}"}
    # The shell only tests that it is set: it never prints, logs or traces it.
    shell_uses = [line for line in lines if "$OPENAI_API_KEY" in line]
    assert shell_uses
    assert all(line.startswith('run: test -n "$OPENAI_API_KEY" ||') for line in shell_uses)
    # Without the key the run fails with a message, not a skip that reads as green.
    failure = '{ echo "::error::Set the OPENAI_API_KEY repository secret."; exit 1; }'
    assert all(line.endswith(failure) for line in shell_uses)
    assert "set -x" not in text
    assert "tests/test_voice_call_browser_live.py" in text
