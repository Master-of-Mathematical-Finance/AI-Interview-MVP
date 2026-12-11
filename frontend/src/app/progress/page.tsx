import type { Metadata } from "next";

import { AppHeader } from "@/components/app-header";
import { PageIntro } from "@/components/page-intro";

import { ProgressView } from "./progress-view";

export const metadata: Metadata = { title: "Progress · Superday" };

export default function ProgressPage() {
  return (
    <>
      <AppHeader signedIn />
      <main className="page">
        <PageIntro eyebrow="Your record" title="Progress">
          How your interview scores move, topic by topic.
        </PageIntro>
        <ProgressView />
      </main>
    </>
  );
}
