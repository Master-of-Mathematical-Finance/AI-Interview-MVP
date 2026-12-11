import type { Metadata } from "next";

import { AppHeader } from "@/components/app-header";
import { PageIntro } from "@/components/page-intro";

import { PracticeBoard } from "./practice-board";

export const metadata: Metadata = { title: "Practice · Superday" };

export default function PracticePage() {
  return (
    <>
      <AppHeader signedIn />
      <main className="page">
        <PageIntro eyebrow="Question bank" title="Practice">
          Pick a track, then browse the questions it covers.
        </PageIntro>
        <PracticeBoard />
      </main>
    </>
  );
}
