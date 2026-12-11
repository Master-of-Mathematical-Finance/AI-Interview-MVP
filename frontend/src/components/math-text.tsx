import katex from "katex";

import "katex/dist/katex.min.css";

type Segment = { kind: "text" | "math"; value: string };

/** Splits text on `$…$` inline maths. `\$` is a literal dollar sign. */
export function splitMath(text: string): Segment[] {
  const segments: Segment[] = [];
  const pattern = /(?<!\\)\$([^$]+?)(?<!\\)\$/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) segments.push({ kind: "text", value: text.slice(last, match.index) });
    segments.push({ kind: "math", value: match[1] });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: "text", value: text.slice(last) });
  return segments.map((s) => (s.kind === "text" ? { ...s, value: s.value.replace(/\\\$/g, "$") } : s));
}

/**
 * Renders text with inline KaTeX maths. KaTeX outputs MathML next to the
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
