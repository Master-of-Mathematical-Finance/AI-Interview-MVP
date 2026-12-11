# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

FastAPI (Python) backend; Next.js frontend. Confirmed by the user.

## Users

Students in the University of Toronto Master of Mathematical Finance (MMF) program preparing for quantitative finance interviews: technical screens through to the final-round "superday". They use Superday to rehearse under realistic conditions and find out where their answers fall short before a real interviewer does.

## Product Purpose

Superday is an interview-prep site for UofT MMF students. It gives them realistic, domain-specific practice for quant finance interviews and clear feedback on how they performed. Success means students walk into real interviews having already faced the kinds of questions, follow-ups and pressure they will meet there, and knowing which areas they still need to work on.

## Positioning

Domain-specific: built for mathematical finance and quant roles rather than generic behavioural interviews, and made for (and endorsed by) the UofT MMF program. A general-purpose AI mock-interview tool cannot honestly claim either focus.

## Operating Context

Students practise on their own, typically during recruiting season and ahead of specific interviews. A session is either a full mock interview or a focused drill on one topic or question set.

## Capabilities and Constraints

MVP scope (confirmed):
- **AI mock interview**: an AI interviewer asks questions, follows up, and responds to the student's answers.
- **Question bank**: practice questions across quant interview topics.
- **Feedback and scoring**: rubric-based feedback and scores on answers and sessions, with progress tracked over time.
- **Firm and role tracks**: practice tailored to roles (e.g. trading, quant research, risk, structuring) and/or specific firms.

Open decisions (not yet decided):
- Which LLM provider and model powers the interviewer and the feedback.
- Whether interviews are text, voice, or both.
- Authentication and how access is limited to MMF students.
- The exact topic taxonomy, the list of firms and roles, and the scoring rubric.
- Where question content comes from and who maintains it.

## Brand Commitments

- Product name: **Superday**.
- The user describes the product as officially endorsed by the UofT MMF program, so UofT/MMF branding may be used. Follow the university's brand and logo-usage rules; no official assets are in the repository yet.

## Evidence on Hand

None in the repository yet: no question content, student testimonials, outcome statistics, firm partnerships or screenshots. Do not invent any of these. Placement rates, firm names presented as partners, and student quotes all need real sources before they appear on the site.

## Product Principles

1. **Realism over volume.** Practice should feel like the real interview, follow-ups and pressure included, not like a flashcard quiz.
2. **Domain depth.** Questions, follow-ups and feedback should be credible to quant practitioners and MMF faculty.
3. **Actionable feedback.** Every session ends with specific next steps, not just a score.
4. **Built for MMF students.** Topics, tracks and examples come from the program's actual recruiting landscape.

## Accessibility & Inclusion

As a university-endorsed site, target WCAG 2.2 AA. Mathematical notation must stay readable and accessible to assistive technology.
