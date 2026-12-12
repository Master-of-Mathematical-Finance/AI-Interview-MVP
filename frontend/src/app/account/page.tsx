import type { Metadata } from "next";

import { AccountView } from "./account-view";

export const metadata: Metadata = { title: "Your prep · Superday" };

export default function AccountPage() {
  return (
    <section className="view" data-view="account">
      <div className="container">
        <AccountView />
      </div>
    </section>
  );
}
