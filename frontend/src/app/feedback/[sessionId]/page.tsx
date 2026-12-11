import type { Metadata } from "next";
import { Suspense } from "react";

import { AppHeader } from "@/components/app-header";
import { PageIntro } from "@/components/page-intro";

import { FeedbackView } from "./feedback-view";

export const metadata: Metadata = { title: "Feedback · Superday" };

async function View({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  return <FeedbackView sessionId={sessionId} />;
}

export default function FeedbackPage({ params }: PageProps<"/feedback/[sessionId]">) {
  return (
    <>
      <AppHeader signedIn />
      <main className="page page--interview">
        <PageIntro eyebrow="Debrief" title="Interview feedback" />
        <Suspense fallback={<p className="status">Loading feedback…</p>}>
          <View params={params} />
        </Suspense>
      </main>
    </>
  );
}
