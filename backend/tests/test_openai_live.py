"""An opt-in contract test against the live OpenAI Realtime API.

Skipped unless `OPENAI_LIVE_TEST=1` and `OPENAI_API_KEY` are set: it opens a
real call (billed) and hangs it up. It checks what the mocked tests can't: that
OpenAI accepts the default session config with a Chromium offer, and that its
real answer and `Location` pass this server's checks, and that it hangs the
call up when asked.

    OPENAI_LIVE_TEST=1 OPENAI_API_KEY=... uv run pytest tests/test_openai_live.py
"""

import os
import uuid

import pytest
from pydantic import SecretStr

from app.config import Settings
from app.schemas import Interviewer, InterviewMaterial, Question
from app.voice_agent import VoiceAgentClient, check_answer, realtime_session
from tests.test_sessions_api import TRADING
from tests.test_voice_agent import BROWSER_OFFER

pytestmark = pytest.mark.skipif(
    os.environ.get("OPENAI_LIVE_TEST") != "1" or not os.environ.get("OPENAI_API_KEY"),
    reason="live OpenAI test: set OPENAI_LIVE_TEST=1 and OPENAI_API_KEY",
)


@pytest.mark.parametrize("interviewer", ["standard", "mini"])
async def test_openai_opens_a_call_with_the_default_config_and_an_answer_that_passes(
    interviewer: Interviewer,
) -> None:
    settings = Settings(environment="test", openai_api_key=SecretStr(os.environ["OPENAI_API_KEY"]))
    question = Question(id=uuid.uuid4(), topic="probability", difficulty=2, prompt="Coin flips")
    session = realtime_session(
        settings,
        InterviewMaterial(track=TRADING, questions=[question]),
        "marin",
        interviewer=interviewer,
    )
    agent = VoiceAgentClient(settings)
    # `start_call` checks the answer against the offer and requires a call id.
    started = await agent.start_call(BROWSER_OFFER, session, uuid.uuid4())
    hung_up = False
    try:
        assert started.call_id.startswith("rtc_")
        check_answer(started.answer, BROWSER_OFFER)
        # The hangup the server relies on must work too: OpenAI ends the call.
        async with agent._client() as client:
            response = await client.post(
                f"/realtime/calls/{started.call_id}/hangup", headers=agent._auth()
            )
        assert 200 <= response.status_code < 300, response.status_code
        hung_up = True
    finally:
        if not hung_up:  # best effort: the call isn't left open
            await agent.hang_up_regardless(started.call_id)
