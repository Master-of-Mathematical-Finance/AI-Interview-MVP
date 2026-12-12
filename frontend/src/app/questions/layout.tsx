import type { Metadata } from "next";
import { Suspense } from "react";

import { QuestionBank } from "./question-bank";

export const metadata: Metadata = { title: "Interview questions · Superday" };

/**
 * The bank lives in the layout so it stays mounted (filters, scroll and all) while
 * /questions/[id] opens and closes the question modal on top of it.
 */
export default function QuestionsLayout({ children }: LayoutProps<"/questions">) {
  return (
    <>
      <Suspense fallback={null}>
        <QuestionBank />
      </Suspense>
      {children}
    </>
  );
}
