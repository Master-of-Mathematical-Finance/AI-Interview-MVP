import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TOPIC_ORDER } from "@/lib/topics";

import { AppHeader } from "./app-header";

describe("AppHeader", () => {
  it("links the wordmark home and draws a decorative topic strip with every topic", () => {
    render(<AppHeader />);

    expect(screen.getByRole("link", { name: "Superday" })).toHaveAttribute("href", "/");
    const strip = screen.getByTestId("topic-strip");
    expect(strip).toHaveAttribute("aria-hidden", "true");
    expect(strip.children).toHaveLength(TOPIC_ORDER.length);
  });
});
