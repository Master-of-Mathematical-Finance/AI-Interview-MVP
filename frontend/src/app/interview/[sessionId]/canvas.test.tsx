import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Canvas } from "./canvas";

/** A canvas 100 high, on which a line takes 40 at the largest size and 10 less at each smaller one. */
function layOut() {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(100);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return this.querySelectorAll("p").length * (40 - 10 * Number((this as HTMLElement).dataset.fit));
  });
}
const lines = (n: number) => Array.from({ length: n }, (_, i) => <p key={i}>Line {i}</p>);
const fit = () => screen.getByText("Line 0").parentElement!.dataset.fit;

afterEach(() => vi.restoreAllMocks());

describe("the canvas", () => {
  it("writes as large as fits, smaller as more goes up, and large again when it is cleared", async () => {
    layOut();
    const { rerender } = render(<Canvas>{lines(2)}</Canvas>);
    expect(fit()).toBe("0");
    rerender(<Canvas>{lines(3)}</Canvas>);
    await waitFor(() => expect(fit()).toBe("1"));
    rerender(<Canvas>{lines(5)}</Canvas>);
    await waitFor(() => expect(fit()).toBe("2"));
    rerender(<Canvas>{lines(40)}</Canvas>); // more than fits at any size: the smallest, scrolled
    await waitFor(() => expect(fit()).toBe("3"));
    rerender(<Canvas>{lines(1)}</Canvas>);
    await waitFor(() => expect(fit()).toBe("0"));
  });
});
