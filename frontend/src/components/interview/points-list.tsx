import type { Ref } from "react";

import { MathText } from "@/components/math-text";
import { Icon } from "@/components/ui/icons";
import { languageName, splitCode } from "@/lib/interview/board-code";
import type { BoardPoint } from "@/lib/interview/voice-agent";

/** "Hint 2", "Key point 1": what a point is called, with its number among its kind. */
export const pointLabel = (kind: BoardPoint["kind"], number: number) =>
  `${kind === "point" ? "Key point" : "Hint"} ${number}`;

/** Numbers each point among its kind. */
export function numbered(points: BoardPoint[]): { point: BoardPoint; number: number }[] {
  const counts = { hint: 0, point: 0 };
  return points.map((point) => ({ point, number: ++counts[point.kind] }));
}

/** One hint or key point, as it looks on the interviewer's board. */
export function PointItem({
  kind,
  number,
  text,
  className = "",
  ref,
}: {
  kind: BoardPoint["kind"];
  number: number;
  text: string;
  className?: string;
  ref?: Ref<HTMLLIElement>;
}) {
  const { text: bullet, code } = splitCode(text);
  return (
    <li ref={ref} className={`board__item board__item--${kind} ${className}`}>
      <span className="board__mark" aria-hidden="true">
        {kind === "point" ? number : <Icon name="bulb" />}
      </span>
      <div className="board__text">
        <p>
          <span className="board__label">{pointLabel(kind, number)}: </span>
          <MathText text={bullet} />
        </p>
        {code ? (
          <figure className="board__code">
            <figcaption>{languageName(code.language)}</figcaption>
            {/* Focusable: a line too long for it scrolls, by keyboard too. */}
            <pre tabIndex={0} role="group" aria-label={`Code for ${pointLabel(kind, number).toLowerCase()}`}>
              <code>{code.source}</code>
            </pre>
          </figure>
        ) : null}
      </div>
    </li>
  );
}

/** What was on the board for a question, to read again. */
export function PointsList({ points }: { points: BoardPoint[] }) {
  return (
    <ul className="board__list points">
      {numbered(points).map(({ point, number }) => (
        <PointItem key={point.key} kind={point.kind} number={number} text={point.text} />
      ))}
    </ul>
  );
}

/** The points of an interview couldn't be read back. */
export function PointsUnloaded({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="call__unsaved" role="alert">
      <span>The hints and key points from the board couldn&apos;t be loaded.</span>
      <button type="button" className="btn btn--ghost btn--sm" onClick={onRetry}>
        Reload board points
      </button>
    </div>
  );
}
