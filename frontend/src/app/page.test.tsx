import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TOPIC_ORDER, topicStyle } from "@/lib/topics";

import Page from "./page";

describe("home page", () => {
  it("names the product and who it is for", () => {
    render(<Page />);

    expect(screen.getByRole("heading", { level: 1, name: "Superday" })).toBeInTheDocument();
    expect(screen.getByText(/UofT Master of Mathematical Finance program/)).toBeInTheDocument();
  });

  it("links to sign-in", () => {
    render(<Page />);

    expect(screen.getByRole("link", { name: "Sign in with your UofT email" })).toHaveAttribute("href", "/sign-in");
  });

  it("lists the three steps in order", () => {
    render(<Page />);

    const steps = within(screen.getByRole("region", { name: "How it works" })).getAllByRole("heading", { level: 3 });
    expect(steps.map((step) => step.textContent)).toEqual(["Pick a track", "Answer out loud", "See what to fix"]);
  });

  it("shows every topic in the series", () => {
    render(<Page />);

    const legend = within(screen.getByRole("region", { name: "Topics" }));
    for (const topic of TOPIC_ORDER) {
      expect(legend.getByText(topicStyle(topic).label)).toBeInTheDocument();
    }
  });
});
