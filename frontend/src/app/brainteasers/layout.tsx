import type { Metadata } from "next";
import { Suspense } from "react";

import { TeaserList } from "./teaser-list";

export const metadata: Metadata = { title: "Brain teasers · Superday" };

/** The list stays mounted while /brainteasers/[id] opens a teaser on top of it. */
export default function BrainTeasersLayout({ children }: LayoutProps<"/brainteasers">) {
  return (
    <>
      <Suspense fallback={null}>
        <TeaserList />
      </Suspense>
      {children}
    </>
  );
}
