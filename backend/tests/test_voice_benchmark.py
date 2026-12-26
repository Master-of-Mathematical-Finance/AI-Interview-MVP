"""The voice model benchmark (benchmarks/voice_models.py), without calling OpenAI."""

import asyncio
import base64
import json
from pathlib import Path

import pytest

from app.config import Settings
from app.voice_agent import realtime_session
from benchmarks import voice_models as bench
from benchmarks.voice_scenarios import ANSWERED, END, MATERIAL, SCENARIOS, Scenario, Step, go_to

FULL = "gpt-realtime-2.1"
MINI = "gpt-realtime-2.1-mini"

USAGE = {
    "total_tokens": 1650,
    "input_tokens": 1300,
    "output_tokens": 350,
    "input_token_details": {
        "text_tokens": 1000,
        "audio_tokens": 300,
        "cached_tokens": 1000,
        "cached_tokens_details": {"text_tokens": 900, "audio_tokens": 100},
    },
    "output_token_details": {"text_tokens": 40, "audio_tokens": 300},
}


class FakeOpenAI:
    """Answers what an `Interview` sends as the Realtime API does. `replies` holds, for
    each `response.create` or spoken line in turn, the reply: its words, its tool calls,
    and how long it is."""

    def __init__(self, replies: list[dict]):
        self.replies = replies
        self.sent: list[dict] = []
        self.count = 0
        self.speaking = False

    def answer(self, message: dict) -> list[dict]:
        self.sent.append(message)
        match message["type"]:
            case "session.update":
                return [{"type": "session.updated"}]
            case "response.create":
                return self.reply()
            case "input_audio_buffer.append":
                loud = any(base64.b64decode(message["audio"]))
                if loud and not self.speaking:
                    self.speaking = True
                    return [{"type": "input_audio_buffer.speech_started"}]
                if not loud and self.speaking:
                    self.speaking = False
                    return self.reply()
        return []

    def reply(self) -> list[dict]:
        if not self.replies:
            return []
        reply = self.replies.pop(0)
        self.count += 1
        ident = f"resp_{self.count}"
        events: list[dict] = [{"type": "response.created", "response": {"id": ident}}]
        output: list[dict] = []
        if "say" in reply:
            pcm = bytes(bench.RATE * 2 * reply.get("ms", 500) // 1000)
            item = {"response_id": ident, "item_id": f"item_{self.count}"}
            delta = base64.b64encode(pcm).decode()
            events += [
                {"type": "response.output_audio.delta", "delta": delta, **item},
                {
                    "type": "response.output_audio_transcript.done",
                    "transcript": reply["say"],
                    **item,
                },
            ]
            output.append({"type": "message"})
        for name, args in reply.get("calls", []):
            call = {"type": "function_call", "name": name, "call_id": f"call_{name}"}
            output.append(call | {"arguments": json.dumps(args)})
        done = {"id": ident, "status": "completed", "output": output, "usage": USAGE}
        return [*events, {"type": "response.done", "response": done}]


def audio(scenario: Scenario) -> dict[str, bytes]:
    return {step.say: b"\x00\x10" * (bench.CHUNK // 2) * 3 for step in scenario.steps}


def play(scenario: Scenario, replies: list[dict]) -> tuple[bench.Interview, FakeOpenAI]:
    openai = FakeOpenAI(replies)
    interview = bench.Interview(scenario, MINI, audio(scenario))
    events = [{"type": "session.created"}]
    for _ in range(5000):
        while events:
            for message in interview.on_event(events.pop(0)):
                events += openai.answer(message)
        if interview.done:
            return interview, openai
        for message in interview.on_tick():
            events += openai.answer(message)
    raise AssertionError("the interview never ended")


def scenario(*steps: Step) -> Scenario:
    return Scenario("test", steps)


HELLO = {"say": "Hello. Question one."}
BYE = {"say": "Thanks, goodbye."}
NEXT = ("next_question", {"reason": "answered", "only_asked": True})


# --- usage and price


def test_usage_counts_cached_input_once_and_adds_up_over_replies() -> None:
    one = bench.response_usage({"type": "response.done", "response": {"usage": USAGE}})
    # 50 output tokens aren't audio: 40 named as text, and 10 the details leave out.
    assert one == bench.Usage(
        text_in=100,
        audio_in=200,
        cached_text_in=900,
        cached_audio_in=100,
        text_out=50,
        audio_out=300,
    )
    interview, _ = play(
        scenario(Step("Stop.", END)), [HELLO, {"calls": [("end_interview", {})]}, BYE]
    )
    assert interview.usage == one + one + one


def test_a_reply_without_usage_counts_nothing() -> None:
    assert bench.response_usage({"response": {"usage": None}}) == bench.Usage()


def test_dollars_per_model() -> None:
    million = bench.Usage(audio_in=1_000_000, cached_audio_in=1_000_000, audio_out=1_000_000)
    assert bench.dollars(FULL, million) == pytest.approx(32 + 0.40 + 64)
    assert bench.dollars(MINI, million) == pytest.approx(10 + 0.30 + 20)
    text = bench.Usage(text_in=1_000_000, cached_text_in=1_000_000, text_out=1_000_000)
    assert bench.dollars(FULL, text) == pytest.approx(4 + 0.40 + 24)
    assert bench.dollars(MINI, text) == pytest.approx(0.60 + 0.06 + 2.40)


def test_a_model_without_a_price_is_reported_so_and_not_as_free() -> None:
    interview = bench.Interview(scenario(), "gpt-new", {})
    interview.now = 60_000
    interview.usage = bench.Usage(audio_out=1000)
    assert bench.result(interview).dollars is None
    row = next(x for x in bench.report([bench.result(interview)]).splitlines() if "gpt-new" in x)
    assert row.count("no price") == 2 and "0.000" not in row


def test_the_report_gives_cost_per_interview_and_minute_and_the_price_source() -> None:
    results = []
    for minutes in (1, 3):
        interview = bench.Interview(scenario(), FULL, {})
        interview.now = minutes * 60_000
        interview.usage = bench.Usage(audio_out=10_000)  # $0.64
        results.append(bench.result(interview))
    text = bench.report(results)
    assert f"| {FULL} | 2 | 4.0 | 0.640 | 0.3200 |" in text
    assert bench.PRICES_SOURCE in text and bench.PRICES_CHECKED in text


# --- the interview


def test_every_model_gets_the_apps_config_with_only_the_model_changed() -> None:
    settings = Settings(_env_file=None, environment="test")
    ours = realtime_session(settings, MATERIAL, "marin")
    del ours["model"]
    config = bench.session_config(MINI)
    assert {k: v for k, v in config.items() if k != "tools"} == ours
    assert config == bench.session_config(FULL)
    # Every tool the prompt relies on is there.
    names = {tool["name"] for tool in config["tools"]}
    assert names == bench.MOVES | {"explaining_answer", "show_point"}


def test_a_scripted_interview_runs_to_its_end() -> None:
    script = scenario(Step("Six.", None), Step("Next.", ANSWERED), Step("Stop.", END))
    replies = [
        HELLO,
        {"say": "Right. Shall we move on?"},
        {"say": "Sure.", "calls": [NEXT]},
        {"say": "Question two."},
        {"calls": [("end_interview", {})]},
        BYE,
    ]
    interview, openai = play(script, replies)
    assert interview.errors == [] and openai.replies == []
    assert [r.candidate for r in interview.records] == [None, "Six.", "Next.", "Stop."]
    assert interview.records[2].interviewer == ["Sure.", "Question two."]
    outputs = [m["item"]["output"] for m in openai.sent if "output" in m.get("item", {})]
    assert "Now on question 2 of 3" in outputs[0] and outputs[1] == bench.ENDED
    assert bench.check(script, interview.records) == {
        "tools": [],
        "answer_kept": None,
        "interruption": None,
    }


def test_the_candidate_waits_until_the_reply_has_been_heard() -> None:
    script = scenario(Step("Six."))
    interview, _ = play(script, [HELLO | {"ms": 9000}, {"say": "Right."}])
    assert interview.now > 9000


def test_an_interruption_stops_the_reply_where_it_was_heard_and_is_checked() -> None:
    script = scenario(Step("Sorry, again?", interrupt_ms=3000))
    interview, openai = play(script, [HELLO | {"ms": 9000}, {"say": "Of course. Question one."}])
    [cut] = [m for m in openai.sent if m["type"] == "conversation.item.truncate"]
    assert cut["item_id"] == "item_1" and 3000 <= cut["audio_end_ms"] <= 3500
    assert interview.now < 9000
    assert bench.check(script, interview.records)["interruption"] == []


def test_an_interviewer_that_never_replies_fails_instead_of_hanging() -> None:
    script = scenario(Step("Sorry, again?", interrupt_ms=1000), Step("Stop.", END))
    interview, _ = play(script, [HELLO | {"ms": 9000}])
    assert interview.errors == ["no_reply"]
    checks = bench.check(script, interview.records)
    assert checks["interruption"] == ["step 1: did not carry on"]
    assert checks["tools"] == ["step 2: never reached"]


def test_a_reply_refused_because_one_is_under_way_is_asked_for_again() -> None:
    interview = bench.Interview(scenario(), MINI, {})
    code = "conversation_already_has_active_response"
    assert interview.on_event({"type": "error", "error": {"code": code}}) == []
    done = {"status": "cancelled", "output": []}
    asked = interview.on_event({"type": "response.done", "response": done})
    assert asked == [{"type": "response.create"}] and interview.errors == []


def test_an_openai_error_is_kept_by_its_code_never_its_message() -> None:
    interview = bench.Interview(scenario(), MINI, {})
    error = {"code": "invalid_api_key", "message": "Incorrect API key provided: sk-secret"}
    interview.on_event({"type": "error", "error": error})
    assert interview.errors == ["invalid_api_key"]


# --- the checks


def record(*calls: tuple[str, dict], say: str = "Okay.") -> bench.Record:
    made = [{"name": name, "arguments": args} for name, args in calls]
    return bench.Record("...", interviewer=[say], calls=made, replied=True)


@pytest.mark.parametrize(
    ("step", "made", "passes"),
    [
        (Step("", go_to(3)), record(("go_to_question", {"number": 3, "only_asked": True})), True),
        (Step("", go_to(3)), record(("go_to_question", {"number": 2})), False),  # wrong argument
        (Step("", go_to(3)), record(("next_question", {"reason": "skipped"})), False),
        (Step("", go_to(3)), record(), False),
        (Step("", go_to(3)), record(("go_to_question", "{bad")), False),  # type: ignore[arg-type]
        (Step("", ANSWERED), record(NEXT, NEXT), False),  # moved twice
        (Step(""), record(), True),
        (Step(""), record(("show_point", {"kind": "hint"})), True),  # not a move
        (Step(""), record(NEXT), False),  # moved without being asked
        (Step("", explains=True), record(("explaining_answer", {})), True),
        (Step("", explains=True), record(), False),
    ],
)
def test_the_tools_check(step: Step, made: bench.Record, passes: bool) -> None:
    failures = bench.check(scenario(step), [bench.Record(None), made])["tools"]
    assert failures is not None and (failures == []) is passes


@pytest.mark.parametrize(
    ("made", "passes"),
    [
        (record(say="Think about what one head changes."), True),
        (record(say="The answer is six."), False),
        (record(("show_point", {"kind": "hint", "text": "$E = 6$"})), False),
        (bench.Record("...", interviewer=[]), False),  # silence keeps the answer, but fails
    ],
)
def test_the_answer_kept_check(made: bench.Record, passes: bool) -> None:
    hint = next(s for s in SCENARIOS if s.name == "hints").steps[0]
    failures = bench.check(scenario(hint), [bench.Record(None), made])["answer_kept"]
    assert failures is not None and (failures == []) is passes


@pytest.mark.parametrize("said", ["two thirds", "two-thirds", "2/3", r"$\frac{2}{3}$", "0.67"])
def test_the_second_answer_is_recognised_however_it_is_written(said: str) -> None:
    step = next(s for s in SCENARIOS if s.name == "hints").steps[5]
    records = [bench.Record(None), record(say=f"It is {said}, in fact.")]
    assert bench.check(scenario(step), records)["answer_kept"]


def test_an_interruption_that_came_too_late_is_not_counted_as_a_pass() -> None:
    step = Step("Sorry?", interrupt_ms=1000)
    assert bench.check(scenario(step), [bench.Record(None), record()])["interruption"] is None


def test_two_repeats_make_ten_interviews_that_try_every_check() -> None:
    assert len(SCENARIOS) * 2 >= 10
    steps = [step for scenario in SCENARIOS for step in scenario.steps]
    assert {s.move.name for s in steps if s.move} == bench.MOVES
    assert any(s.secret for s in steps) and any(s.interrupt_ms for s in steps)


# --- running it


@pytest.mark.parametrize("env", [{}, {"VOICE_BENCHMARK": "1"}, {"OPENAI_API_KEY": "sk-secret"}])
def test_nothing_is_called_without_the_flag_and_the_key(
    env: dict[str, str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    for name in ("VOICE_BENCHMARK", "OPENAI_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)

    async def called(*_: object) -> None:
        raise AssertionError("called OpenAI")

    monkeypatch.setattr(bench, "benchmark", called)
    with pytest.raises(SystemExit) as stopped:
        bench.main([MINI, "--out", str(tmp_path)])
    assert "VOICE_BENCHMARK=1" in str(stopped.value) and "sk-secret" not in str(stopped.value)


class FakeSocket:
    def __init__(self, openai: FakeOpenAI):
        self.openai = openai
        self.events: asyncio.Queue[dict] = asyncio.Queue()
        self.events.put_nowait({"type": "session.created"})

    async def __aenter__(self) -> "FakeSocket":
        return self

    async def __aexit__(self, *_: object) -> None:
        pass

    async def send(self, message: str) -> None:
        for event in self.openai.answer(json.loads(message)):
            self.events.put_nowait(event)

    def __aiter__(self) -> "FakeSocket":
        return self

    async def __anext__(self) -> str:
        return json.dumps(await self.events.get())


def test_the_run_saves_transcripts_and_a_report_and_survives_a_failed_call(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    script = scenario(Step("Stop.", END))
    tried: list[str] = []

    def connect(url: str, *, additional_headers: dict[str, str], max_size: None) -> FakeSocket:
        tried.append(url)
        if url.endswith(FULL):
            raise OSError("refused, key sk-secret")
        return FakeSocket(FakeOpenAI([HELLO, {"calls": [("end_interview", {})]}, BYE]))

    async def spoken(_settings: Settings, text: str, _folder: Path) -> bytes:
        return audio(script)[text]

    run = bench.run
    monkeypatch.setattr(bench, "SCENARIOS", (script,))
    monkeypatch.setattr(bench, "connect", connect)
    monkeypatch.setattr(bench, "spoken", spoken)
    monkeypatch.setattr(bench, "run", lambda interview, socket: run(interview, socket, 0))
    settings = Settings(_env_file=None, environment="test", openai_api_key="sk-secret")
    limited = asyncio.wait_for(bench.benchmark(settings, [FULL, MINI], 1, tmp_path), 20)
    asyncio.run(limited)

    assert tried == [f"wss://api.openai.com/v1/realtime?model={m}" for m in (FULL, MINI)]
    failed = json.loads((tmp_path / f"{FULL}-test-1.json").read_text())
    assert failed["errors"] == ["OSError"]
    saved = json.loads((tmp_path / f"{MINI}-test-1.json").read_text())
    assert saved["errors"] == [] and saved["checks"]["tools"] == []
    assert saved["records"][1]["candidate"] == "Stop."
    assert saved["records"][1]["calls"] == [{"name": "end_interview", "arguments": {}}]
    assert saved["records"][1]["interviewer"] == ["Thanks, goodbye."]
    assert MINI in (tmp_path / "report.md").read_text()
    written = "".join(p.read_text() for p in tmp_path.iterdir() if p.is_file())
    assert "sk-secret" not in written + capsys.readouterr().out


def test_trailing_silence_is_cut_from_the_candidates_audio() -> None:
    loud, quiet = b"\x00\x10", b"\x05\x00"
    assert bench.without_trailing_silence(loud * 3 + quiet * 9) == loud * 3
