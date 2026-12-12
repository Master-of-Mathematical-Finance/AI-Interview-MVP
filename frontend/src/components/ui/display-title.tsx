/**
 * A page title that blurs in word by word (Magic UI "Text Animate"). The words are
 * separate spans for the animation; screen readers get the whole title from aria-label.
 */
export function DisplayTitle({
  children,
  className = "display",
  id,
}: {
  children: string;
  className?: string;
  id?: string;
}) {
  const parts = children.trim().split(/(\s+)/);
  return (
    <h1 className={`${className} mu-words-in`} id={id} aria-label={children}>
      {parts.map((part, i) =>
        /^\s+$/.test(part) ? (
          part
        ) : (
          <span key={i} className="mu-word" aria-hidden="true" style={{ "--i": i / 2 } as React.CSSProperties}>
            {part}
          </span>
        ),
      )}
    </h1>
  );
}

/** The heading block at the top of each page: display title plus lede. */
export function PageHead({
  title,
  lede,
  wide = false,
  children,
}: {
  title: string;
  lede?: React.ReactNode;
  wide?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <header className="page-head">
      <DisplayTitle>{title}</DisplayTitle>
      {lede && <p className={`lede${wide ? " lede--wide" : ""}`}>{lede}</p>}
      {children}
    </header>
  );
}
