import type { Metadata } from "next";
import { Suspense } from "react";

import { AppHeader } from "@/components/app-header";
import { CurrentUserEmail } from "@/components/current-user-email";
import { SignOutButton } from "@/components/sign-out-button";

import { PracticeBoard } from "./practice-board";

export const metadata: Metadata = { title: "Practice · Superday" };

export default function PracticePage() {
  return (
    <>
      <AppHeader>
        <Suspense fallback={null}>
          <CurrentUserEmail />
        </Suspense>
        <SignOutButton />
      </AppHeader>
      <main className="page">
        <h1>Practice</h1>
        <p className="lede">Pick a track, then browse the questions it covers.</p>
        <PracticeBoard />
      </main>
    </>
  );
}
