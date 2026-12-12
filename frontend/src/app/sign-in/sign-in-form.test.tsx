import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SignInForm, switchHref } from "./sign-in-form";

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh }),
}));

function fakeAuth() {
  return {
    signInWithOtp: vi.fn().mockResolvedValue({ data: {}, error: null }),
    verifyOtp: vi.fn().mockResolvedValue({ data: { session: {} }, error: null }),
  };
}

async function enterEmail(email: string) {
  await userEvent.type(screen.getByLabelText("UofT email"), email);
  await userEvent.click(screen.getByRole("button", { name: "Send sign-in code" }));
}

describe("SignInForm", () => {
  beforeEach(() => {
    replace.mockReset();
    refresh.mockReset();
    window.history.replaceState(null, "", "/sign-in");
  });

  it("rejects non-UofT emails before sending anything", async () => {
    const auth = fakeAuth();
    render(<SignInForm auth={auth} />);

    await enterEmail("alice@gmail.com");

    expect(screen.getByRole("alert")).toHaveTextContent(/University of Toronto email/);
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
  });

  it("sends a code, verifies it, and continues to the next page", async () => {
    const auth = fakeAuth();
    render(<SignInForm auth={auth} />);

    await enterEmail("alice@mail.utoronto.ca");

    expect(auth.signInWithOtp).toHaveBeenCalledWith({
      email: "alice@mail.utoronto.ca",
      options: { shouldCreateUser: false },
    });
    expect(screen.getByText(/alice@mail.utoronto.ca/)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Sign-in code"), "123456");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(auth.verifyOtp).toHaveBeenCalledWith({
      email: "alice@mail.utoronto.ca",
      token: "123456",
      type: "email",
    });
    expect(replace).toHaveBeenCalledWith("/");
  });

  it("returns to the page the student came from, but never to another site", async () => {
    const auth = fakeAuth();
    window.history.replaceState(null, "", "/sign-in?next=%2Fsessions%2Fabc");
    const { unmount } = render(<SignInForm auth={auth} />);
    await enterEmail("alice@mail.utoronto.ca");
    await userEvent.type(screen.getByLabelText("Sign-in code"), "123456");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(replace).toHaveBeenLastCalledWith("/sessions/abc");
    unmount();

    window.history.replaceState(null, "", "/sign-in?next=https%3A%2F%2Fevil.example");
    render(<SignInForm auth={fakeAuth()} />);
    await enterEmail("alice@mail.utoronto.ca");
    await userEvent.type(screen.getByLabelText("Sign-in code"), "123456");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(replace).toHaveBeenLastCalledWith("/");
  });

  it("shows the error when the code is wrong and lets the student retry", async () => {
    const auth = fakeAuth();
    auth.verifyOtp.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "Token has expired or is invalid" },
    });
    render(<SignInForm auth={auth} />);
    await enterEmail("bob@utoronto.ca");

    await userEvent.type(screen.getByLabelText("Sign-in code"), "000000");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/code is wrong or has expired/);
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("shows a recoverable error when the code cannot be sent", async () => {
    const auth = fakeAuth();
    auth.signInWithOtp.mockResolvedValueOnce({ data: {}, error: { message: "rate limited" } });
    render(<SignInForm auth={auth} />);

    await enterEmail("bob@utoronto.ca");

    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't send a code/i);
    expect(screen.getByLabelText("UofT email")).toBeInTheDocument();
  });

  it("lets the student go back and use a different email", async () => {
    render(<SignInForm auth={fakeAuth()} />);
    await enterEmail("bob@utoronto.ca");

    await userEvent.click(screen.getByRole("button", { name: "Use a different email" }));

    expect(screen.getByLabelText("UofT email")).toHaveValue("bob@utoronto.ca");
  });

  it("welcomes back in sign-in mode and links to create an account", () => {
    render(<SignInForm auth={fakeAuth()} />);

    expect(screen.getByRole("heading", { level: 1, name: "Welcome back." })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute(
      "href",
      "/sign-in?mode=create",
    );
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
  });

  it("tells a student with no account to create one", async () => {
    const auth = fakeAuth();
    auth.signInWithOtp.mockResolvedValueOnce({
      data: {},
      error: { message: "Signups not allowed for otp", code: "otp_disabled" },
    });
    render(<SignInForm auth={auth} />);

    await enterEmail("new@mail.utoronto.ca");

    expect(screen.getByRole("alert")).toHaveTextContent(/could not find an account/);
  });

  it("creates an account with the student's name and cohort", async () => {
    const auth = fakeAuth();
    render(<SignInForm mode="signup" auth={auth} />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Create your account." }),
    ).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Name"), "  Alice Chen ");
    await userEvent.type(screen.getByLabelText("UofT email"), "Alice@mail.utoronto.ca");
    await userEvent.click(screen.getByRole("combobox", { name: "Cohort" }));
    await userEvent.click(screen.getByRole("option", { name: "MMF ’26" }));
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(auth.signInWithOtp).toHaveBeenCalledWith({
      email: "alice@mail.utoronto.ca",
      options: { shouldCreateUser: true, data: { display_name: "Alice Chen", cohort: "MMF ’26" } },
    });
    expect(screen.getByLabelText("Sign-in code")).toBeInTheDocument();
  });

  it("asks for a name before creating an account", async () => {
    const auth = fakeAuth();
    render(<SignInForm mode="signup" auth={auth} />);

    await userEvent.type(screen.getByLabelText("UofT email"), "alice@mail.utoronto.ca");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Enter your name.");
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
  });

  it("keeps the next page when switching modes", () => {
    expect(switchHref("signup", "/questions")).toBe("/sign-in?mode=create&next=%2Fquestions");
    expect(switchHref("signin", "/questions")).toBe("/sign-in?next=%2Fquestions");
    expect(switchHref("signin")).toBe("/sign-in");
  });
});
