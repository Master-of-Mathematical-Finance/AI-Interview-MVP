import type { Metadata } from "next";

import { LegacyPage } from "@/components/legacy-page";

import { ProgressView } from "./progress-view";

export const metadata: Metadata = { title: "Progress · Superday" };

export default function ProgressPage() {
  return (
    <LegacyPage className="page">
      <h1>Progress</h1>
      <p className="lede">How your interview scores move, topic by topic.</p>
      <ProgressView />
    </LegacyPage>
  );
}
