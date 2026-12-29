"""Interview agent: LiveKit Agents, using my own servers on the Mac (step 1.4).

Run it on the Mac, from interviewer/:  uv run python -m services.agent.main dev
"""

import asyncio
import csv
import logging
import os
from datetime import date, datetime
from pathlib import Path

from dotenv import load_dotenv
from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    JobContext,
    JobProcess,
    TurnHandlingOptions,
    cli,
    inference,
)
from livekit.plugins import openai, silero
from openai import AsyncOpenAI

from services.agent.prompts import build_greeting, build_instructions, parse_setup

load_dotenv()
logger = logging.getLogger("interview-agent")

LLM_BASE_URL = os.environ["LLM_BASE_URL"]
LLM_API_KEY = os.environ["LLM_API_KEY"]
LLM_MODEL = os.environ.get("LLM_MODEL", "interviewer")
VOICE_BASE_URL = os.environ["VOICE_BASE_URL"]
VOICE_API_KEY = os.environ["VOICE_API_KEY"]

server = AgentServer()


def prewarm(proc: JobProcess) -> None:
    """Load Silero VAD once per process, not once per interview."""
    proc.userdata["vad"] = silero.VAD.load()


server.setup_fnc = prewarm


async def warm_llm(instructions: str) -> None:
    """§5 warm-up rule: get the system prompt cached in llama-server while the greeting plays."""
    client = AsyncOpenAI(base_url=LLM_BASE_URL, api_key=LLM_API_KEY)
    try:
        await client.chat.completions.create(
            model=LLM_MODEL,
            max_tokens=1,
            messages=[
                {"role": "system", "content": instructions},
                {"role": "user", "content": "Hello."},
            ],
        )
    except Exception:
        logger.exception("LLM warm-up failed")


class TurnLog:
    """One CSV row per message, with the timings LiveKit measured for it (§6)."""

    TIMINGS = [
        "transcription_delay",
        "end_of_turn_delay",
        "llm_node_ttft",
        "tts_node_ttfb",
        "e2e_latency",
    ]

    def __init__(self, room: str) -> None:
        self.room = room
        self.path = Path("logs") / f"turns_{date.today()}.csv"
        self.path.parent.mkdir(exist_ok=True)

    def on_item(self, event) -> None:
        item = event.item
        role = getattr(item, "role", None)
        if role not in ("user", "assistant"):
            return
        metrics = getattr(item, "metrics", None) or {}
        if not isinstance(metrics, dict):
            metrics = metrics.model_dump()
        row = {
            "time": datetime.now().isoformat(timespec="seconds"),
            "room": self.room,
            "role": role,
            "text": (item.text_content or "")[:200],
        }
        for key in self.TIMINGS:
            if metrics.get(key) is not None:
                row[key] = f"{metrics[key]:.3f}"
        new_file = not self.path.exists()
        with self.path.open("a", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, ["time", "room", "role", *self.TIMINGS, "text"])
            if new_file:
                writer.writeheader()
            writer.writerow(row)
        logger.info("%s %s", role, {k: row[k] for k in self.TIMINGS if k in row})


@server.rtc_session()
async def interview(ctx: JobContext) -> None:
    await ctx.connect()
    student = await ctx.wait_for_participant()
    setup = parse_setup(student.metadata)
    instructions = build_instructions(setup)
    vad = ctx.proc.userdata["vad"]
    session = AgentSession(
        vad=vad,
        # voice-server doesn't stream: VAD cuts the answer at each pause
        stt=openai.STT(
            base_url=VOICE_BASE_URL,
            api_key=VOICE_API_KEY,
            model="parakeet",
            language="en",
            use_realtime=False,
            vad=vad,
        ),
        llm=openai.LLM(
            base_url=LLM_BASE_URL, api_key=LLM_API_KEY, model=LLM_MODEL, temperature=0.7
        ),
        # pcm = 24 kHz 16-bit mono, exactly what Pocket TTS produces (the default would be mp3)
        tts=openai.TTS(
            base_url=VOICE_BASE_URL,
            api_key=VOICE_API_KEY,
            model="pocket",
            voice="interviewer",
            response_format="pcm",
        ),
        turn_handling=TurnHandlingOptions(
            # v1-mini runs locally for free. Without it, dev mode would use the paid cloud v1.
            turn_detection=inference.TurnDetector(version="v1-mini"),
            endpointing={"min_delay": 0.5, "max_delay": 3.0},
            # "vad" mode: the "adaptive" default may use LiveKit Cloud
            interruption={"enabled": True, "mode": "vad"},
        ),
    )
    session.on("conversation_item_added", TurnLog(ctx.room.name).on_item)
    await session.start(room=ctx.room, agent=Agent(instructions=instructions))
    warm = asyncio.create_task(warm_llm(instructions))
    await session.say(build_greeting(setup))
    await warm


if __name__ == "__main__":
    cli.run_app(server)