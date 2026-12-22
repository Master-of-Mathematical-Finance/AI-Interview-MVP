"use client";

import { Ring } from "@/components/bank-ui";
import { PointsList } from "@/components/interview/points-list";
import { RichText } from "@/components/rich-text";
import { Icon } from "@/components/ui/icons";
import type { BankQuestion } from "@/lib/bank";
import type { Feedback, QuestionScore, SubScores } from "@/lib/interview/api";
import { STAR_PARTS, formatClock, plainText, scoreClass, verdict } from "@/lib/interview/call";
import type { BoardPoint } from "@/lib/interview/voice-agent";

const SUB_SCORES: [keyof SubScores, string][] = [
  ["content", "Content"],
  ["structure", "Structure"],
  ["delivery", "Delivery"],
  ["concision", "Concision"],
];

/** Feedback text arrives as a paragraph or a few lines; show each line as a point. */
const points = (text: string) =>
  text
    .split(/\n+/)
    .map((line) => line.replace(/^\s*[-•*]\s*/, "").trim())
    .filter(Boolean);

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

function average(scores: QuestionScore[], key: keyof SubScores): string {
  const values = scores.flatMap((s) => (s.scores ? [s.scores[key]] : []));
  if (!values.length) return "—";
  return (values.reduce((a, v) => a + v, 0) / values.length).toFixed(1);
}

/** What the row says under the question: how it went, and whether the interviewer explained it. */
function rowNote(score?: QuestionScore): string {
  if (!score) return "Skipped";
  const note =
    score.answered === false ? "Not answered" : (points(score.improvements)[0] ?? points(score.strengths)[0] ?? "");
  return [score.help_given ? "The interviewer explained the answer" : "", note].filter(Boolean).join(" · ");
}

const modelAnswer = (question: BankQuestion, score: QuestionScore) => question.solution ?? score.model_answer ?? "";

function ModelAnswer({ html }: { html: string }) {
  return (
    <div>
      <div className="fb__label">
        <span>Model answer</span>
      </div>
      <RichText className="model-answer" html={html} />
    </div>
  );
}

function AnswerFeedback({ question, score, answer }: { question: BankQuestion; score: QuestionScore; answer: string }) {
  const model = modelAnswer(question, score);
  const strengths = points(score.strengths);
  const improvements = points(score.improvements);
  return (
    <div className="fb__body">
      <p className="muted small">{wordCount(answer)} words · graded by OpenAI</p>
      <div className="sum-q__answer">
        <div className="fb__label">
          <span>Your answer</span>
        </div>
        <p>{answer || "No answer recorded."}</p>
      </div>
      {score.scores ? (
        <div className="rubric">
          {SUB_SCORES.map(([key, label]) => {
            const value = score.scores![key];
            return (
              <div className="rubric__row" key={key}>
                <span>{label}</span>
                <b>{value.toFixed(1)}</b>
                <div className="rubric__bar">
                  <span style={{ width: `${value * 10}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      {score.star ? (
        <div>
          <div className="fb__label">
            <span>STAR breakdown</span>
          </div>
          <ul className="star-fb">
            {STAR_PARTS.map((part) => (
              <li key={part.key}>
                <b className="star-fb__l">{part.letter}</b>
                <div>
                  <span>{part.name}</span>
                  <p>{score.star![part.key]}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {strengths.length ? (
        <div>
          <div className="fb__label">
            <span>What went well</span>
          </div>
          <ul className="fb-notes fb-notes--good">
            {strengths.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {improvements.length ? (
        <div>
          <div className="fb__label">
            <span>To improve</span>
          </div>
          <ul className="fb-notes fb-notes--imp">
            {improvements.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {model ? <ModelAnswer html={model} /> : null}
    </div>
  );
}

/** The end-of-interview report: overall score, AI summary and feedback on each answer. */
export function InterviewSummary({
  feedback,
  questions,
  answers,
  label,
  seconds,
  onRetry,
  onNew,
  boards = {},
  onLoadBoards,
  onPractise,
  busy = false,
}: {
  feedback: Feedback;
  questions: BankQuestion[];
  /** The candidate's answer to each question, by question id. */
  answers: Record<string, string>;
  label: string;
  /** How long the interview took, when known. */
  seconds: number | null;
  onRetry: () => void;
  onNew: () => void;
  /** The hints and key points the interviewer put up, by question id. */
  boards?: Record<string, BoardPoint[]>;
  /** Loads them again, when they couldn't be. */
  onLoadBoards?: () => void;
  /** Starts a new interview on one question, with its points there to open. */
  onPractise?: (questionId: string) => void;
  busy?: boolean;
}) {
  const byQuestion = new Map(
    feedback.question_scores.flatMap((s) => (s.question_id ? [[s.question_id, s] as const] : [])),
  );
  const isAnswered = (score?: QuestionScore) => score !== undefined && score.answered !== false;
  const scored = questions.flatMap((q) => byQuestion.get(q.id) ?? []).filter(isAnswered);
  const answered = questions.filter((q) => {
    const score = byQuestion.get(q.id);
    return score ? isAnswered(score) : answers[q.id];
  }).length;
  const nothingAnswered = !scored.length && feedback.question_scores.some((s) => s.answered === false);
  const overall = feedback.overall_score;
  const firstAnswered = questions.findIndex((q) => isAnswered(byQuestion.get(q.id)));

  return (
    <div className="card">
      <div className="sum-head">
        {nothingAnswered ? null : <Ring pct={overall * 10}>{overall.toFixed(1)}</Ring>}
        <div>
          <p className="eyebrow" style={{ marginBottom: 6 }}>
            Interview complete · {label}
          </p>
          <h2>{nothingAnswered ? "No questions answered" : verdict(overall)}</h2>
          <p>
            {answered} answered of {questions.length}
            {seconds != null ? ` · ${formatClock(seconds)} total` : ""}
          </p>
        </div>
        <div className="btns">
          <button type="button" className="btn btn--ghost" onClick={onRetry} disabled={busy}>
            <Icon name="repeat" /> Same questions
          </button>
          <button type="button" className="btn btn--primary" onClick={onNew}>
            <Icon name="mic" /> New interview
          </button>
        </div>
      </div>
      <section className="ai-sum" aria-labelledby="sum-ai-title">
        <h3 id="sum-ai-title">
          <Icon name="sparkles" /> AI summary of your interview
        </h3>
        <p className="ai-sum__text">
          <span className="sweep">{feedback.summary}</span>
        </p>
        {feedback.next_steps.length ? (
          <ul className="fb-notes fb-notes--imp">
            {feedback.next_steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ul>
        ) : null}
      </section>
      {nothingAnswered ? null : (
        <div className="sum-rubric">
          {SUB_SCORES.map(([key, name]) => (
            <div className="metric" key={key}>
              <b>{average(scored, key)}</b>
              <span>{name}</span>
            </div>
          ))}
        </div>
      )}
      <h3 className="sum-sub">Feedback on each answer</h3>
      {onLoadBoards ? (
        <div className="call__unsaved" role="alert">
          <span>The hints and key points from the board couldn&apos;t be loaded.</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onLoadBoards}>
            Try again
          </button>
        </div>
      ) : null}
      <div className="sum-qs">
        {questions.map((q, i) => {
          const score = byQuestion.get(q.id);
          const model = score && modelAnswer(q, score);
          const board = boards[q.id] ?? [];
          return (
            <details
              key={q.id}
              className="sum-q"
              open={i === firstAnswered}
              data-skipped={isAnswered(score) || model || board.length ? undefined : ""}
            >
              <summary>
                <span className="n">{String(i + 1).padStart(2, "0")}</span>
                <span className="t">
                  {plainText(q.title ?? q.prompt)}
                  <small>{rowNote(score)}</small>
                </span>
                {score && isAnswered(score) ? (
                  <span className={`score-badge ${scoreClass(score.score)}`}>{score.score.toFixed(1)}</span>
                ) : (
                  <span className="score-badge">—</span>
                )}
              </summary>
              {score && isAnswered(score) ? (
                <AnswerFeedback question={q} score={score} answer={answers[q.id] ?? ""} />
              ) : model ? (
                <div className="fb__body">
                  <ModelAnswer html={model} />
                </div>
              ) : null}
              {board.length ? (
                <div className="fb__body">
                  <div className="fb__label">
                    <span>From the board</span>
                  </div>
                  <PointsList points={board} />
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busy}
                    onClick={() => onPractise?.(q.id)}
                  >
                    <Icon name="repeat" /> Practise again
                  </button>
                </div>
              ) : null}
            </details>
          );
        })}
      </div>
    </div>
  );
}
