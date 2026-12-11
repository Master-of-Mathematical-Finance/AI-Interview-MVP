---
version: 1
slug: "frontend-src-app-layout-tsx"
primary_target: "frontend/src/app/layout.tsx"
related_targets: ["frontend/src/app/sign-in/page.tsx"]
---

# Superday app shell

**Scope:** every signed-in app screen (sign-in, practice/track picker, question bank, voice interview, feedback, progress). **Mode:** Operate.
**Audience and job:** UofT MMF students rehearsing quant interviews, alone, often at night before recruiting deadlines; they pick a track, practise out loud, then read what to fix.
**Proof:** real practice and feedback flow; no invented firm claims, outcomes or testimonials (PRODUCT.md).
**Constraints:** Next.js App Router, standard web controls, WCAG 2.2 AA, maths readable by screen readers.
**Open decisions:** final question content; Supabase email template wording.

## Direction contract

**THESIS:** Superday reads like a crisp Canadian polymer banknote put to work: one deep ink shell and a fixed denomination colour per topic. It refuses the grey SaaS dashboard with a single blue accent.

**OWN-WORLD:** Deep intaglio teal-ink shell (top bar and headings) on a cool, very light polymer ground; white working surfaces with fine 1px engraved-style rules; topic colours taken from the note series: probability blue ($5), stochastic calculus purple ($10), derivatives green ($20), risk red ($50), brainteasers brown ($100). System UI type, tabular numerals for every score and serial.

**STORY:** The student signs in with a UofT email, picks a track, sees questions tagged by topic colour, runs a spoken interview, then sees per-topic scores in the same colours, so a weak topic is recognised by colour across every screen.

**FIRST VIEWPORT:** Ink top bar with the Superday wordmark and account action; the working area holds the screen's one task (sign-in card, track list, interview panel) with its primary button in ink.

**FORM:** Position 7 of the grounded list (engraved securities and polymer banknotes); seed:8db3e233839fb9ca (degraded roll, no challengers).

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
