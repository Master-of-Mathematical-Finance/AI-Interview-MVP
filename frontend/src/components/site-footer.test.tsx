import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SiteFooter } from "./site-footer";

vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));

describe("SiteFooter", () => {
  it("shows the MMF logo and says Superday is not affiliated", async () => {
    render(await SiteFooter());
    expect(screen.getByRole("img", { name: "University of Toronto, Master of Mathematical Finance" })).toHaveAttribute(
      "src",
      "/logos/mmf-uoft.png",
    );
    expect(screen.getByText(/Not affiliated with the University of Toronto/)).toBeInTheDocument();
  });
});
