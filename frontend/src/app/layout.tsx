import type { Metadata } from "next";
import { IBM_Plex_Sans } from "next/font/google";
import { Suspense } from "react";

import "katex/dist/katex.min.css";
import "./superday.css";
import "./magic.css";

import { PageEffects } from "@/components/page-effects";
import { SiteFooter } from "@/components/site-footer";
import { type Account, SiteNav, SiteNavView } from "@/components/site-nav";
import { IconSprite } from "@/components/ui/icons";
import { ToastProvider } from "@/components/ui/toast";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const plex = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-plex",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Superday · UofT MMF Interview Prep",
  description:
    "Interview questions, answers and practice tools collected by students of the University of Toronto Master of Mathematical Finance program.",
};

/** The signed-in student, from the verified session cookie (null when signed out). */
async function currentAccount(): Promise<Account | null> {
  try {
    const supabase = await getSupabaseServerClient();
    const { data } = await supabase.auth.getClaims();
    const claims = data?.claims;
    if (!claims || typeof claims.email !== "string") return null;
    const metadata = (claims.user_metadata ?? {}) as Record<string, unknown>;
    const name = typeof metadata.display_name === "string" ? metadata.display_name : null;
    return { name, email: claims.email };
  } catch {
    return null;
  }
}

/** The nav needs the session cookie and URL, so it streams in after the static shell. */
async function Nav() {
  return <SiteNav account={await currentAccount()} />;
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={plex.variable}>
      <body>
        <IconSprite />
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <ToastProvider>
          <Suspense fallback={<SiteNavView account={null} pathname={null} />}>
            <Nav />
          </Suspense>
          <main id="main">{children}</main>
          <SiteFooter />
        </ToastProvider>
        <Suspense fallback={null}>
          <PageEffects />
        </Suspense>
      </body>
    </html>
  );
}
