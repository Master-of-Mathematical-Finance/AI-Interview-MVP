import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHead } from "@/components/ui/display-title";

import { InterviewSetup } from "./interview-setup";

export const metadata: Metadata = { title: "Mock interview · Superday" };

export default function InterviewPage() {
  return (
    <section className="view" data-view="interview">
      <div className="container">
        <PageHead title="Mock interview." lede="Answer out loud. Get scored on the key points." />
        <Suspense fallback={null}>
          <InterviewSetup />
        </Suspense>
      </div>
    </section>
  );
}
