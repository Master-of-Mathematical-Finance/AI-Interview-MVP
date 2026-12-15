import { render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EmailLinkError } from "./email-link-error";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

afterEach(() => {
  history.replaceState(null, "", "/");
  replace.mockClear();
});

it("recovers an expired link from a root fragment", () => {
  history.replaceState(null, "", "/#error=access_denied&error_code=otp_expired");
  render(<EmailLinkError />);
  expect(replace).toHaveBeenCalledWith("/sign-in?error=link");
});

it("leaves unrelated fragments alone", () => {
  history.replaceState(null, "", "/#error_code=unknown");
  render(<EmailLinkError />);
  expect(replace).not.toHaveBeenCalled();
});

it("recovers an error fragment added after mount", () => {
  render(<EmailLinkError />);
  expect(replace).not.toHaveBeenCalled();
  history.replaceState(null, "", "/#error_code=flow_state_expired");
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(replace).toHaveBeenCalledWith("/sign-in?error=link");
});
