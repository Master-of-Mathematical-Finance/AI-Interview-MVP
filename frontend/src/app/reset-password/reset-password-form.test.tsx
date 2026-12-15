import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ResetPasswordForm } from "./reset-password-form";

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh }),
}));

function fakeAuth() {
  return { updateUser: vi.fn().mockResolvedValue({ data: {}, error: null }) };
}

async function fill(password: string, confirm = password) {
  await userEvent.type(screen.getByLabelText("New password"), password);
  await userEvent.type(screen.getByLabelText("Confirm new password"), confirm);
  await userEvent.click(screen.getByRole("button", { name: "Save password" }));
}

describe("ResetPasswordForm", () => {
  beforeEach(() => {
    replace.mockReset();
    refresh.mockReset();
  });

  it("saves the new password and goes home", async () => {
    const auth = fakeAuth();
    render(<ResetPasswordForm auth={auth} />);

    await fill("a new password");

    expect(auth.updateUser).toHaveBeenCalledWith({ password: "a new password" });
    expect(replace).toHaveBeenCalledWith("/");
  });

  it("posts natively, so a submit before hydration never puts the password in the URL", () => {
    const { container } = render(<ResetPasswordForm auth={fakeAuth()} />);
    expect(container.querySelector("form")).toHaveAttribute("method", "post");
  });

  it("needs 8 characters and two matching entries", async () => {
    const auth = fakeAuth();
    const { unmount } = render(<ResetPasswordForm auth={auth} />);
    await fill("short12");
    expect(screen.getByRole("alert")).toHaveTextContent("at least 8 characters");
    unmount();

    render(<ResetPasswordForm auth={auth} />);
    await fill("a new password", "a different one");
    expect(screen.getByRole("alert")).toHaveTextContent("don't match");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("shows an error and lets the student retry when saving fails or throws", async () => {
    const auth = fakeAuth();
    auth.updateUser.mockResolvedValueOnce({ data: {}, error: { message: "x", code: "same_password" } });
    const { unmount } = render(<ResetPasswordForm auth={auth} />);
    await fill("a new password");
    expect(screen.getByRole("alert")).toHaveTextContent(/different from your current one/);
    expect(screen.getByRole("button", { name: "Save password" })).toBeEnabled();
    unmount();

    auth.updateUser.mockRejectedValueOnce(new Error("network"));
    render(<ResetPasswordForm auth={auth} />);
    await fill("a new password");
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't save your password/);
    expect(screen.getByRole("button", { name: "Save password" })).toBeEnabled();
    expect(replace).not.toHaveBeenCalled();
  });
});
