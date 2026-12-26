import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHead } from "@/components/ui/display-title";
import { namedInterviewer } from "@/lib/interview/interviewers";
import { DEFAULT_VOICE, VOICES, type Voice } from "@/lib/interview/voices";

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
  const voice = isVoice(query.voice) ? query.voice : DEFAULT_VOICE;
  const pointsFrom = typeof query.points === "string" ? query.points : undefined;
  return (
    <InterviewCall
      key={sessionId}
      sessionId={sessionId}
      voice={voice}
      interviewer={namedInterviewer(query.interviewer)}
      pointsFrom={pointsFrom}
    />
  );
}

export default function InterviewSessionPage({ params, searchParams }: PageProps<"/interview/[sessionId]">) {
  return (
    <section className="view" data-view="interview">
      <div className="container">
        <PageHead
          title="Mock interview."
          lede="Talk it through with a live AI interviewer. Get scored on the key points."
        />
        <Suspense fallback={null}>
          <Call params={params} searchParams={searchParams} />
        </Suspense>
      </div>
    </section>
  );
}
