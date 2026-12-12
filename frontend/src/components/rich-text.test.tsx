import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RichText } from "./rich-text";

describe("RichText", () => {
  it("keeps allowed formatting and typesets maths", () => {
    const { container } = render(
      <RichText html="<p>Toggle <strong>$n$</strong> times:</p><ul><li><em>one</em></li></ul>" />,
    );
    expect(container.querySelector("p > strong .katex")).not.toBeNull();
    expect(container.querySelector("ul > li > em")).toHaveTextContent("one");
  });

  it("drops scripts, attributes and tags outside the allowlist, keeping their text", () => {
    const { container } = render(
      <RichText
        html={
          '<p onclick="steal()" style="color:red">Hi <a href="javascript:alert(1)">there</a></p>' +
          '<img src=x onerror="alert(1)"><script>alert(1)</script><iframe src="//evil"></iframe>'
        }
      />,
    );
    const html = container.innerHTML;
    expect(container).toHaveTextContent("Hi there");
    for (const bad of ["onclick", "style", "<a", "href", "<img", "onerror", "<script", "alert", "<iframe"]) {
      expect(html).not.toContain(bad);
    }
  });
});
