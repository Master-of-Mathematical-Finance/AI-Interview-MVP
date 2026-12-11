---
name: Superday
description: Quant interview practice for UofT MMF students, in the colours of a polymer banknote, with a serif display voice.
colors:
  ink: "#0f2c31"
  ink-raised: "#1a434b"
  ink-deep: "#0a2023"
  ink-text: "#f3f8f7"
  ink-text-muted: "#b5cdca"
  polymer-ground: "#edf2f0"
  polymer-ground-deep: "#e1eae8"
  surface: "#ffffff"
  surface-sunken: "#f5f8f7"
  rule: "#d3dedc"
  rule-strong: "#92aaa6"
  text: "#102328"
  text-muted: "#4a5d61"
  focus-blue: "#1f5fa8"
  danger: "#9e1f33"
  danger-tint: "#fbecee"
  topic-probability-blue: "#1f5fa8"
  topic-stochastic-purple: "#5b3d96"
  topic-derivatives-green: "#1d6e44"
  topic-risk-red: "#a8243a"
  topic-brainteaser-brown: "#74471f"
  topic-other-slate: "#46595d"
typography:
  display:
    fontFamily: "Fraunces (next/font), Georgia, serif"
    fontSize: "clamp(3.75rem, 2rem + 8vw, 8rem)"
    fontWeight: 500
    lineHeight: 0.95
    letterSpacing: "-0.045em"
  headline:
    fontFamily: "Fraunces (next/font), Georgia, serif"
    fontSize: "clamp(2.125rem, 1.6rem + 2vw, 3rem)"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Fraunces (next/font), Georgia, serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Geist (next/font), system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.6
    fontFeature: "tnum"
  eyebrow:
    fontFamily: "Geist (next/font), system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    letterSpacing: "0.12em"
    textTransform: "uppercase"
  label:
    fontFamily: "Geist (next/font), system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.5
  numeric:
    fontFamily: "Geist Mono (next/font), ui-monospace, monospace"
    fontFeature: "tnum"
  chip:
    fontFamily: "Geist (next/font), system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.5
rounded:
  small: "10px"
  card: "16px"
  pill: "999px"
spacing:
  space-1: "4px"
  space-2: "8px"
  space-3: "12px"
  space-4: "16px"
  space-5: "24px"
  space-6: "32px"
  space-7: "48px"
  space-8: "80px"
elevation:
  shadow-1: "0 1px 2px rgb(15 44 49 / 0.06), 0 1px 1px rgb(15 44 49 / 0.04)"
  shadow-2: "0 1px 2px rgb(15 44 49 / 0.06), 0 10px 30px -12px rgb(15 44 49 / 0.22)"
  shadow-3: "0 2px 4px rgb(15 44 49 / 0.06), 0 24px 60px -20px rgb(15 44 49 / 0.35)"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-text}"
    rounded: "{rounded.small}"
    padding: "10px 16px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.ink-raised}"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.small}"
    padding: "10px 16px"
    height: "44px"
  button-on-ink:
    backgroundColor: "transparent"
    textColor: "{colors.ink-text}"
    rounded: "{rounded.small}"
    padding: "6px 14px"
    height: "36px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.small}"
    padding: "10px 12px"
    height: "44px"
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "32px"
  app-header:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-text}"
    height: "56px"
  topic-chip:
    typography: "{typography.chip}"
    rounded: "{rounded.pill}"
    padding: "4px 10px 4px 8px"
---

# Design System: Superday

## Overview

**Creative North Star: "The Polymer Note"**

Superday is a working tool dressed in the colours of a Canadian polymer banknote, set with an editorial voice. A deep intaglio-ink shell frames every screen, the ground is the cool green-grey of a clear polymer window with a faint engraved grid that fades down the page, and working surfaces are white cards with soft, low elevation. Headlines and hero scores are set in a serif display face; the interface runs on a clean sans; numbers sit in a mono face so scores line up.

The note series lends the system's signature: every topic carries one denomination colour, everywhere. The header carries a thin strip of the whole series, and a student learns to recognise a weak topic by its colour across sign-in, the question bank, the interview and the feedback.

The world contributes type, palette and that one signature, nothing else. Layout, navigation and controls are the standard web ones a student already knows. It rejects the grey SaaS dashboard with one blue accent, and it never turns into a picture of money: no guilloche ornament, portraits, currency symbols or holograms.

**Key Characteristics:**
- Deep ink shell (sticky) with a topic-series strip; polymer ground with a fading engraved grid.
- Serif display (Fraunces) for headlines, the hero wordmark and the overall score; Geist for UI; Geist Mono for numbers.
- White cards with soft layered shadows; the sign-in card is raised higher than working panels.
- One fixed colour per topic, taken from the note series.

## Colors

### Primary
- **Intaglio Ink** (#0f2c31): header, headings, primary buttons, candidate transcript bubbles. **Raised Ink** (#1a434b) and **Deep Ink** (#0a2023) shape the primary button's top-lit fill and border.
- **Ink Text** (#f3f8f7) and **Ink Text Muted** (#b5cdca): text on ink.

### Neutral
- **Polymer Ground** (#edf2f0) fading to **Polymer Ground Deep** (#e1eae8): page background.
- **Surface** (#ffffff) and **Surface Sunken** (#f5f8f7): cards, inputs, row hovers, table headers.
- **Engraved Rule** (#d3dedc) and **Strong Rule** (#92aaa6): card and input borders.
- **Text** (#102328) and **Muted Text** (#4a5d61, 6.5:1 on white): body copy and secondary copy.
- **Focus Blue** (#1f5fa8): focus rings and links. **Danger** (#9e1f33) on **Danger Tint** (#fbecee): errors.

### Topic series
- **Probability Blue** (#1f5fa8), **Stochastic Purple** (#5b3d96), **Derivatives Green** (#1d6e44), **Risk Red** (#a8243a), **Brainteaser Brown** (#74471f), with **Other Slate** (#46595d) for topics outside the series.

### Named Rules
**The One Topic, One Colour Rule.** A topic's colour never changes between screens and never means anything else; topic colours are not used for status, emphasis or decoration. The header strip is the one place the whole series appears together, as the series itself.

**The Tint Not Fill Rule.** Topic colours appear as text, a small swatch, a 3px card top rule or a chart line, on a 9% tint of themselves; never as large solid fills behind body text.

## Typography

- **Display** (Fraunces 500, fluid 3.75–8rem, -0.045em): the landing wordmark only.
- **Headline** (Fraunces 600, fluid 2.125–3rem): one per screen, under an eyebrow.
- **Title** (Fraunces 600, 1.5rem): section and card titles.
- **Eyebrow** (Geist 600, 0.8125rem, uppercase, 0.12em tracking, Muted Text): sits above headlines and labels sections such as "Transcript" and "Overall score".
- **Body** (Geist 400, 1.0625rem, 1.6): copy; ledes at 1.125rem in Muted Text with a ~62ch measure. Drops to 1rem below 40rem.
- **Numeric** (Geist Mono, tabular): per-topic scores, table numbers, step indices, sign-in codes. The overall score uses the display serif.

Fonts load through `next/font` in `src/app/fonts.ts` and are exposed as `--font-display`, `--font-ui` and `--font-mono` on `<html>`.

## Layout

Content sits in a centred container up to 76rem wide (54rem for interview and feedback, 32rem for sign-in) with 48px top and 24px side padding, dropping to 24px and 16px below 40rem. Spacing follows a 4px-based scale (4, 8, 12, 16, 24, 32, 48, 80px); stacks use CSS grid gaps. App screens open with a page intro: eyebrow, headline, lede.

## Elevation & Depth

Soft and low. Cards use **shadow-1** at rest and **shadow-2** on hover or for the most important card on a screen (overall score, interview bar); the sign-in card uses **shadow-3**. Shadows are always ink-tinted, never grey or black, and rows inside a card are still separated by 1px rules.

## Shapes

Cards 16px, buttons and inputs 10px (large buttons 12px), topic chips, nav links, the interview bar and on-ink buttons are full pills. Borders are 1px.

## Components

### Buttons
**Primary:** a top-lit ink fill (Raised Ink to Ink), Deep Ink border, a 1px inner highlight and a soft ink shadow; 48px tall (56px for `button--large`). **Quiet:** white with a Strong Rule border and shadow-1; hover Surface Sunken. **On-ink:** a pill with a 35% Ink Text border in the header; hover inverts to Ink Text fill. Buttons press down 1px when active.

### Inputs
White, 1px Strong Rule border, 10px radius, 48px tall, a faint inner shadow; focus shows an ink border and a 4px Focus Blue halo. Code inputs are centred Geist Mono at 1.5rem with wide tracking.

### Navigation
The sticky ink header: an "S" mark plus the serif wordmark on the left, pill navigation in a translucent track (current page filled with Ink Text), account actions on the right, and the topic-series strip along its bottom edge.

### Practice
Track options are cards; the selected one gains an ink left rule and shadow-2. The side column is sticky on wide screens. Difficulty shows as five short pill bars.

### Interview
The status bar is a floating pill; the live status dot pulses. Interviewer turns are white bubbles, candidate turns are ink bubbles.

### Feedback and progress
The overall score is a large serif figure on a raised card. Per-topic scores are mono. Next steps are numbered cards. Trend cards carry a 3px top rule in the topic colour; the history table has a sunken uppercase header and mono numbers.

### Topic Chip (signature)
A pill in the topic's colour: 9% tint background, 28% tint border, topic-coloured 600-weight label and an 8px square swatch.

### Form errors
Danger text on Danger Tint with a 35% Danger border, announced with `role="alert"`; the message names the problem and the way out.

## Do's and Don'ts

### Do:
- **Do** use the topic series for topics only, with the same colour on every screen.
- **Do** put one serif headline per screen, under an eyebrow.
- **Do** keep numbers tabular, and mono where they are compared.
- **Do** keep motion short (160–220ms, ease-out) and off under `prefers-reduced-motion`.

### Don't:
- **Don't** use grey or black shadows, glass panels, or banknote ornament (guilloche, portraits, currency symbols).
- **Don't** use a topic colour for status, success or error states.
- **Don't** fill large areas with a topic colour; use its tint.
- **Don't** set body copy in the serif.
