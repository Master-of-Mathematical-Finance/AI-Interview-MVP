---
name: Superday
description: Quant interview practice for UofT MMF students, in the colours of a polymer banknote.
colors:
  ink: "#12343a"
  ink-raised: "#1b4750"
  ink-text: "#f2f7f6"
  ink-text-muted: "#b8cfcc"
  polymer-ground: "#eaf1f0"
  surface: "#ffffff"
  rule: "#c4d3d1"
  rule-strong: "#8fa8a5"
  text: "#13252a"
  text-muted: "#46595d"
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
  headline:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  title:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  body:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "tnum"
  label:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.5
  chip:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.5
rounded:
  small: "8px"
  card: "12px"
  pill: "999px"
spacing:
  space-1: "4px"
  space-2: "8px"
  space-3: "12px"
  space-4: "16px"
  space-5: "24px"
  space-6: "32px"
  space-7: "48px"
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

Superday is a working tool dressed in the colours of a Canadian polymer banknote. A deep intaglio-ink shell frames every screen, the ground is the cool, faintly green-grey of a clear polymer window, and working surfaces are white panels with fine engraved-style rules. The note series lends one more thing, and it is the system's signature: every topic carries one denomination colour, everywhere, so a student learns to recognise a weak topic by its colour across sign-in, the question bank, the interview and the feedback.

The world contributes type, palette, density and that one signature, nothing else. Layout, navigation and controls are the standard web ones a student already knows. It rejects the grey SaaS dashboard with one blue accent, and it never turns into a picture of money: no guilloche ornament, portraits, currency symbols or holograms.

**Key Characteristics:**
- Deep ink shell, polymer ground, white working panels.
- One fixed colour per topic, taken from the note series.
- System UI type with tabular numerals for every score and count.
- Flat: depth comes from tone and 1px rules, not shadows.

## Colors

A restrained ink-and-polymer neutral system carrying a five-colour topic series that does real work.

### Primary
- **Intaglio Ink** (#12343a): app header, headings, primary buttons. **Raised Ink** (#1b4750) is its hover.
- **Ink Text** (#f2f7f6) and **Ink Text Muted** (#b8cfcc): text on the ink shell.

### Neutral
- **Polymer Ground** (#eaf1f0): page background.
- **Surface** (#ffffff): panels, inputs.
- **Engraved Rule** (#c4d3d1) and **Strong Rule** (#8fa8a5): panel borders and input borders.
- **Text** (#13252a) and **Muted Text** (#46595d): body copy and secondary copy.
- **Focus Blue** (#1f5fa8): focus rings and links.
- **Danger** (#9e1f33) on **Danger Tint** (#fbecee): form errors.

### Topic series
- **Probability Blue** (#1f5fa8), **Stochastic Purple** (#5b3d96), **Derivatives Green** (#1d6e44), **Risk Red** (#a8243a), **Brainteaser Brown** (#74471f), with **Other Slate** (#46595d) for topics outside the series.

### Named Rules
**The One Topic, One Colour Rule.** A topic's colour never changes between screens and never means anything else; topic colours are not used for status, emphasis or decoration.

**The Tint Not Fill Rule.** Topic colours appear as text and a small solid swatch on a 9% tint of themselves, never as large solid fills behind body text.

## Typography

**UI Font:** the system UI stack (system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif). A workhorse face for a working screen; numbers are always tabular.

### Hierarchy
- **Headline** (700, 1.75rem, 1.2, -0.015em): one per screen, in Intaglio Ink.
- **Title** (650, 1.25rem, 1.2, -0.015em): section titles.
- **Body** (400, 1rem, 1.5): copy; lede paragraphs in Muted Text with a 65ch measure.
- **Label** (600, 0.9375rem): form labels.
- **Chip** (600, 0.8125rem): topic chips.

## Layout

Content sits in a centred container up to 72rem wide (30rem for single-task screens such as sign-in) with 48px top and 24px side padding, dropping to 24px and 16px below 40rem. Spacing follows a 4px-based scale (4, 8, 12, 16, 24, 32, 48px); stacks use CSS grid gaps. One task per screen, primary action last in its panel.

## Elevation & Depth

Flat. There are no shadows; hierarchy comes from the ink shell, the white-on-polymer contrast of panels, and 1px engraved rules.

**The Engraved Line Rule.** Separation is a 1px rule in Engraved Rule or Strong Rule, never a shadow.

## Shapes

Panels use gently rounded 12px corners, buttons and inputs 8px, topic chips are full pills with a 2px-radius square swatch. Borders are always 1px.

## Components

### Buttons
Solid and quiet. **Primary:** Intaglio Ink fill, Ink Text, 8px radius, 44px tall, 600 weight; hover Raised Ink; disabled at 60% opacity with a not-allowed cursor. **Quiet:** transparent with a Strong Rule border and ink text; hover a 6% ink tint. **On-ink:** transparent with a 40% Ink Text border, used in the header (Sign in, Sign out).

### Inputs
White, 1px Strong Rule border, 8px radius, 44px tall; hover border Raised Ink; invalid border Danger. Code inputs use 1.25rem type with 0.2em tracking.

### Panels
White, 1px Engraved Rule border, 12px radius, 32px padding (24px on small screens). Panels hold one task.

### Navigation
The app header is the ink shell: 56px tall, the Superday wordmark (750 weight) on the left, account actions on the right.

### Topic Chip (signature)
A pill in the topic's colour: 9% tint background, 30% tint border, topic-coloured 600-weight label and an 8px square swatch. Used for topic tags and the topic legend.

### Form errors
Danger text on Danger Tint with a 35% Danger border and 8px radius, announced with `role="alert"`; the message names the problem and the way out.

## Do's and Don'ts

### Do:
- **Do** use the topic series for topics only, with the same colour on every screen.
- **Do** use Intaglio Ink (#12343a) for the header, headings and the single primary action.
- **Do** keep panels flat with 1px rules (#c4d3d1) on the polymer ground (#eaf1f0).
- **Do** keep numbers tabular.

### Don't:
- **Don't** add shadows, gradients, glass or banknote ornament (guilloche, portraits, currency symbols).
- **Don't** use a topic colour for status, success or error states.
- **Don't** fill large areas with a topic colour; use its tint.
