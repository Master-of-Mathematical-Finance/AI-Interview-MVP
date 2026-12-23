import katex from "katex";

import "katex/dist/katex.min.css";

import { splitMath } from "@/lib/math";

/**
 * Renders text with KaTeX maths. KaTeX outputs MathML next to the
 * visual HTML, so screen readers read the maths rather than the glyph soup.
 */
export function MathText({ text }: { text: string }) {
  return (
    <>
      {splitMath(text).map((segment, index) =>
        segment.kind === "text" ? (
          segment.value
        ) : (
          <span
            key={index}
            className="math"
            // KaTeX escapes its input; trust: false blocks \href and similar.
            dangerouslySetInnerHTML={{
              __html: katex.renderToString(segment.value, {
                displayMode: segment.display,
                throwOnError: false,
                output: "htmlAndMathml",
                trust: false,
              }),
            }}
          />
        ),
      )}
    </>
  );
}
