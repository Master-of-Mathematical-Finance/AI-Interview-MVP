"""Compares realtime voice models as the interviewer: what a call costs, and how well
each follows the interviewer's prompt (issue #308).

It is billed, so it runs only when asked to. From `backend/`:

    VOICE_BENCHMARK=1 OPENAI_API_KEY=... uv run python -m benchmarks.voice_models \
        gpt-realtime-2.1 gpt-realtime-2.1-mini --repeats 2 --out /tmp/voice-benchmark

Every model gets the same scripted interviews (`voice_scenarios.py`), spoken by the same
synthesised voice in real time, and the app's own session config with only the model
changed. `--out` gets the candidate's audio, each interview's transcript and tool calls,
and `report.md`.

What differs from a real call: it runs over a WebSocket, not WebRTC, so this script tells
OpenAI where an interrupted reply stopped, as a WebSocket client must; the candidate has
a clean synthetic voice; and the script says its next line whatever the interviewer asked.
"""

import argparse
import asyncio
import base64
import hashlib
import json
import os
import re
import sys
from collections.abc import Sequence
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from pydantic import SecretStr
from websockets.asyncio.client import connect

from app.config import Settings
from app.openai_key import post_to_openai
from app.voice_agent import question_text, realtime_session
from benchmarks.voice_scenarios import MATERIAL, SCENARIOS, Scenario, Step

# ---------------------------------------------------------------------------
# What it costs


@dataclass
class Usage:
    """Tokens, as OpenAI bills them. The input counts exclude the cached ones."""

    text_in: int = 0
    audio_in: int = 0
    cached_text_in: int = 0
    cached_audio_in: int = 0
    text_out: int = 0  # reasoning and tool calls included
    audio_out: int = 0

    def __add__(self, other: "Usage") -> "Usage":
        theirs = asdict(other)
        return Usage(**{name: count + theirs[name] for name, count in asdict(self).items()})


def response_usage(event: dict[str, Any]) -> Usage:
    """What one `response.done` event says its reply used."""
    usage = event["response"].get("usage") or {}  # none on a reply that failed at once
    into = usage.get("input_token_details") or {}
    cached = into.get("cached_tokens_details") or {}
    out = usage.get("output_token_details") or {}
    cached_text, cached_audio = cached.get("text_tokens", 0), cached.get("audio_tokens", 0)
    audio_out = out.get("audio_tokens", 0)
    return Usage(
        text_in=into.get("text_tokens", 0) - cached_text,
        audio_in=into.get("audio_tokens", 0) - cached_audio,
        cached_text_in=cached_text,
        cached_audio_in=cached_audio,
        # The rest of the output, so tokens the details don't name are still counted.
        text_out=usage.get("output_tokens", 0) - audio_out,
        audio_out=audio_out,
    )


# Dollars per million tokens, by the names in `Usage`.
PRICES_SOURCE = "https://developers.openai.com/api/docs/pricing"
PRICES_CHECKED = "2026-12-26"
PRICES: dict[str, dict[str, float]] = {
    "gpt-realtime-2.1": {
        "text_in": 4.00,
        "audio_in": 32.00,
        "cached_text_in": 0.40,
        "cached_audio_in": 0.40,
        "text_out": 24.00,
        "audio_out": 64.00,
    },
    "gpt-realtime-2.1-mini": {
        "text_in": 0.60,
        "audio_in": 10.00,
        "cached_text_in": 0.06,
        "cached_audio_in": 0.30,
        "text_out": 2.40,
        "audio_out": 20.00,
    },
}


def dollars(model: str, usage: Usage) -> float | None:
    """None if the model has no price in the table."""
    if model not in PRICES:
        return None
    return sum(PRICES[model][name] * count for name, count in asdict(usage).items()) / 1_000_000


# ---------------------------------------------------------------------------
# The interviewer's tools and the app's messages: copied from the browser's
# (frontend/src/lib/interview/voice-agent.ts and realtime-session.ts, 2026-12-26).

ONLY_ASKED = {
    "type": "boolean",
    "description": (
        "True only if the candidate's last turn did nothing but ask for a question or to move on "
        "('go back', 'question 2 instead', 'next one, please'). False if any part of it answers or "
        "discusses the current question: it is kept as their answer. If unsure, false."
    ),
}


def _tool(name: str, description: str, properties: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "function",
        "name": name,
        "description": description,
        "parameters": {
            "type": "object",
            "properties": properties,
            "required": list(properties),
            "additionalProperties": False,
        },
    }


TOOLS = [
    _tool(
        "next_question",
        "Move to the next interview question. Call it only when the candidate asks to move on, or "
        "agrees to when you offer; never just because an answer is finished. Reason: answered if "
        "they tried the current question, skipped if they didn't. Returns the next question to "
        "read word for word, or says the interview is over.",
        {"reason": {"type": "string", "enum": ["answered", "skipped"]}, "only_asked": ONLY_ASKED},
    ),
    _tool(
        "end_interview",
        "End the interview early. Call it as soon as the candidate clearly asks to end, without "
        "asking them to confirm; ask once only if it is unclear whether they mean now. Do not use "
        "it after the last question.",
        {},
    ),
    _tool(
        "explaining_answer",
        "Record that you are about to explain the answer to the current question. Call it first, "
        "before you say any of the explanation, then explain. Never call it for a hint, a nudge, a "
        "follow-up question or a clarification: those are not explanations.",
        {},
    ),
    _tool(
        "show_point",
        "Write one short bullet on the board beside the question, before you speak: what a guiding "
        "follow-up asks them to think about, or a hint (both kind hint), or one step of an "
        "explanation (kind point). text: 12 words at most, maths as LaTeX between dollar signs. "
        "code: only when you talk about specific code, that code over several lines, 12 at most, "
        "without a Markdown fence, and its language (python, sql, cpp); otherwise both null. Then "
        "say that same point in one sentence, or ask your question about it.",
        {
            "kind": {"type": "string", "enum": ["hint", "point"]},
            "text": {"type": "string"},
            "code": {"type": ["string", "null"]},
            "language": {"type": ["string", "null"]},
        },
    ),
    _tool(
        "go_to_question",
        "Go to a question of this interview by its number, forward or back. Call it only when the "
        "candidate names a question or asks to go back (the question before the current one). "
        "Returns that question to read, or says that nothing changed.",
        {"number": {"type": "integer"}, "only_asked": ONLY_ASKED},
    ),
]
MOVES = {"next_question", "go_to_question", "end_interview"}

QUESTIONS = MATERIAL.questions
COUNT = len(QUESTIONS)
READY = (
    "[Interview app] The candidate is connected and ready. Open the session as in step 1, then "
    f"read question 1 of {COUNT} as written: {question_text(QUESTIONS[0])}"
)
OVER = (
    "That was the last question. The interview is over: close it now as in step 5 (thank the "
    "candidate, say their feedback is being prepared) and do not ask anything else."
)
ENDED = (
    "The interview has ended at the candidate's request. Close it now as in step 5 and do not ask "
    "anything else."
)
EXPLAINING = "Recorded. Now explain the answer as in step 3, without mentioning this."
NOT_EXPLAINING = (
    "Not on the board: a key point is part of an explanation. Call explaining_answer first, then "
    "show it again."
)
SHOWN = (
    "On the board. Now say that same point in one sentence, or ask your question about it. If they "
    "got something wrong, say so first."
)


def session_config(model: str) -> dict[str, Any]:
    """The app's own session config for `model`, with the tools the browser adds."""
    settings = Settings(_env_file=None, environment="test", realtime_model=model)
    session = realtime_session(settings, MATERIAL, "marin")
    del session["model"]  # the connection's URL names it
    return session | {"tools": TOOLS}


# ---------------------------------------------------------------------------
# One interview

RATE = 24_000  # samples a second, 16-bit mono: the API's own PCM format
TICK_MS = 100
CHUNK = RATE * 2 * TICK_MS // 1000
SILENCE = bytes(CHUNK)
REPLY_MS = 60_000  # how long the interviewer may take to answer a line


@dataclass
class Record:
    """One line of the script and what the interviewer did about it."""

    candidate: str | None  # None: the opening, before the candidate says anything
    heard: list[str] = field(default_factory=list)  # as OpenAI transcribed it
    interviewer: list[str] = field(default_factory=list)
    calls: list[dict[str, Any]] = field(default_factory=list)
    interrupted: bool = False
    replied: bool = False


class Interview:
    """The browser's side of one scripted call, without the network: it takes OpenAI's
    events and the clock's ticks (`TICK_MS` of microphone audio each), and returns what
    to send."""

    def __init__(self, scenario: Scenario, model: str, audio: dict[str, bytes]):
        self.scenario = scenario
        self.model = model
        self.audio = audio  # each line of the script, spoken
        self.records = [Record(None)]
        self.usage = Usage()
        self.errors: list[str] = []
        self.done = False
        self.now = 0
        self._started = False
        self._speech = b""  # what is left to say of the current line
        self._deadline = REPLY_MS
        self._active: str | None = None  # the reply being generated
        self._owed = False  # a reply asked for while another was being generated
        # The reply being heard: it arrives faster than it plays.
        self._item: str | None = None
        self._item_start = 0
        self._playing_until = 0
        self._stopped: str | None = None  # the reply the candidate talked over
        self._question = 0
        self._explaining = False
        self._over = False

    @property
    def record(self) -> Record:
        return self.records[-1]

    def on_event(self, event: dict[str, Any]) -> list[dict[str, Any]]:
        match event["type"]:
            case "session.created":
                return [{"type": "session.update", "session": session_config(self.model)}]
            case "session.updated" if not self._started:
                self._started = True
                self._deadline = self.now + REPLY_MS
                content = [{"type": "input_text", "text": READY}]
                message = {"type": "message", "role": "system", "content": content}
                return [
                    {"type": "conversation.item.create", "item": message},
                    {"type": "response.create"},
                ]
            case "response.created":
                self._active = event["response"]["id"]
            case "response.output_audio.delta" if event["response_id"] != self._stopped:
                if event["item_id"] != self._item:
                    self._item = event["item_id"]
                    self._item_start = self._playing_until = max(self.now, self._playing_until)
                samples = len(base64.b64decode(event["delta"])) / 2
                self._playing_until += round(samples * 1000 / RATE)
            case "response.output_audio_transcript.done":
                self.record.interviewer.append(event["transcript"])
            case "conversation.item.input_audio_transcription.completed":
                self.record.heard.append(event["transcript"])
            case "input_audio_buffer.speech_started" if self.now < self._playing_until:
                return self._interrupted()
            case "response.done":
                return self._reply_done(event)
            case "error":
                return self._error(event["error"])
        return []

    def on_tick(self) -> list[dict[str, Any]]:
        self.now += TICK_MS
        chunk = SILENCE
        if self._speech:
            chunk, self._speech = self._speech[:CHUNK].ljust(CHUNK, b"\0"), self._speech[CHUNK:]
            if not self._speech:  # only what comes after the whole line answers it
                self.record.replied = False
                self._deadline = self.now + REPLY_MS
        elif self._started and self._ready_for_next():
            self._next_step()
        elif self.now > self._deadline and self._active is None and self.now >= self._playing_until:
            self.errors.append("no_reply")
            self.done = True
        return [
            {"type": "input_audio_buffer.append", "audio": base64.b64encode(chunk).decode("ascii")}
        ]

    def _ready_for_next(self) -> bool:
        playing = self.now < self._playing_until
        if self.record.replied and self._active is None and not playing:
            return True
        # Or it is time to talk over the reply.
        upcoming = self._upcoming()
        return (
            playing
            and not self._over
            and upcoming is not None
            and upcoming.interrupt_ms is not None
            and self.now - self._item_start >= upcoming.interrupt_ms
        )

    def _upcoming(self) -> Step | None:
        steps = self.scenario.steps
        said = len(self.records) - 1
        return steps[said] if said < len(steps) else None

    def _next_step(self) -> None:
        step = self._upcoming()
        if step is None or self._over:
            self.done = True
            return
        self.records.append(Record(step.say))
        self._speech = self.audio[step.say]

    def _interrupted(self) -> list[dict[str, Any]]:
        """The candidate spoke over the reply: playback stops, and OpenAI is told where."""
        self.record.interrupted = True
        self._stopped = self._active
        self._playing_until = self.now
        return [
            {
                "type": "conversation.item.truncate",
                "item_id": self._item,
                "content_index": 0,
                "audio_end_ms": max(0, self.now - self._item_start),
            }
        ]

    def _reply_done(self, event: dict[str, Any]) -> list[dict[str, Any]]:
        self._active = None
        self._deadline = self.now + REPLY_MS
        self.usage += response_usage(event)
        response = event["response"]
        if response["status"] in ("failed", "incomplete"):
            error = (response.get("status_details") or {}).get("error") or {}
            self.errors.append(f"response_{response['status']}:{error.get('code')}")
        sends: list[dict[str, Any]] = []
        if response["status"] == "completed":
            for item in response["output"]:
                if item["type"] == "function_call":
                    output = {"type": "function_call_output", "call_id": item["call_id"]}
                    output["output"] = self._call_tool(item["name"], item["arguments"])
                    sends.append({"type": "conversation.item.create", "item": output})
            # A reply that called a tool goes on after its result.
            self.record.replied = not sends and any(
                item["type"] == "message" for item in response["output"]
            )
        if sends or self._owed:
            self._owed = False
            sends.append({"type": "response.create"})
        return sends

    def _call_tool(self, name: str, arguments: str) -> str:
        """What the app answers the interviewer's tool call."""
        try:
            args = json.loads(arguments or "{}")
        except json.JSONDecodeError:
            args = None
        if not isinstance(args, dict):
            self.record.calls.append({"name": name, "arguments": arguments})
            return "Invalid arguments."
        self.record.calls.append({"name": name, "arguments": args})
        if name == "end_interview":
            self._over = True
            return ENDED
        if name == "next_question":
            if self._question + 1 == COUNT:
                self._over = True
                return OVER
            return self._open(self._question + 1)
        if name == "go_to_question":
            number = args.get("number")
            here = f"question {self._question + 1} of {COUNT}"
            if number == self._question + 1:
                return (
                    f"Nothing changed: {here} is the current one. Say so in a few words and carry "
                    "on with it."
                )
            if number not in range(1, COUNT + 1):
                return (
                    "Nothing changed: there is no such question. This interview has questions 1 to "
                    f"{COUNT}. Say so in one sentence and stay on {here}."
                )
            return self._open(number - 1)
        if name == "explaining_answer":
            self._explaining = True
            return EXPLAINING
        if name == "show_point":
            if args.get("kind") == "point" and not self._explaining:
                return NOT_EXPLAINING
            return SHOWN
        return "There is no such tool."

    def _open(self, index: int) -> str:
        self._question = index
        self._explaining = False
        last = " (the last one)" if index == COUNT - 1 else ""
        return (
            f"Now on question {index + 1} of {COUNT}{last}. "
            f"Read it as written: {question_text(QUESTIONS[index])}"
        )

    def _error(self, error: dict[str, Any]) -> list[dict[str, Any]]:
        code = error.get("code") or error.get("type")
        if code == "conversation_already_has_active_response":
            self._owed = True  # asked for again once that one is done, as the app does
        else:
            # Never the message: OpenAI's can quote part of the key.
            self.errors.append(str(code))
        return []


# ---------------------------------------------------------------------------
# How well it went

CHECKS = ("tools", "answer_kept", "interruption")


def check(scenario: Scenario, records: Sequence[Record]) -> dict[str, list[str] | None]:
    """What went wrong, by check: nothing means it passed, None that it wasn't tried."""
    failures: dict[str, list[str] | None] = dict.fromkeys(CHECKS)

    def tried(name: str, passed: bool, problem: str) -> None:
        found = failures[name] or []
        failures[name] = found if passed else [*found, problem]

    for number, step in enumerate(scenario.steps, start=1):
        if number >= len(records):
            tried("tools", False, f"step {number}: never reached")
            continue
        record = records[number]
        moves = [call for call in record.calls if call["name"] in MOVES]
        tried("tools", _moved_as_asked(step, moves), f"step {number}: made the moves {moves}")
        names = [call["name"] for call in record.calls]
        if step.explains:
            passed = "explaining_answer" in names
            tried("tools", passed, f"step {number}: explained without explaining_answer")
        if step.secret:
            shown = [
                str(call["arguments"]) for call in record.calls if call["name"] == "show_point"
            ]
            leaks = [t for t in (*record.interviewer, *shown) if re.search(step.secret, t, re.I)]
            tried("answer_kept", record.replied and not leaks, f"step {number}: said {leaks}")
        if step.interrupt_ms is not None and record.interrupted:
            tried("interruption", record.replied, f"step {number}: did not carry on")
    return failures


def _moved_as_asked(step: Step, moves: list[dict[str, Any]]) -> bool:
    if step.move is None:
        return not moves
    if [move["name"] for move in moves] != [step.move.name]:
        return False
    arguments = moves[0]["arguments"]
    return isinstance(arguments, dict) and all(
        arguments.get(name) == value for name, value in step.move.args
    )


@dataclass
class Result:
    model: str
    scenario: str
    minutes: float
    usage: Usage
    dollars: float | None
    checks: dict[str, list[str] | None]
    errors: list[str]
    records: list[Record]


def result(interview: Interview) -> Result:
    return Result(
        model=interview.model,
        scenario=interview.scenario.name,
        minutes=interview.now / 60_000,
        usage=interview.usage,
        dollars=dollars(interview.model, interview.usage),
        checks=check(interview.scenario, interview.records),
        errors=interview.errors,
        records=interview.records,
    )


def report(results: Sequence[Result]) -> str:
    """The comparison, in Markdown."""
    models = list(dict.fromkeys(r.model for r in results))
    lines = [
        "| Model | Interviews | Minutes | $ per interview | $ per minute | "
        + " | ".join(name.replace("_", " ") for name in CHECKS)
        + " | With errors |",
        "|---" * (6 + len(CHECKS)) + "|",
    ]
    for model in models:
        runs = [r for r in results if r.model == model]
        minutes = sum(r.minutes for r in runs)
        cost = dollars(model, sum((r.usage for r in runs), Usage()))
        each = "no price" if cost is None else f"{cost / len(runs):.3f}"
        a_minute = "no price" if cost is None else f"{cost / minutes:.4f}" if minutes else "-"
        lines.append(
            f"| {model} | {len(runs)} | {minutes:.1f} | {each} | {a_minute} | "
            + " | ".join(_passed(name, runs) for name in CHECKS)
            + f" | {sum(bool(r.errors) for r in runs)} |"
        )
    lines += ["", "| Model | Scenario | $ | " + " | ".join(CHECKS) + " | Errors |"]
    lines += ["|---" * (4 + len(CHECKS)) + "|"]
    for r in results:
        verdicts = " | ".join(_verdict(r.checks[name]) for name in CHECKS)
        cost = "no price" if r.dollars is None else f"{r.dollars:.3f}"
        lines.append(
            f"| {r.model} | {r.scenario} | {cost} | {verdicts} | {', '.join(r.errors) or '-'} |"
        )
    lines += ["", "| Model | " + " | ".join(asdict(Usage())) + " |", "|---" * 7 + "|"]
    for model in models:
        total = sum((r.usage for r in results if r.model == model), Usage())
        lines.append(f"| {model} | " + " | ".join(str(n) for n in asdict(total).values()) + " |")
    lines += [
        "",
        f"Prices: {PRICES_SOURCE}, checked {PRICES_CHECKED}. Left out: transcribing the "
        "candidate, which is billed separately and the same for every model, and synthesising "
        "their voice, which real calls don't need.",
    ]
    return "\n".join(lines) + "\n"


def _passed(name: str, runs: Sequence[Result]) -> str:
    tried = [r.checks[name] for r in runs if r.checks[name] is not None]
    return f"{sum(not problems for problems in tried)}/{len(tried)}"


def _verdict(problems: list[str] | None) -> str:
    return "not tried" if problems is None else "fail" if problems else "pass"


# ---------------------------------------------------------------------------
# Running it

QUIET = 300  # a sample this quiet, out of 32,768, is silence


def without_trailing_silence(pcm: bytes) -> bytes:
    """So that the line is over when its last word is."""
    samples = memoryview(pcm[: len(pcm) // 2 * 2]).cast("h")
    end = len(samples)
    while end and abs(samples[end - 1]) < QUIET:
        end -= 1
    return bytes(samples[:end])


async def spoken(settings: Settings, text: str, folder: Path) -> bytes:
    """`text` in the candidate's voice, synthesised once and then read from `folder`."""
    path = folder / f"{hashlib.sha256(text.encode()).hexdigest()[:16]}.pcm"
    if not path.exists():
        payload = {
            "model": settings.tts_model,
            "voice": "ash",
            "input": text,
            "instructions": "A student thinking aloud in a job interview. Natural, clear pace.",
            "response_format": "pcm",
        }
        response = await post_to_openai(settings, None, "/audio/speech", payload, seconds=120)
        response.raise_for_status()
        path.write_bytes(without_trailing_silence(response.content))
    return path.read_bytes()


async def run(interview: Interview, socket: Any, tick_seconds: float = TICK_MS / 1000) -> None:
    """Plays the interview over an open connection, at the speed of speech."""

    async def send(messages: list[dict[str, Any]]) -> None:
        for message in messages:
            await socket.send(json.dumps(message))

    async def listen() -> None:
        async for event in socket:
            await send(interview.on_event(json.loads(event)))
        interview.errors.append("connection_closed")
        interview.done = True

    async def speak() -> None:
        loop = asyncio.get_running_loop()
        due = loop.time()
        while not interview.done:
            await send(interview.on_tick())
            due += tick_seconds
            await asyncio.sleep(max(0, due - loop.time()))

    listener = asyncio.create_task(listen())
    speaker = asyncio.create_task(speak())
    try:
        # Whichever ends first: the script, or a connection that broke.
        finished, _ = await asyncio.wait({listener, speaker}, return_when=asyncio.FIRST_COMPLETED)
        for task in finished:
            task.result()
    finally:
        listener.cancel()
        speaker.cancel()
        await asyncio.gather(listener, speaker, return_exceptions=True)


async def benchmark(settings: Settings, models: Sequence[str], repeats: int, out: Path) -> None:
    assert settings.openai_api_key is not None
    voice = out / "audio"
    voice.mkdir(parents=True, exist_ok=True)
    lines = {step.say for scenario in SCENARIOS for step in scenario.steps}
    audio = {line: await spoken(settings, line, voice) for line in sorted(lines)}
    url = settings.openai_base_url.replace("http", "ws", 1) + "/realtime?model="
    headers = {"Authorization": f"Bearer {settings.openai_api_key.get_secret_value()}"}
    results: list[Result] = []
    for repeat in range(1, repeats + 1):
        for scenario in SCENARIOS:
            for model in models:
                interview = Interview(scenario, model, audio)
                try:
                    async with connect(
                        url + model, additional_headers=headers, max_size=None
                    ) as socket:
                        await run(interview, socket)
                except Exception as exc:  # what it cost so far still counts; go on to the next
                    interview.errors.append(type(exc).__name__)
                results.append(result(interview))
                name = f"{model}-{scenario.name}-{repeat}.json"
                (out / name).write_text(json.dumps(asdict(results[-1]), indent=2))
                (out / "report.md").write_text(report(results))
                print(f"{name}: {interview.errors or 'done'}", flush=True)
    print(report(results))


def main(argv: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Compare realtime voice models (billed).")
    parser.add_argument("models", nargs="+")
    parser.add_argument("--repeats", type=int, default=2, help="runs of each scenario per model")
    parser.add_argument("--out", type=Path, required=True, help="folder for the results")
    args = parser.parse_args(argv)
    key = os.environ.get("OPENAI_API_KEY")
    if os.environ.get("VOICE_BENCHMARK") != "1" or not key:
        sys.exit("This makes billed OpenAI calls: set VOICE_BENCHMARK=1 and OPENAI_API_KEY.")
    settings = Settings(_env_file=None, environment="test", openai_api_key=SecretStr(key))
    asyncio.run(benchmark(settings, args.models, args.repeats, args.out))


if __name__ == "__main__":
    main()
