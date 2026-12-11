import type { Metadata } from "next";
import { Suspense } from "react";

import { AppHeader } from "@/components/app-header";
import { PageIntro } from "@/components/page-intro";

import { InterviewRoom } from "./interview-room";

export const metadata: Metadata = { title: "Interview · Superday" };

async function Room({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  return <InterviewRoom sessionId={sessionId} />;
}

export default function InterviewPage({ params }: PageProps<"/interview/[sessionId]">) {
  return (
    <>
      <AppHeader signedIn />
      <main className="page page--interview">
        <PageIntro eyebrow="Live session" title="Mock interview" />
        <Suspense fallback={<p className="status">Loading interview…</p>}>
          <Room params={params} />
        </Suspense>
      </main>
    </>
  );
}
