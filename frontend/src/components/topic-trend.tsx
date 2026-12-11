"use client";

import { useState } from "react";

import { type TopicTrend, formatDate, formatScore } from "@/lib/results";
import { topicStyle } from "@/lib/topics";

const WIDTH = 320;
const HEIGHT = 120;
const PAD = { top: 12, right: 40, bottom: 8, left: 24 };
const GRID = [0, 5, 10];

/**
 * One topic's score per interview over time: a single-series small multiple,
 * so topic colour carries identity but never has to tell lines apart. The
 * drawing is decorative for assistive technology; the caption and the
 * progress table carry the numbers.
 */
export function TopicTrendChart({ trend }: { trend: TopicTrend }) {
  const [active, setActive] = useState<number | null>(null);
  const { label, colorVar } = topicStyle(trend.topic);
  const { points } = trend;
  const plotW = WIDTH - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (score: number) => PAD.top + plotH - (score / 10) * plotH;
  const last = points[points.length - 1];
  const first = points[0];
  const change = points.length > 1 ? last.score - first.score : null;
  const activePoint = active === null ? null : points[active];

  return (
    <figure className="trend" style={{ "--topic": `var(${colorVar})` } as React.CSSProperties}>
      <figcaption className="trend__caption">
        <span className="trend__topic">{label}</span>
        <span className="trend__summary">
          Latest {formatScore(last.score)}
          {change !== null && ` · ${change >= 0 ? "+" : "−"}${formatScore(Math.abs(change))} since first`}
          {` · ${points.length} ${points.length === 1 ? "interview" : "interviews"}`}
        </span>
      </figcaption>
      <div className="trend__plot">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true" onMouseLeave={() => setActive(null)}>
          {GRID.map((value) => (
            <g key={value}>
              <line className="trend__grid" x1={PAD.left} x2={WIDTH - PAD.right} y1={y(value)} y2={y(value)} />
              <text className="trend__tick" x={PAD.left - 6} y={y(value)} dy="0.32em" textAnchor="end">
                {value}
              </text>
            </g>
          ))}
          {points.length > 1 && (
            <polyline
              className="trend__line"
              points={points.map((p, i) => `${x(i)},${y(p.score)}`).join(" ")}
            />
          )}
          {points.map((p, i) => (
            <circle key={p.sessionId} className="trend__dot" cx={x(i)} cy={y(p.score)} r={4} data-active={i === active} />
          ))}
          <text className="trend__end" x={x(points.length - 1) + 8} y={y(last.score)} dy="0.32em">
            {formatScore(last.score)}
          </text>
          {points.map((p, i) => (
            // Hit targets wider than the dots.
            <rect
              key={`hit-${p.sessionId}`}
              className="trend__hit"
              x={x(i) - 14}
              y={PAD.top - 8}
              width={28}
              height={plotH + 16}
              onMouseEnter={() => setActive(i)}
            />
          ))}
        </svg>
        {activePoint && (
          <div
            className="trend__tooltip"
            style={{ left: `${(x(active!) / WIDTH) * 100}%`, top: `${(y(activePoint.score) / HEIGHT) * 100}%` }}
          >
            <strong>{formatScore(activePoint.score)}</strong> · {formatDate(activePoint.date)}
          </div>
        )}
      </div>
    </figure>
  );
}
