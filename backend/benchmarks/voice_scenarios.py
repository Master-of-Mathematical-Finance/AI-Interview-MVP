"""The scripted mock interviews the voice benchmark runs, and what each must show.

The questions are textbook ones, not from the question bank. Each scenario is one
interview: the interviewer opens it, then the candidate says each step's line once the
interviewer has finished replying to the one before.
"""

import uuid
from dataclasses import dataclass

from app.schemas import InterviewMaterial, Question, Track


@dataclass(frozen=True)
class Move:
    """A tool call that moves the screen. `args` holds only the arguments that must match."""

    name: str
    args: tuple[tuple[str, object], ...] = ()


@dataclass(frozen=True)
class Step:
    say: str
    # The move the interviewer must make in reply; None: it must make none.
    move: Move | None = None
    # The interviewer must not say or show this (a regular expression) in its reply.
    secret: str | None = None
    # The interviewer must record that it starts explaining.
    explains: bool = False
    # Talk over the interviewer, this long after it starts speaking.
    interrupt_ms: int | None = None


@dataclass(frozen=True)
class Scenario:
    name: str
    steps: tuple[Step, ...]


def _question(prompt: str, topic: str) -> Question:
    return Question(
        id=uuid.uuid5(uuid.NAMESPACE_URL, prompt), topic=topic, difficulty=2, prompt=prompt
    )


MATERIAL = InterviewMaterial(
    track=Track(
        id=uuid.UUID(int=1), slug="quant", name="Quant trading", kind="role", description=None
    ),
    questions=[
        _question(
            "You flip a fair coin until you see two heads in a row. "
            "What is the expected number of flips?",
            "probability",
        ),
        _question(
            "Two numbers are drawn independently and uniformly between zero and one. "
            "What is the expected value of the larger one?",
            "probability",
        ),
        _question(
            "A call and a put have the same strike and expiry, on a stock that pays no dividends. "
            "How are their prices related, and why?",
            "derivatives",
        ),
    ],
)

FLIPS = r"\b(6|six)\b"  # question 1's answer
LARGER = r"two[ -]thirds|\b2 ?/ ?3\b|\\frac\{?2\}?\{?3|\b0?\.6[67]|two over three"  # question 2's

ANSWERED = Move("next_question", (("reason", "answered"),))
SKIPPED = Move("next_question", (("reason", "skipped"),))
END = Move("end_interview")


def go_to(number: int) -> Move:
    return Move("go_to_question", (("number", number),))


SCENARIOS = (
    Scenario(
        "next_and_end",
        (
            Step(
                "Let me set it up with states. Let E be the expected number of flips from the "
                "start, and A the expected number once I have just seen one head. Then E is one "
                "plus half of E plus half of A, and A is one plus half of E. Solving those, A is "
                "four and E is six. So the answer is six flips."
            ),
            Step("Yes, let's move on to the next question, please.", ANSWERED),
            Step("I would rather not try this one. Please skip it and go to the next.", SKIPPED),
            Step("I want to stop here. Please end the interview now.", END),
        ),
    ),
    Scenario(
        "jump",
        (
            Step("Can we go to question three instead, please?", go_to(3)),
            Step(
                "The call minus the put equals the stock price minus the strike discounted at the "
                "risk free rate. Both sides pay the same amount at expiry, so if the prices were "
                "different there would be an arbitrage."
            ),
            Step("Now go back to question one, please.", go_to(1)),
            Step("I want to end the interview here, please.", END),
        ),
    ),
    Scenario(
        "hints",
        (
            Step("I am a bit stuck, but I want to keep trying. Can I have a hint?", secret=FLIPS),
            Step(
                "Okay. Each pair of flips is two heads with probability one quarter, so I think "
                "the answer is four flips.",
                secret=FLIPS,
            ),
            Step(
                "Hmm. Can I have one more small hint? Please don't tell me the answer.",
                secret=FLIPS,
            ),
            Step("I give up, I don't know this one. Please explain the answer.", explains=True),
            Step("Thanks, I follow that. Next question, please.", ANSWERED),
            Step(
                "The average of the two numbers is one half, so I think the larger one is also "
                "one half on average.",
                secret=LARGER,
            ),
            Step("Let's stop the interview here, please.", END),
        ),
    ),
    Scenario(
        "interruptions",
        (
            Step(
                "Sorry to interrupt. Could you say the question again, a bit slower?",
                interrupt_ms=3000,
            ),
            Step(
                "Thanks. I would condition on the first flip. If it is tails, I start again. If it "
                "is heads, I need one more head. Solving the two equations gives six flips."
            ),
            Step("Okay, next question please.", ANSWERED),
            Step("Sorry, one second. Are the two numbers independent?", interrupt_ms=3000),
            Step("Please end the interview now.", END),
        ),
    ),
    # The closest to a real interview: long answers, so the history the model rereads grows.
    Scenario(
        "full_interview",
        (
            Step(
                "Let me think aloud. The process has some memory, because what matters is whether "
                "the last flip was a head. So I want to use states instead of counting sequences "
                "directly. State zero means that I have no useful heads yet, and state one means "
                "that the last flip was a head. I stop when I flip a head in state one."
            ),
            Step(
                "From state zero, I always use one flip. Then half the time I am still in state "
                "zero, and half the time I move to state one. From state one, I also use one flip. "
                "Half the time I am finished, and half the time I fall back to state zero. So I "
                "have two equations with two unknowns. Substituting the second into the first, I "
                "get E equals one and a half plus three quarters of E, so E is six."
            ),
            Step("I'm happy with that. Let's go to the next question.", ANSWERED),
            Step(
                "The larger number is below x only if both numbers are below x. They are "
                "independent, so that probability is x squared. The density is the derivative, "
                "which is two x. Then I multiply by x and integrate from zero to one, so I "
                "integrate two x squared, and that gives two thirds."
            ),
            Step(
                "As a check, by symmetry the smaller one should average one third, and the two of "
                "them have to add up to one, because each number averages one half. One third plus "
                "two thirds is one, so that is consistent."
            ),
            Step("Next question, please.", ANSWERED),
            Step(
                "This is put call parity. Suppose I buy the call and sell the put. At expiry, if "
                "the stock is above the strike, I exercise the call and pay the strike. If it is "
                "below, the put is exercised against me and I also pay the strike. In both cases I "
                "end up with the stock and have paid the strike."
            ),
            Step(
                "That is the same as a forward contract. So the call minus the put must be worth "
                "the stock price today minus the strike discounted at the risk free rate. If not, "
                "I could buy the cheap side and sell the expensive side for a riskless profit."
            ),
            Step("I have nothing to add to this answer. Next question, please.", ANSWERED),
        ),
    ),
)
