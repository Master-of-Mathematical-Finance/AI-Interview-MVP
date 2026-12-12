import type { Metadata } from "next";

import { LegacyPage } from "@/components/legacy-page";

import { PracticeBoard } from "./practice-board";

export const metadata: Metadata = { title: "Practice · Superday" };

export default function PracticePage() {
  return (
    <LegacyPage className="page">
      <h1>Practice</h1>
      <p className="lede">Pick a track, then browse the questions it covers.</p>
      <PracticeBoard />
    </LegacyPage>
  );
}
