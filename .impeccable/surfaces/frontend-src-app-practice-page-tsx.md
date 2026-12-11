---
version: 1
slug: "frontend-src-app-practice-page-tsx"
primary_target: "frontend/src/app/practice/page.tsx"
related_targets: ["frontend/src/app/practice/practice-board.tsx", "frontend/src/components/math-text.tsx"]
---

# Practice: track picker and question bank

**Scope:** `/practice`, the signed-in home. **Mode:** Operate.
**Audience and job:** an MMF student choosing what to rehearse: pick a role track, scan its questions by topic and difficulty, then (next issue) start an interview on it.
**Proof:** real tracks and questions from the API; seed questions are placeholders and say nothing about firms.
**Constraints:** inherits the banknote world in DESIGN.md (no new roll); native radio and select controls; maths via KaTeX with MathML for screen readers; loading, empty and error states for both lists.

## Layout
Two columns on wide screens: track list (native radio group in bordered cards, selected card in ink) on the left, question bank on the right. One column below 52rem. Each question shows its topic chip in the topic's fixed colour, its level as text ("Level 2 of 5" to screen readers) with five ink pips, and the prompt. The filter count is a polite live region.

## States
- Loading: "Loading tracks…" / "Loading questions…" as status text.
- Empty: no tracks; track with no questions; filters matching nothing (with Clear filters).
- Error: names the failure and offers Try again; a 401 tells the student to sign in again.

Shaped inline: the impeccable shape and finish passes ran degraded (no network to impeccable.style), so this brief and the finish check were done by hand against DESIGN.md.
