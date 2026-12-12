import type { Metadata } from "next";
import { Suspense } from "react";

import { LegacyPage } from "@/components/legacy-page";

import { FeedbackView } from "./feedback-view";

export const metadata: Metadata = { title: "Feedback · Superday" };

async function View({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  return <FeedbackView sessionId={sessionId} />;
}

export default function FeedbackPage({ params }: PageProps<"/feedback/[sessionId]">) {
  return (
    <LegacyPage className="page page--interview">
      <h1>Interview feedback</h1>
      <Suspense fallback={<p className="status">Loading feedback…</p>}>
        <View params={params} />
      </Suspense>
    </LegacyPage>
  );
}
