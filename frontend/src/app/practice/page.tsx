import type { Metadata } from "next";

import { AppHeader } from "@/components/app-header";

import { PracticeBoard } from "./practice-board";

export const metadata: Metadata = { title: "Practice · Superday" };

export default function PracticePage() {
  return (
    <>
      <AppHeader signedIn />
      <main className="page">
        <h1>Practice</h1>
        <p className="lede">Pick a track, then browse the questions it covers.</p>
        <PracticeBoard />
      </main>
    </>
  );
}
