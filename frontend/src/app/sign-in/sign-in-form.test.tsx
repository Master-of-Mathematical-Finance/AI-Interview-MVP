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
    signInWithPassword: vi.fn().mockResolvedValue({ data: {}, error: null }),
    signUp: vi.fn().mockResolvedValue({
      data: { session: { access_token: "t" }, user: { identities: [{}] } },
      error: null,
    }),
  };
}

async function signIn(email: string, password = "correct horse") {
  await userEvent.type(screen.getByLabelText("Email"), email);
  if (password) await userEvent.type(screen.getByLabelText("Password"), password);
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

async function fillSignUp({ name = "Alice Chen", email = "alice@gmail.com", password = "long enough" } = {}) {
  if (name) await userEvent.type(screen.getByLabelText("Name"), name);
  await userEvent.type(screen.getByLabelText("Email"), email);
  if (password) await userEvent.type(screen.getByLabelText("Password"), password);
}

describe("SignInForm: sign in", () => {
  beforeEach(() => {
    replace.mockReset();
    refresh.mockReset();
    window.history.replaceState(null, "", "/sign-in");
    vi.unstubAllEnvs();
  });

  it("accepts any email address and signs in with the password", async () => {
    const auth = fakeAuth();
    render(<SignInForm auth={auth} />);

    await signIn("  Alice@Gmail.com ");

    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "alice@gmail.com", password: "correct horse" });
    expect(replace).toHaveBeenCalledWith("/");
    expect(refresh).toHaveBeenCalled();
  });

  it("rejects a malformed email before calling Supabase", async () => {
    const auth = fakeAuth();
    render(<SignInForm auth={auth} />);

    await signIn("not-an-email");

    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid email address.");
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("restricts to configured domains when NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS", "utoronto.ca");
    const auth = fakeAuth();
    render(<SignInForm auth={auth} />);

    await signIn("alice@gmail.com");

    expect(screen.getByRole("alert")).toHaveTextContent("Use an email address ending in @utoronto.ca.");
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("asks for the password", async () => {
    const auth = fakeAuth();
    render(<SignInForm auth={auth} />);

    await signIn("alice@gmail.com", "");

    expect(screen.getByRole("alert")).toHaveTextContent("Enter your password.");
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("explains wrong credentials and lets the student retry", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { message: "Invalid login credentials", code: "invalid_credentials" },
    });
    render(<SignInForm auth={auth} />);

    await signIn("alice@gmail.com");

    expect(screen.getByRole("alert")).toHaveTextContent(/email and password don't match/);
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("explains that the email must be confirmed first", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { message: "Email not confirmed", code: "email_not_confirmed" },
    });
    render(<SignInForm auth={auth} />);

    await signIn("alice@gmail.com");

    expect(screen.getByRole("alert")).toHaveTextContent(/Confirm your email first/);
  });

  it("shows a recoverable error for anything else", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockResolvedValueOnce({ data: {}, error: { message: "upstream down" } });
    render(<SignInForm auth={auth} />);

    await signIn("alice@gmail.com");

    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't sign you in/);
  });

  it("returns to the page the student came from, but never to another site", async () => {
    window.history.replaceState(null, "", "/sign-in?next=%2Fsessions%2Fabc");
    const { unmount } = render(<SignInForm auth={fakeAuth()} />);
    await signIn("alice@gmail.com");
    expect(replace).toHaveBeenLastCalledWith("/sessions/abc");
    unmount();

    window.history.replaceState(null, "", "/sign-in?next=https%3A%2F%2Fevil.example");
    render(<SignInForm auth={fakeAuth()} />);
    await signIn("alice@gmail.com");
    expect(replace).toHaveBeenLastCalledWith("/");
  });

  it("welcomes back in sign-in mode, with no UofT wording, and links to create an account", () => {
    render(<SignInForm auth={fakeAuth()} />);

    expect(screen.getByRole("heading", { level: 1, name: "Welcome back." })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/sign-in?mode=create");
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    expect(screen.queryByText(/UofT|utoronto/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "current-password");
  });

  it("says the email is confirmed when arriving from the confirmation link", () => {
    render(<SignInForm auth={fakeAuth()} confirmed />);

    expect(screen.getByText("Your email is confirmed. Sign in to continue.")).toBeInTheDocument();
  });
});

describe("SignInForm: create account", () => {
  beforeEach(() => {
    replace.mockReset();
    refresh.mockReset();
    window.history.replaceState(null, "", "/sign-in?mode=create");
    vi.unstubAllEnvs();
  });

  it("creates an account with name, cohort and password, then signs straight in", async () => {
    const auth = fakeAuth();
    render(<SignInForm mode="signup" next="/questions" auth={auth} />);

    expect(screen.getByRole("heading", { level: 1, name: "Create your account." })).toBeInTheDocument();
    await fillSignUp({ name: "  Alice Chen ", email: "Alice@Gmail.com" });
    await userEvent.click(screen.getByRole("combobox", { name: "Cohort" }));
    await userEvent.click(screen.getByRole("option", { name: "MMF ’26" }));
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(auth.signUp).toHaveBeenCalledWith({
      email: "alice@gmail.com",
      password: "long enough",
      options: {
        data: { display_name: "Alice Chen", cohort: "MMF ’26" },
        emailRedirectTo: `${window.location.origin}/sign-in?confirmed=1&next=%2Fquestions`,
      },
    });
    expect(replace).toHaveBeenCalledWith("/");
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "new-password");
  });

  it("asks the student to confirm their email when Supabase returns no session", async () => {
    const auth = fakeAuth();
    auth.signUp.mockResolvedValueOnce({ data: { session: null, user: { identities: [{}] } }, error: null });
    render(<SignInForm mode="signup" auth={auth} />);

    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByRole("heading", { level: 1, name: "Check your email." })).toBeInTheDocument();
    expect(screen.getByText("alice@gmail.com")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute("href", "/sign-in");
    expect(replace).not.toHaveBeenCalled();
  });

  it("tells the student an account already exists", async () => {
    const auth = fakeAuth();
    // With "Confirm email" on, Supabase answers an existing email with a user that has no identities.
    auth.signUp.mockResolvedValueOnce({ data: { session: null, user: { identities: [] } }, error: null });
    const { unmount } = render(<SignInForm mode="signup" auth={auth} />);
    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/already exists/);
    unmount();

    // With it off, Supabase returns an error instead.
    auth.signUp.mockResolvedValueOnce({
      data: { session: null, user: null },
      error: { message: "User already registered", code: "user_already_exists" },
    });
    render(<SignInForm mode="signup" auth={auth} />);
    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/already exists/);
  });

  it("explains rate limits and weak passwords", async () => {
    const auth = fakeAuth();
    auth.signUp.mockResolvedValueOnce({
      data: { session: null, user: null },
      error: { message: "email rate limit exceeded", code: "over_email_send_rate_limit" },
    });
    const { unmount } = render(<SignInForm mode="signup" auth={auth} />);
    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Too many sign-up emails/);
    unmount();

    auth.signUp.mockResolvedValueOnce({
      data: { session: null, user: null },
      error: { message: "Password is known to be weak", code: "weak_password" },
    });
    render(<SignInForm mode="signup" auth={auth} />);
    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/stronger password/);
  });

  it("asks for a name before creating an account", async () => {
    const auth = fakeAuth();
    render(<SignInForm mode="signup" auth={auth} />);

    await fillSignUp({ name: "" });
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Enter your name.");
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it("needs a password of at least 8 characters", async () => {
    const auth = fakeAuth();
    render(<SignInForm mode="signup" auth={auth} />);

    await fillSignUp({ password: "short12" });
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Use a password of at least 8 characters.");
    expect(auth.signUp).not.toHaveBeenCalled();
  });
});

describe("switchHref", () => {
  it("keeps the next page when switching modes", () => {
    expect(switchHref("signup", "/questions")).toBe("/sign-in?mode=create&next=%2Fquestions");
    expect(switchHref("signin", "/questions")).toBe("/sign-in?next=%2Fquestions");
    expect(switchHref("signin")).toBe("/sign-in");
  });
});
