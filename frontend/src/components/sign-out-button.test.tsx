import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";

import { SignOutButton } from "./sign-out-button";

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh }) }));

const signOut = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseBrowserClient: () => ({ auth: { signOut } }),
}));

const renderButton = () =>
  render(
    <ToastProvider>
      <SignOutButton />
    </ToastProvider>,
  );

describe("SignOutButton", () => {
  beforeEach(() => {
    replace.mockReset();
    refresh.mockReset();
    signOut.mockReset();
  });

  it("signs out of this browser only, then returns to the home page", async () => {
    signOut.mockResolvedValue({ error: null });
    renderButton();

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(replace).toHaveBeenCalledWith("/");
    expect(refresh).toHaveBeenCalled();
    expect(await screen.findByText("Signed out")).toBeInTheDocument();
  });

  it("says so and can be pressed again when sign-out fails", async () => {
    signOut.mockResolvedValue({ error: { message: "network down" } });
    renderButton();

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(replace).not.toHaveBeenCalled();
    expect(await screen.findByText("Couldn't sign out. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
  });
});
