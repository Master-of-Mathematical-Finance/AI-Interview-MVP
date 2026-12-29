import json

import pytest

from services.agent.prompts import (
    DEFAULT_SETUP,
    MAX_QUESTIONS,
    build_greeting,
    build_instructions,
    parse_setup,
)


def setup_json(**setup) -> str:
    return json.dumps(setup)


@pytest.mark.parametrize(
    "metadata",
    [None, "", "not json", "[]", '{"questions": []}', '{"questions": "x"}', '{"topic": "Quant"}'],
)
def test_unusable_metadata_falls_back_to_the_default_scenario(metadata):
    assert parse_setup(metadata) is DEFAULT_SETUP


def test_malformed_questions_are_dropped():
    setup = parse_setup(setup_json(questions=["junk", {"nope": 1}, {"text": "Why quant?"}]))
    assert setup["questions"] == [{"text": "Why quant?"}]


def test_questions_are_capped():
    setup = parse_setup(setup_json(questions=[{"text": f"q{i}"} for i in range(MAX_QUESTIONS + 4)]))
    assert len(setup["questions"]) == MAX_QUESTIONS


def test_instructions_list_the_questions_with_follow_ups_and_key_points():
    setup = parse_setup(
        setup_json(
            topic="Quant",
            questions=[
                {"text": "What is a martingale?", "followUps": ["Example?"], "keyPoints": ["fair"]}
            ],
        )
    )
    text = build_instructions(setup)
    assert "The candidate chose to practise: Quant." in text
    assert "Question 1: What is a martingale?" in text
    assert "Possible follow-ups: Example?" in text
    assert "A strong answer covers: fair" in text


def test_old_track_field_still_names_the_topic():
    setup = parse_setup(setup_json(track="Trading", questions=[{"text": "q"}]))
    assert "The candidate chose to practise: Trading." in build_instructions(setup)


def test_greeting_counts_the_questions_and_asks_the_first():
    one = build_greeting({"questions": [{"text": "Why quant?"}]})
    assert "one question" in one and one.endswith("Why quant?")
    three = build_greeting(DEFAULT_SETUP)
    assert "3 questions" in three and three.endswith("Walk me through your background.")
