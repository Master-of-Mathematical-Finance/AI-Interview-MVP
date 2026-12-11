import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import Page from "./page";

describe("home page", () => {
  it("names the product and who it is for", () => {
    render(<Page />);

    expect(screen.getByRole("heading", { level: 1, name: "Superday" })).toBeInTheDocument();
    expect(screen.getByText(/UofT Master of Mathematical Finance/)).toBeInTheDocument();
  });
});
