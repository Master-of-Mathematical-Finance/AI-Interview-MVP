import { PointsList, PointsUnloaded } from "@/components/interview/points-list";
import { MathText } from "@/components/math-text";
import type { BankQuestion } from "@/lib/bank";
import { plainText } from "@/lib/interview/call";
import type { BoardPoint } from "@/lib/interview/voice-agent";

/** An interview's questions before its report is there: each opens to the answer and the points from the board. */
export function SavedAnswers({
  questions,
  answers,
  boards,
  onLoadBoards,
}: {
  questions: BankQuestion[];
  /** The candidate's saved answers, by question id. */
  answers: Record<string, string>;
  /** The hints and key points the interviewer put up, by question id. */
  boards: Record<string, BoardPoint[]>;
  /** Loads them again, when they couldn't be. */
  onLoadBoards?: () => void;
}) {
  const first = Math.max(
    0,
    questions.findIndex((q) => answers[q.id]),
  );
  return (
    <>
      {onLoadBoards ? <PointsUnloaded onRetry={onLoadBoards} /> : null}
      <div className="sum-qs">
        {questions.map((q, i) => (
          <details key={q.id} className="sum-q" open={i === first}>
            <summary>
              <span className="n">{String(i + 1).padStart(2, "0")}</span>
              <span className="t">{plainText(q.title ?? q.prompt)}</span>
            </summary>
            <div className="fb__body sum-q__answer">
              {q.title ? (
                <div className="sum-q__prompt">
                  <MathText text={q.prompt} />
                </div>
              ) : null}
              <p>{answers[q.id] || "No answer recorded."}</p>
              {boards[q.id]?.length ? (
                <>
                  <div className="fb__label">
                    <span>From the board</span>
                  </div>
                  <PointsList points={boards[q.id]} />
                </>
              ) : null}
            </div>
          </details>
        ))}
      </div>
    </>
  );
}
