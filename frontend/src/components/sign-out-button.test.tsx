import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SignOutButton } from "./sign-out-button";

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh }) }));

const signOut = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseBrowserClient: () => ({ auth: { signOut } }),
}));

describe("SignOutButton", () => {
  beforeEach(() => {
    replace.mockReset();
    refresh.mockReset();
    signOut.mockReset();
  });

  it("signs out of this browser only, then goes to sign-in", async () => {
    signOut.mockResolvedValue({ error: null });
    render(<SignOutButton />);

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(replace).toHaveBeenCalledWith("/sign-in");
  });

  it("says so and can be pressed again when sign-out fails", async () => {
    signOut.mockResolvedValue({ error: { message: "network down" } });
    render(<SignOutButton />);

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(replace).not.toHaveBeenCalled();
    expect(await screen.findByRole("status")).toHaveTextContent("Couldn't sign out. Try again.");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
  });
});
