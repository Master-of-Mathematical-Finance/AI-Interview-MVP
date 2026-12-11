---
version: 1
slug: "frontend-src-app-progress-page-tsx"
primary_target: "frontend/src/app/progress/page.tsx"
related_targets: ["frontend/src/app/feedback/[sessionId]/page.tsx", "frontend/src/components/topic-trend.tsx", "frontend/src/components/app-nav.tsx"]
---

# Feedback and progress

**Scope:** `/feedback/[sessionId]` (one interview's result) and `/progress` (all scored interviews), plus the Practice/Progress navigation in the ink header. **Mode:** Operate (feedback leans Read).
**Audience and job:** after an interview, a student wants the verdict, what to fix and what to practise next; over weeks, which topics are improving.
**Constraints:** inherits DESIGN.md. Topic colours keep their meaning, but they fail the categorical chart checks (brown below the chroma floor; red and green ΔE 3.3 under deuteranopia; blue and purple ΔE 10.6 for normal vision), so charts never need them to tell series apart.

## Feedback
A hero overall score (x.x / 10, tabular) with the summary. Then question-by-question cards: topic chip, score, Strengths / To improve. Then numbered next steps, and the transcript collapsed in a `<details>`. Ends with Practise again (primary) and See your progress.
States: loading; scoring in progress (polls, then offers retry); scoring failed or stalled (Retry scoring); not configured (503); interview not ended (link back); missing interview; network error.

## Progress
Small multiples: one single-series panel per topic on a shared 0–10 scale. Each panel is named by its caption (topic swatch and name) and has a text summary ("Latest 8.0 · +3.0 since first · 3 interviews"), a 2px line, 8px dots with a surface ring, the end value labelled, hairline grid, and a hover tooltip on wide hit targets. The SVG is aria-hidden: the caption and the interview-history table (date links to feedback, overall, one column per topic, "–" for not covered) carry the data. Empty state links to Practice.

Shaped inline: the impeccable service is unreachable here, so this brief and the finish check were done by hand against DESIGN.md and the dataviz checks.
