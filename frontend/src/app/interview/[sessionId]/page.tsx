import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHead } from "@/components/ui/display-title";
import { VOICES, type Voice } from "@/lib/interview/api";

import { InterviewCall } from "./interview-call";

export const metadata: Metadata = { title: "Mock interview · Superday" };

const isVoice = (v: unknown): v is Voice => VOICES.includes(v as Voice);

async function Call({
  params,
  searchParams,
}: {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ sessionId }, query] = await Promise.all([params, searchParams]);
  const voice = isVoice(query.voice) ? query.voice : "alloy";
  return <InterviewCall key={sessionId} sessionId={sessionId} voice={voice} />;
}

export default function InterviewSessionPage({ params, searchParams }: PageProps<"/interview/[sessionId]">) {
  return (
    <section className="view" data-view="interview">
      <div className="container">
        <PageHead title="Mock interview." lede="Answer out loud. Get scored on the key points." />
        <Suspense fallback={null}>
          <Call params={params} searchParams={searchParams} />
        </Suspense>
      </div>
    </section>
  );
}
