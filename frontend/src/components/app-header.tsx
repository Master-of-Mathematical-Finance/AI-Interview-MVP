import Link from "next/link";

export function AppHeader({ children }: { children?: React.ReactNode }) {
  return (
    <header className="app-header">
      <div className="app-header__inner">
        <Link href="/" className="wordmark">
          Superday
        </Link>
        {children ? <div className="app-header__actions">{children}</div> : null}
      </div>
    </header>
  );
}
