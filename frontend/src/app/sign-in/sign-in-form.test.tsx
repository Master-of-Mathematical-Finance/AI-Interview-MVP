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
    resetPasswordForEmail: vi.fn().mockResolvedValue({ data: {}, error: null }),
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

  it("returns to the page the student came from (the page's next prop), but never to another site", async () => {
    const { unmount } = render(<SignInForm next="/sessions/abc" auth={fakeAuth()} />);
    await signIn("alice@gmail.com");
    expect(replace).toHaveBeenLastCalledWith("/sessions/abc");
    unmount();

    for (const next of ["https://evil.example", "//evil.example", "/\\evil.example"]) {
      const { unmount: done } = render(<SignInForm next={next} auth={fakeAuth()} />);
      await signIn("alice@gmail.com");
      expect(replace).toHaveBeenLastCalledWith("/");
      done();
    }
  });

  it("shows an error and lets the student retry when the auth call throws", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockRejectedValueOnce(new Error("network down"));
    render(<SignInForm auth={auth} />);

    await signIn("alice@gmail.com");

    expect(screen.getByRole("alert")).toHaveTextContent(/Something went wrong/);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(replace).toHaveBeenCalledWith("/");
  });

  it("welcomes back in sign-in mode, with no UofT wording, and links to create an account", () => {
    render(<SignInForm auth={fakeAuth()} />);

    expect(screen.getByRole("heading", { level: 1, name: "Welcome back." })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/sign-in?mode=create");
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    expect(screen.queryByText(/UofT|utoronto/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "current-password");
  });

  it("posts its forms natively, so a submit before hydration never puts the password in the URL", async () => {
    const { container } = render(<SignInForm auth={fakeAuth()} />);
    expect(container.querySelector("form")).toHaveAttribute("method", "post");

    await userEvent.click(screen.getByRole("button", { name: "Forgot your password?" }));
    expect(container.querySelector("form")).toHaveAttribute("method", "post");
  });

  it("explains a bad email link when /auth/callback sends the student back", () => {
    render(<SignInForm auth={fakeAuth()} pageError="link" />);

    expect(screen.getByRole("alert")).toHaveTextContent(/link has expired or was already used/);
  });

  it.each(["<script>", "constructor", "__proto__", "toString", "hasOwnProperty"])(
    "ignores the unknown or inherited error code %s in the URL",
    (code) => {
      render(<SignInForm auth={fakeAuth()} pageError={code} />);

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );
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
        emailRedirectTo: `${window.location.origin}/auth/callback?next=%2Fquestions`,
      },
    });
    expect(replace).toHaveBeenCalledWith("/questions");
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

  it("answers an existing email exactly like a new one when confirmation is on", async () => {
    const screens: string[] = [];
    // New email: a user with an identity. Existing email: Supabase's obfuscated user, no identities.
    for (const identities of [[{}], []]) {
      const auth = fakeAuth();
      auth.signUp.mockResolvedValueOnce({ data: { session: null, user: { identities } }, error: null });
      const { container, unmount } = render(<SignInForm mode="signup" auth={auth} />);
      await fillSignUp();
      await userEvent.click(screen.getByRole("button", { name: "Create account" }));
      screens.push(container.innerHTML);
      unmount();
    }
    expect(screens[0]).toBe(screens[1]);
  });

  it("answers Supabase's already-registered error like a new sign-up too", async () => {
    const screens: string[] = [];
    for (const answer of [
      { data: { session: null, user: { identities: [{}] } }, error: null },
      {
        data: { session: null, user: null },
        error: { message: "User already registered", code: "user_already_exists" },
      },
    ]) {
      const auth = fakeAuth();
      auth.signUp.mockResolvedValueOnce(answer);
      const { container, unmount } = render(<SignInForm mode="signup" auth={auth} />);
      await fillSignUp();
      await userEvent.click(screen.getByRole("button", { name: "Create account" }));
      screens.push(container.innerHTML);
      unmount();
    }
    expect(screens[0]).toBe(screens[1]);
    expect(screens[0]).not.toMatch(/already exists/);
  });

  it("shows an error and lets the student retry when sign-up throws", async () => {
    const auth = fakeAuth();
    auth.signUp.mockRejectedValueOnce(new Error("network down"));
    render(<SignInForm mode="signup" auth={auth} />);

    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/Something went wrong/);
    expect(screen.getByRole("button", { name: "Create account" })).toBeEnabled();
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

describe("SignInForm: forgot password", () => {
  beforeEach(() => {
    replace.mockReset();
    window.history.replaceState(null, "", "/sign-in");
  });

  async function openForgot(auth = fakeAuth()) {
    render(<SignInForm auth={auth} />);
    await userEvent.click(screen.getByRole("button", { name: "Forgot your password?" }));
    return auth;
  }

  it("sends a reset link that lands on the new-password page", async () => {
    const auth = await openForgot();

    expect(screen.getByRole("heading", { level: 1, name: "Reset your password." })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Email"), " Alice@Gmail.com");
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("alice@gmail.com", {
      redirectTo: `${window.location.origin}/auth/callback?next=%2Freset-password`,
    });
    expect(screen.getByRole("heading", { level: 1, name: "Check your email." })).toBeInTheDocument();
    expect(screen.getByText(/has a Superday account/)).toBeInTheDocument();
  });

  it("acknowledges success and account-dependent errors identically", async () => {
    const screens: string[] = [];
    for (const error of [null, { message: "x", code: "over_email_send_rate_limit" }]) {
      const auth = fakeAuth();
      auth.resetPasswordForEmail.mockResolvedValueOnce({ error });
      const { container, unmount } = render(<SignInForm auth={auth} />);
      await userEvent.click(screen.getByRole("button", { name: "Forgot your password?" }));
      await userEvent.type(screen.getByLabelText("Email"), "a@gmail.com");
      await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));
      screens.push(container.innerHTML);
      unmount();
    }
    expect(screens[0]).toBe(screens[1]);
  });

  it("keeps the student on the reset view while the request is pending", async () => {
    let resolve: (value: { error: null }) => void = () => {};
    const auth = fakeAuth();
    auth.resetPasswordForEmail.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    await openForgot(auth);
    await userEvent.type(screen.getByLabelText("Email"), "a@gmail.com");
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(screen.getByRole("button", { name: "Back to sign in" })).toBeDisabled();
    resolve({ error: null });
    expect(await screen.findByRole("heading", { level: 1, name: "Check your email." })).toBeInTheDocument();
  });

  it("validates the email and reports a failed request", async () => {
    const auth = await openForgot();
    await userEvent.type(screen.getByLabelText("Email"), "nope");
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid email address.");
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByLabelText("Email"));
    await userEvent.type(screen.getByLabelText("Email"), "a@gmail.com");
    auth.resetPasswordForEmail.mockRejectedValueOnce(new Error("network"));
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Something went wrong/);
    expect(screen.getByRole("button", { name: "Send reset link" })).toBeEnabled();
  });

  it("returns to the sign-in form from the reset acknowledgement", async () => {
    await openForgot();
    await userEvent.type(screen.getByLabelText("Email"), "a@gmail.com");
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await userEvent.click(screen.getByRole("button", { name: "Go to sign in" }));
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back." })).toBeInTheDocument();
  });

  it("can't switch to password reset while a sign-in is pending", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockReturnValueOnce(new Promise(() => {}));
    render(<SignInForm auth={auth} />);
    await signIn("alice@gmail.com");
    expect(screen.getByRole("button", { name: "Forgot your password?" })).toBeDisabled();
  });

  it("goes back to the sign-in form", async () => {
    await openForgot();
    await userEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back." })).toBeInTheDocument();
  });
});

describe("switchHref", () => {
  it("keeps the next page when switching modes", () => {
    expect(switchHref("signup", "/questions")).toBe("/sign-in?mode=create&next=%2Fquestions");
    expect(switchHref("signin", "/questions")).toBe("/sign-in?next=%2Fquestions");
    expect(switchHref("signin")).toBe("/sign-in");
  });
});
