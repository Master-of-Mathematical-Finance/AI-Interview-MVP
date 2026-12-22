"use client";

import { useEffect, useRef, useState } from "react";

import { SavedAnswers } from "@/components/interview/saved-answers";
import { Icon } from "@/components/ui/icons";

/** After this long (ms) the student is told it is taking longer than usual. */
const SLOW_AFTER = 20_000;

/** How long (ms) the finished steps show before the report takes their place. */
export const READY_FOR = 600;

/**
 * The end of the interview, while its report is written. Shown once every
 * answer is saved; the report takes its place.
 */
export function Closing({ ready, ...saved }: { ready: boolean } & React.ComponentProps<typeof SavedAnswers>) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    // The button that ended the interview is gone: carry on from here.
    heading.current?.focus();
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="card closing">
      <h2 ref={heading} tabIndex={-1}>
        That&apos;s the end of your interview
      </h2>
      <p className="closing__lede">Your report opens here by itself. Until then, look back at your answers.</p>
      <ol className="closing__steps">
        <li className="is-done">
          <Icon name="check" /> Answers saved<span className="sr-only"> (done)</span>
        </li>
        {ready ? (
          <>
            <li className="is-done">
              <Icon name="check" /> Report written<span className="sr-only"> (done)</span>
            </li>
            <li className="is-done">
              <Icon name="check" /> Report ready<span className="sr-only"> (done)</span>
            </li>
          </>
        ) : (
          <>
            <li aria-current="step">
              <span className="spinner" aria-hidden="true" /> Writing your report
            </li>
            <li>
              <span className="closing__todo" aria-hidden="true" /> Report ready
              <span className="sr-only"> (not yet)</span>
            </li>
          </>
        )}
      </ol>
      <p className="closing__slow" role="status">
        {ready ? (
          <span className="sr-only">Your report is ready.</span>
        ) : slow ? (
          "This is taking longer than usual. Your answers are safe; keep this page open."
        ) : null}
      </p>
      <h3 className="sum-sub">Your questions</h3>
      <SavedAnswers {...saved} />
    </div>
  );
}
