import katex from "katex";

import "katex/dist/katex.min.css";

type Segment = { kind: "text" | "math"; value: string; /** On a line of its own. */ display?: true };

/**
 * Splits text on maths: `$…$` and `\(…\)` inline, `$$…$$` and `\[…\]` displayed. `\$` is a literal dollar sign.
 * So are the dollars of amounts ("$110 for $12"): inline maths has no space just inside its dollars and no number
 * after them, and an amount, with no sign of maths after it, doesn't end where maths opens ("$5 ($X$)", "$5-$X$").
 */
export function splitMath(text: string): Segment[] {
  const segments: Segment[] = [];
  const pattern =
    /(?<!\\)\$\$((?:\\[^]|[^$\\])+)\$\$|(?<![\\$])\$(?!\s|\.?\d[^$\\=<^_]*[([/"“-]\$)((?:\\[^]|[^$\\])+)(?<!\s)\$(?!\$|\.?\d)|(?<!\\)\\\[([^]+?)(?<!\\)\\\]|(?<!\\)\\\(([^]+?)(?<!\\)\\\)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) segments.push({ kind: "text", value: text.slice(last, match.index) });
    const display = match[1] ?? match[3];
    if (display !== undefined) segments.push({ kind: "math", value: display, display: true });
    else segments.push({ kind: "math", value: match[2] ?? match[4] });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: "text", value: text.slice(last) });
  return segments.map((s) => (s.kind === "text" ? { ...s, value: s.value.replace(/\\\$/g, "$") } : s));
}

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
