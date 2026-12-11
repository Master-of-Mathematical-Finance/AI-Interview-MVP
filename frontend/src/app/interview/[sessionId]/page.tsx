import type { Metadata } from "next";
import { Suspense } from "react";

import { AppHeader } from "@/components/app-header";
import { CurrentUserEmail } from "@/components/current-user-email";
import { SignOutButton } from "@/components/sign-out-button";

import { InterviewRoom } from "./interview-room";

export const metadata: Metadata = { title: "Interview · Superday" };

async function Room({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  return <InterviewRoom sessionId={sessionId} />;
}

export default function InterviewPage({ params }: PageProps<"/interview/[sessionId]">) {
  return (
    <>
      <AppHeader>
        <Suspense fallback={null}>
          <CurrentUserEmail />
        </Suspense>
        <SignOutButton />
      </AppHeader>
      <main className="page page--interview">
        <h1>Mock interview</h1>
        <Suspense fallback={<p className="status">Loading interview…</p>}>
          <Room params={params} />
        </Suspense>
      </main>
    </>
  );
}
