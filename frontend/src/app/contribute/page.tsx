import type { Metadata } from "next";

import { PageHead } from "@/components/ui/display-title";

import { ContributeForm } from "./contribute-form";

export const metadata: Metadata = { title: "Add a question · Superday" };

export default function ContributePage() {
  return (
    <section className="view" data-view="contribute">
      <div className="container">
        <PageHead
          title="Add a question."
          lede="Share a question you were asked. It joins the question bank at once, for every student to see."
        />
        <ContributeForm />
      </div>
    </section>
  );
}
