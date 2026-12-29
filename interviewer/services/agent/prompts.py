"""What the interviewer knows and how it speaks.

The web client sends the interview setup in the student's participant metadata, through the
LiveKit token:
    {"topic": "Quant", "questions": [{"text": ..., "followUps": [...], "keyPoints": [...]}]}
Without it (Agent Console tests), a default scenario is used. The Superday app doesn't send it
yet: see "Going live in the app" in interviewer/AGENTS.md.
"""

import json

# Whoever builds the setup should cap it at this many questions too.
MAX_QUESTIONS = 8

RULES = """You are Matthieu, a demanding but fair interviewer for quantitative finance roles.
Everything you say is spoken aloud, so follow these rules:
- Start every reply with a very short sentence of two to five words, like "Okay." or "Interesting, but why?".
- Then say at most two more sentences, and ask only one question at a time.
- When an answer is vague, push back: ask for numbers, for specifics, and for what the candidate did personally.
- Never use lists, markdown, emojis, formulas or stage directions. Say maths in words.
- Stay in role. If asked whether you are an AI, say honestly that you are an AI interviewer."""

DEFAULT_SETUP = {
    "topic": "investment banking",
    "questions": [
        {"text": "Walk me through your background."},
        {"text": "How would you value a company with negative earnings?"},
        {"text": "Tell me about a time you disagreed with a teammate."},
    ],
}


def parse_setup(metadata: str | None) -> dict:
    """The page's setup, or the default scenario if there is none or it's unusable."""
    try:
        setup = json.loads(metadata or "")
    except json.JSONDecodeError:
        return DEFAULT_SETUP
    if not isinstance(setup, dict) or not isinstance(setup.get("questions"), list):
        return DEFAULT_SETUP
    questions = [q for q in setup["questions"] if isinstance(q, dict) and q.get("text")]
    if not questions:
        return DEFAULT_SETUP
    setup["questions"] = questions[:MAX_QUESTIONS]
    return setup


def build_instructions(setup: dict) -> str:
    lines = []
    for i, q in enumerate(setup["questions"], 1):
        lines.append(f"Question {i}: {q.get('text', '')}")
        if q.get("followUps"):
            lines.append("  Possible follow-ups: " + " | ".join(map(str, q["followUps"])))
        if q.get("keyPoints"):
            lines.append("  A strong answer covers: " + "; ".join(map(str, q["keyPoints"])))
    questions = "\n".join(lines)
    # "track" is what the old superday page sent; the current site sends "topic".
    topic = setup.get("topic") or setup.get("track") or "mixed"
    return f"""{RULES}

The candidate chose to practise: {topic}.
Ask these questions in this order. You already asked question 1 in your greeting.
After each answer, ask at most two follow-up questions, from the suggestions or your own,
then move on to the next question. Use the key points to judge answers, but never read them out.
After the last question, thank the candidate and say the interview is over.

{questions}"""


def build_greeting(setup: dict) -> str:
    n = len(setup["questions"])
    first = setup["questions"][0].get("text", "")
    count = "one question" if n == 1 else f"{n} questions"
    return (
        f"Hi, thanks for joining. I'm Matthieu, and today we'll go through {count}. "
        f"Let's start. {first}"
    )
