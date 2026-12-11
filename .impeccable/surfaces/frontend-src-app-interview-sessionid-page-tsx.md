---
version: 1
slug: "frontend-src-app-interview-sessionid-page-tsx"
primary_target: "frontend/src/app/interview/[sessionId]/page.tsx"
related_targets: ["frontend/src/app/interview/[sessionId]/interview-room.tsx", "frontend/src/lib/interview/voice.ts"]
---

# Voice interview

**Scope:** `/interview/[sessionId]`, reached from "Start <track> interview" on Practice. **Mode:** Operate.
**Audience and job:** a student mid-rehearsal, talking, often not looking at the screen. They need to know at a glance whether they're connected and who is talking, read back what was said, mute, and end.
**Constraints:** inherits DESIGN.md; status is ink, never a topic colour; explicit Start button (microphone and audio playback need a user gesture); no audio is stored.

## Layout
A narrow column (52rem). A status bar at the top shows the connection state as text plus an ink dot (hollow while connecting, solid when live), with Mute (aria-pressed) and End interview at the right. Below it is the intro panel before starting, or the transcript once live: interviewer turns on white at the left, the student's on a light ink tint at the right, and new turns announced politely.

## States
Ready → connecting → live → saving and scoring → feedback page. Failures name the cause and the way out: microphone blocked, missing or busy; connection failed (Try again); voice not configured (503); interview already ended (409); nothing to score (422, back to Practice); last answers not saved (Try again). Mid-call errors show a notice without ending the call.

Shaped inline: the impeccable service is unreachable here, so this brief and the finish check were done by hand against DESIGN.md.
