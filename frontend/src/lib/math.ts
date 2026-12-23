type Segment = { kind: "text" | "math"; value: string; /** On a line of its own. */ display?: true };

/**
 * Splits text on maths: `$…$` and `\(…\)` inline, `$$…$$` and `\[…\]` displayed. `\$` is a literal dollar sign.
 * So are the dollars of amounts ("$110 for $12"): inline maths has no space just inside its dollars and no number
 * after them, and an amount, with no power or index in it, doesn't end at a sign or bracket where other inline maths
 * opens ("$5 ($X$)", "$5-$X$", "$30:$X$").
 */
export function splitMath(text: string): Segment[] {
  const segments: Segment[] = [];
  const pattern =
    /(?<!\\)\$\$((?:\\[^]|[^$\\])+)\$\$|(?<![\\$])\$(?!\s|\.?\d[^$\\^_]*[^\p{L}\p{M}\p{N}_\s$\\)\]}%°!'’|]\$(?!\s)(?:\\[^]|[^$\\])+(?<!\s)\$(?!\$|\.?\d))((?:\\[^]|[^$\\])+)(?<!\s)\$(?!\$|\.?\d)|(?<!\\)\\\[([^]+?)(?<!\\)\\\]|(?<!\\)\\\(([^]+?)(?<!\\)\\\)/gu;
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
