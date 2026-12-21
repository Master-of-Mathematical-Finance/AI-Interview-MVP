import { createClient } from "@supabase/supabase-js";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { supabaseFetch } from "@/lib/supabase/client";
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
    verifyOtp: vi.fn().mockResolvedValue({ data: { session: { access_token: "t" } }, error: null }),
    resend: vi.fn().mockResolvedValue({ data: {}, error: null }),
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

  it("allows confirmation after stalled automatic and manual resends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const auth = fakeAuth();
      auth.signInWithPassword.mockResolvedValueOnce({
        data: {},
        error: { message: "Email not confirmed", code: "email_not_confirmed" },
      });
      const transport = vi
        .fn()
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockImplementationOnce(() => Promise.resolve(new Response(new ReadableStream())));
      vi.stubGlobal("fetch", transport);
      const sdk = createClient("https://example.org", "test-key", {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: "pkce" },
        global: { fetch: supabaseFetch },
      });
      auth.resend.mockImplementation((args) => sdk.auth.resend(args));
      render(<SignInForm auth={auth} />);
      await signIn("alice@gmail.com");
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(screen.getByRole("alert")).toHaveTextContent(/newest code/);
      expect(transport.mock.lastCall?.[1].signal.aborted).toBe(true);
      expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
      await userEvent.type(screen.getByLabelText("Confirmation code"), "123456");
      await userEvent.click(screen.getByRole("button", { name: "send a new code" }));
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(screen.getByRole("alert")).toHaveTextContent(/newest code/);
      expect(transport.mock.lastCall?.[1].signal.aborted).toBe(true);
      expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
      await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
      expect(auth.verifyOtp).toHaveBeenCalledWith({ email: "alice@gmail.com", token: "123456", type: "signup" });
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("sends a fresh code and asks for it when the account isn't confirmed yet", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { message: "Email not confirmed", code: "email_not_confirmed" },
    });
    render(<SignInForm next="/interview" auth={auth} />);

    await signIn("alice@gmail.com");

    expect(auth.resend).toHaveBeenCalledWith({
      type: "signup",
      email: "alice@gmail.com",
      options: { emailRedirectTo: "http://localhost:3000/auth/callback?next=%2Finterview" },
    });
    expect(screen.getByText(/isn’t confirmed yet/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Confirmation code"), "123456");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(auth.verifyOtp).toHaveBeenCalledWith({ email: "alice@gmail.com", token: "123456", type: "signup" });
    expect(replace).toHaveBeenCalledWith("/interview");
  });

  it("doesn't claim a code was sent when the unconfirmed sign-in's resend fails", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { message: "Email not confirmed", code: "email_not_confirmed" },
    });
    auth.resend
      .mockResolvedValueOnce({
        data: {},
        error: { message: "Error sending confirmation email", code: "unexpected_failure" },
      })
      .mockResolvedValueOnce({ data: {}, error: null });
    render(<SignInForm auth={auth} />);

    await signIn("alice@gmail.com");

    expect(screen.getByText(/Enter the newest 6-digit code you have/)).toBeInTheDocument();
    expect(screen.queryByText(/We asked for a 6-digit code/)).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/send the email/);

    // A failed send could be retried at once; a sent code rests the button.
    await userEvent.click(screen.getByRole("button", { name: "send a new code" }));
    expect(screen.getByRole("status")).toHaveTextContent("If a new email arrives, use its code.");
    expect(screen.getByText(/We asked for a 6-digit code to be emailed to/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "send a new code" })).toBeDisabled();
  });

  it("reports each resend failure exactly after a password sign-in", async () => {
    for (const [error, expected] of [
      [{ message: "Email address not authorized", code: "email_address_not_authorized" }, /only reaches its team/],
      [{ message: "rate limit", code: "over_email_send_rate_limit" }, /Too many emails/],
      [{ message: "For security purposes…", code: "over_request_rate_limit" }, /Too many requests right now/],
      [{ message: "Database error", code: "unexpected_failure" }, /couldn't send a new code/],
    ] as const) {
      const auth = fakeAuth();
      auth.signInWithPassword.mockResolvedValueOnce({
        data: {},
        error: { message: "Email not confirmed", code: "email_not_confirmed" },
      });
      auth.resend.mockResolvedValueOnce({ data: {}, error });
      const { unmount } = render(<SignInForm auth={auth} />);
      await signIn("alice@gmail.com");
      expect(screen.getByRole("alert")).toHaveTextContent(expected);
      expect(screen.getByText(/request a new code when the button is available/)).toBeInTheDocument();
      expect(screen.queryByText(/We asked for a 6-digit code/)).not.toBeInTheDocument();
      unmount();
    }
  });

  it("explains a rate limit on send a new code after a password sign-in and rests the button", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { message: "Email not confirmed", code: "email_not_confirmed" },
    });
    auth.resend
      .mockResolvedValueOnce({ data: {}, error: { message: "Error sending", code: "unexpected_failure" } })
      .mockResolvedValueOnce({ data: {}, error: { message: "rate limit", code: "over_email_send_rate_limit" } });
    render(<SignInForm auth={auth} />);
    await signIn("alice@gmail.com");

    await userEvent.click(screen.getByRole("button", { name: "send a new code" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Too many emails/);
    expect(screen.getByRole("button", { name: "send a new code" })).toBeDisabled();
  });

  it("doesn't send A another code when A signs in again within a minute, even after B", async () => {
    const auth = fakeAuth();
    const unconfirmed = { data: {}, error: { message: "Email not confirmed", code: "email_not_confirmed" } };
    auth.signInWithPassword.mockResolvedValue(unconfirmed);
    auth.resend.mockResolvedValue({ data: {}, error: null });
    // Time moves only when the test moves it, so every rest timer is on the fake clock.
    vi.useFakeTimers();
    try {
      render(<SignInForm auth={auth} />);
      const signInAs = async (address: string) => {
        if (screen.queryByRole("button", { name: "Back to sign in" })) {
          await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back to sign in" })));
        }
        fireEvent.change(screen.getByLabelText("Email"), { target: { value: address } });
        fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse" } });
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
      };

      await signInAs("alice@gmail.com");
      act(() => vi.advanceTimersByTime(10_000));
      await signInAs("bob@gmail.com");
      act(() => vi.advanceTimersByTime(10_000));
      await signInAs("alice@gmail.com");
      expect(auth.resend.mock.calls.map(([request]) => request.email)).toEqual(["alice@gmail.com", "bob@gmail.com"]);
      expect(screen.getByText(/We asked for a 6-digit code to be emailed to/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "send a new code" })).toBeDisabled();

      // A minute after A's request (B's rest has 10 s left), signing in as A asks for a new code.
      act(() => vi.advanceTimersByTime(40_000));
      await signInAs("alice@gmail.com");
      expect(auth.resend).toHaveBeenCalledTimes(3);
      expect(screen.getByText(/We asked for a 6-digit code to be emailed to/)).toBeInTheDocument();
      await signInAs("bob@gmail.com");
      expect(auth.resend).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for a fresh code when the minute ends while the sign-in request is in flight", async () => {
    vi.useFakeTimers();
    try {
      const auth = fakeAuth();
      const unconfirmed = { data: {}, error: { message: "Email not confirmed", code: "email_not_confirmed" } };
      let answer: (value: typeof unconfirmed) => void = () => {};
      auth.signInWithPassword
        .mockResolvedValueOnce(unconfirmed)
        .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      auth.resend.mockResolvedValue({ data: {}, error: null });
      render(<SignInForm auth={auth} />);
      const submit = async () => {
        fireEvent.change(screen.getByLabelText("Email"), { target: { value: "alice@gmail.com" } });
        fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse" } });
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
      };
      await submit();
      expect(auth.resend).toHaveBeenCalledTimes(1);

      // Sign in again a millisecond before the minute ends; Supabase answers just after it.
      act(() => vi.advanceTimersByTime(60_000 - 1));
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back to sign in" })));
      await submit();
      act(() => vi.advanceTimersByTime(2));
      await act(async () => answer(unconfirmed));

      expect(auth.resend).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a rate-limit explanation when the student signs in again within the minute", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockResolvedValue({
      data: {},
      error: { message: "Email not confirmed", code: "email_not_confirmed" },
    });
    auth.resend.mockResolvedValue({ data: {}, error: { message: "rate limit", code: "over_email_send_rate_limit" } });
    render(<SignInForm auth={auth} />);

    await signIn("alice@gmail.com");
    expect(screen.getByRole("alert")).toHaveTextContent(/Too many emails/);
    await userEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
    await userEvent.type(screen.getByLabelText("Password"), "correct horse");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(auth.resend).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(/Too many emails/);
    expect(screen.queryByText(/We asked for a 6-digit code/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "send a new code" })).toBeDisabled();
  });

  it("rests the resend button only for the address it was used for", async () => {
    const auth = fakeAuth();
    const unconfirmed = { data: {}, error: { message: "Email not confirmed", code: "email_not_confirmed" } };
    auth.signInWithPassword.mockResolvedValueOnce(unconfirmed).mockResolvedValueOnce(unconfirmed);
    auth.resend
      .mockResolvedValueOnce({ data: {}, error: null }) // A's code: sent, A rests
      .mockResolvedValueOnce({ data: {}, error: { message: "Error sending", code: "unexpected_failure" } });
    render(<SignInForm auth={auth} />);

    await signIn("alice@gmail.com");
    await userEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
    await userEvent.clear(screen.getByLabelText("Email"));
    await userEvent.clear(screen.getByLabelText("Password"));
    await signIn("bob@gmail.com");

    expect(screen.getByRole("alert")).toHaveTextContent(/send the email/);
    expect(screen.getByRole("button", { name: "send a new code" })).toBeEnabled();
  });

  it("goes back to the sign-in form from the code view", async () => {
    const auth = fakeAuth();
    auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { message: "Email not confirmed", code: "email_not_confirmed" },
    });
    render(<SignInForm auth={auth} />);
    await signIn("alice@gmail.com");

    await userEvent.click(screen.getByRole("button", { name: "Back to sign in" }));

    expect(screen.getByRole("heading", { level: 1, name: "Welcome back." })).toBeInTheDocument();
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

  it("asks for the 6-digit code when Supabase returns no session", async () => {
    const auth = fakeAuth();
    auth.signUp.mockResolvedValueOnce({ data: { session: null, user: { identities: [{}] } }, error: null });
    render(<SignInForm mode="signup" auth={auth} />);

    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByRole("heading", { level: 1, name: "Check your email." })).toBeInTheDocument();
    expect(screen.getByText("alice@gmail.com")).toBeInTheDocument();
    expect(screen.getByText(/6-digit code/)).toBeInTheDocument();
    const input = screen.getByLabelText("Confirmation code");
    expect(input).toHaveAttribute("autocomplete", "one-time-code");
    expect(input).toHaveAttribute("inputmode", "numeric");
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute("href", "/sign-in");
    // Projects that can't customise the email still send Supabase's default link.
    expect(
      screen.getByText(/Got a link instead of a code\? Open it, then come back here and sign in with your password/),
    ).toBeInTheDocument();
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

  it("answers a failed or refused email to a new address like an existing account's sign-up", async () => {
    const screens: string[] = [];
    for (const answer of [
      // An address with an account: Supabase sends nothing and answers like a success.
      {
        data: { session: null, user: null },
        error: { message: "User already registered", code: "user_already_exists" },
      },
      { data: { session: null, user: { identities: [] } }, error: null },
      // A new address whose email failed, was refused or was throttled.
      {
        data: { session: null, user: null },
        error: { message: "Email address not authorized", code: "email_address_not_authorized" },
      },
      {
        data: { session: null, user: null },
        error: { message: "Error sending confirmation email", code: "unexpected_failure" },
      },
      {
        data: { session: null, user: null },
        error: { message: "email rate limit exceeded", code: "over_email_send_rate_limit" },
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
    expect(new Set(screens).size).toBe(1);
    expect(screens[0]).toContain("6-digit code");
    expect(screens[0]).not.toMatch(/role="alert"/);
    // The shared copy claims no delivery: the email may have failed, been refused or throttled.
    expect(screens[0]).not.toMatch(/we sent|we've sent|we emailed/i);
  });

  it("lets the student create the account again from any sign-up code view", async () => {
    const auth = fakeAuth();
    auth.signUp
      .mockResolvedValueOnce({
        data: { session: null, user: null },
        error: { message: "Error sending confirmation email", code: "unexpected_failure" },
      })
      .mockResolvedValueOnce({ data: { session: null, user: { identities: [{}] } }, error: null });
    render(<SignInForm mode="signup" auth={auth} />);
    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    await userEvent.click(screen.getByRole("button", { name: "Try creating your account again" }));
    // Name, email and cohort are kept; the password is asked for again.
    expect(screen.getByLabelText("Name")).toHaveValue("Alice Chen");
    expect(screen.getByLabelText("Email")).toHaveValue("alice@gmail.com");
    await userEvent.type(screen.getByLabelText("Password"), "long enough");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(/Wait a minute/);
    await userEvent.clear(screen.getByLabelText("Email"));
    await userEvent.type(screen.getByLabelText("Email"), "bob@gmail.com");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(auth.signUp).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Confirmation code")).toBeInTheDocument();
  });

  it("shows an error, not the code view, when sign-up gets no answer", async () => {
    const auth = fakeAuth();
    auth.signUp.mockResolvedValueOnce({
      data: { session: null, user: null },
      error: { name: "AuthRetryableFetchError", message: "Failed to fetch", code: undefined },
    });
    render(<SignInForm mode="signup" auth={auth} />);
    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't create your account/);
    expect(screen.queryByLabelText(/code/i)).not.toBeInTheDocument();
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

  it.each(["email_address_invalid", "over_request_rate_limit", "weak_password", "signup_disabled"])(
    "shows identical guidance and cooldown after %s and a successful sign-up",
    async (code) => {
      const screens = [];
      for (const error of [null, { code, message: "Rejected" }]) {
        const auth = fakeAuth();
        auth.signUp.mockResolvedValueOnce({ data: { session: null, user: null }, error });
        const { container, unmount } = render(<SignInForm mode="signup" auth={auth} />);
        await fillSignUp();
        await userEvent.click(screen.getByRole("button", { name: "Create account" }));
        expect(screen.getByRole("button", { name: "send a new code" })).toBeDisabled();
        screens.push(container.innerHTML);
        unmount();
      }
      expect(screens[0]).toEqual(screens[1]);
    },
  );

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

describe("SignInForm: confirmation code", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The code view rests "send a new code" for a minute from the start; this waits it out. */
  function waitOutRest() {
    act(() => vi.advanceTimersByTime(60_000));
  }

  beforeEach(() => {
    replace.mockReset();
    refresh.mockReset();
    window.history.replaceState(null, "", "/sign-in?mode=create");
    vi.unstubAllEnvs();
  });

  async function reachCodeView(auth: ReturnType<typeof fakeAuth>, next?: string) {
    // Fake timers that still run with the clock, so userEvent works and the rest can be skipped.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    auth.signUp.mockResolvedValueOnce({ data: { session: null, user: { identities: [{}] } }, error: null });
    render(<SignInForm mode="signup" next={next} auth={auth} />);
    await fillSignUp();
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    waitOutRest();
  }

  it("lets the original address create an account again after a minute", async () => {
    const auth = fakeAuth();
    await reachCodeView(auth);
    await userEvent.click(screen.getByRole("button", { name: "Try creating your account again" }));
    await userEvent.type(screen.getByLabelText("Password"), "long enough");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(auth.signUp).toHaveBeenCalledTimes(2);
    expect(auth.signUp.mock.calls[1][0].email).toBe("alice@gmail.com");
  });

  it("keeps the submitted code read-only until verification returns", async () => {
    const auth = fakeAuth();
    let expire!: () => void;
    auth.verifyOtp.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          expire = () => resolve({ data: { session: null }, error: { code: "otp_expired", message: "Expired" } });
        }),
    );
    await reachCodeView(auth);
    const input = screen.getByLabelText("Confirmation code");
    await userEvent.type(input, "123456");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await userEvent.type(input, "7");
    expect(input).toHaveValue("123456");
    await act(async () => expire());
    expect(input).toHaveAttribute("aria-invalid", "true");
    await userEvent.clear(input);
    expect(input).toHaveValue("");
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("confirms the account with the code and goes on to next", async () => {
    const auth = fakeAuth();
    await reachCodeView(auth, "/questions");

    await userEvent.type(screen.getByLabelText("Confirmation code"), " 12 34 56");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(auth.verifyOtp).toHaveBeenCalledWith({ email: "alice@gmail.com", token: "123456", type: "signup" });
    expect(replace).toHaveBeenCalledWith("/questions");
    expect(refresh).toHaveBeenCalled();
  });

  it("never goes to another site after confirming", async () => {
    const auth = fakeAuth();
    await reachCodeView(auth, "//evil.example");
    await userEvent.type(screen.getByLabelText("Confirmation code"), "123456");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(replace).toHaveBeenCalledWith("/");
  });

  it("takes a pasted code with spaces in full", async () => {
    const auth = fakeAuth();
    await reachCodeView(auth);

    await userEvent.click(screen.getByLabelText("Confirmation code"));
    await userEvent.paste("123 456");
    expect(screen.getByLabelText("Confirmation code")).toHaveValue("123456");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(auth.verifyOtp).toHaveBeenCalledWith({ email: "alice@gmail.com", token: "123456", type: "signup" });
  });

  it("refuses a pasted code that is too long instead of cutting it short", async () => {
    const auth = fakeAuth();
    await reachCodeView(auth);

    await userEvent.click(screen.getByLabelText("Confirmation code"));
    await userEvent.paste("1234567");
    expect(screen.getByLabelText("Confirmation code")).toHaveValue("1234567");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Enter the 6-digit code from the email.");
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("refuses anything but 6 digits before calling Supabase", async () => {
    const auth = fakeAuth();
    await reachCodeView(auth);

    await userEvent.type(screen.getByLabelText("Confirmation code"), "12a45");
    expect(screen.getByLabelText("Confirmation code")).toHaveValue("12a45");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Enter the 6-digit code from the email.");
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("refuses six digits mixed with letters instead of dropping the letters", async () => {
    const auth = fakeAuth();
    await reachCodeView(auth);

    await userEvent.click(screen.getByLabelText("Confirmation code"));
    await userEvent.paste("123abc456");
    expect(screen.getByLabelText("Confirmation code")).toHaveValue("123abc456");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Enter the 6-digit code from the email.");
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("stays on the code view when Supabase returns neither an error nor a session", async () => {
    const auth = fakeAuth();
    auth.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: null });
    await reachCodeView(auth, "/questions");

    await userEvent.type(screen.getByLabelText("Confirmation code"), "111111");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Something went wrong/);
    expect(replace).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(auth.verifyOtp).toHaveBeenCalledTimes(2);
    expect(replace).toHaveBeenCalledWith("/questions");
  });

  it("explains a wrong or expired code and lets the student try again", async () => {
    const auth = fakeAuth();
    auth.verifyOtp.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "Token has expired or is invalid", code: "otp_expired" },
    });
    await reachCodeView(auth, "/questions");

    await userEvent.type(screen.getByLabelText("Confirmation code"), "111111");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/wrong or has expired/);
    expect(replace).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByLabelText("Confirmation code"));
    await userEvent.type(screen.getByLabelText("Confirmation code"), "222222");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(replace).toHaveBeenCalledWith("/questions");
  });

  it.each([
    { name: "AuthRetryableFetchError", message: "Failed to fetch" },
    { code: "unexpected_failure", message: "Database error" },
  ])("keeps the code for retry after verification fails with $message", async (error) => {
    const auth = fakeAuth();
    auth.verifyOtp.mockResolvedValueOnce({
      data: { session: null },
      error,
    });
    await reachCodeView(auth, "/questions");

    await userEvent.type(screen.getByLabelText("Confirmation code"), "123456");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Something went wrong/);
    expect(screen.getByRole("alert")).not.toHaveTextContent(/wrong or has expired/);

    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(auth.verifyOtp).toHaveBeenLastCalledWith({ email: "alice@gmail.com", token: "123456", type: "signup" });
    expect(replace).toHaveBeenCalledWith("/questions");
  });

  it("explains too many attempts and a failed request", async () => {
    const auth = fakeAuth();
    auth.verifyOtp
      .mockResolvedValueOnce({
        data: { session: null },
        error: { message: "rate limit", code: "over_request_rate_limit" },
      })
      .mockRejectedValueOnce(new Error("offline"));
    await reachCodeView(auth);

    await userEvent.type(screen.getByLabelText("Confirmation code"), "111111");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Too many attempts/);

    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Something went wrong/);
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
  });

  it("sends a new code on request", async () => {
    const auth = fakeAuth();
    await reachCodeView(auth);

    await userEvent.click(screen.getByRole("button", { name: "send a new code" }));

    expect(auth.resend).toHaveBeenCalledWith({
      type: "signup",
      email: "alice@gmail.com",
      options: { emailRedirectTo: "http://localhost:3000/auth/callback?next=%2F" },
    });
    expect(screen.getByRole("status")).toHaveTextContent("We asked for a new code");
    // No delivery claim or promise: Supabase may have throttled or skipped the send.
    expect(screen.getByRole("status")).toHaveTextContent(
      "We asked for a new code for this address. Asking can replace the earlier code, so use the code in the newest email you get. You can ask again in a minute.",
    );
    expect(screen.getByRole("status")).not.toHaveTextContent(/we sent|arrives within|will arrive/i);
  });

  it("rests the resend button for a minute from sign-up and after every request, whatever the answer", async () => {
    for (const answer of [
      { data: {}, error: null },
      { data: {}, error: { message: "rate limit", code: "over_email_send_rate_limit" } },
    ]) {
      // Time moves only when the test moves it.
      vi.useFakeTimers();
      const auth = fakeAuth();
      auth.resend.mockResolvedValue(answer);
      auth.signUp.mockResolvedValueOnce({ data: { session: null, user: { identities: [{}] } }, error: null });
      const { unmount } = render(<SignInForm mode="signup" auth={auth} />);
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Alice Chen" } });
      fireEvent.change(screen.getByLabelText("Email"), { target: { value: "alice@gmail.com" } });
      fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long enough" } });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create account" })));

      // Sign-up itself just asked for an email, so the button starts resting.
      const resend = screen.getByRole("button", { name: "send a new code" });
      expect(resend).toBeDisabled();
      act(() => vi.advanceTimersByTime(60_000 - 1));
      expect(resend).toBeDisabled();
      act(() => vi.advanceTimersByTime(1));
      expect(resend).toBeEnabled();

      await act(async () => fireEvent.click(resend));
      expect(resend).toBeDisabled();
      await act(async () => fireEvent.click(resend));
      expect(auth.resend).toHaveBeenCalledTimes(1);

      // Exactly one minute: still resting a millisecond before, available at 60 s.
      act(() => vi.advanceTimersByTime(60_000 - 1));
      expect(resend).toBeDisabled();
      act(() => vi.advanceTimersByTime(1));
      expect(resend).toBeEnabled();
      unmount();
      vi.useRealTimers();
    }
  });

  it("answers every resend the same way after sign-up, so it can't reveal an account", async () => {
    const screens: string[] = [];
    for (const answer of [
      { data: {}, error: null },
      { data: {}, error: { message: "rate limit", code: "over_email_send_rate_limit" } },
      { data: {}, error: { message: "Error sending confirmation email", code: "unexpected_failure" } },
      { data: {}, error: { message: "For security purposes…", code: "over_request_rate_limit" } },
      { data: {}, error: { message: "User already confirmed", code: "unexpected" } },
    ]) {
      vi.useFakeTimers();
      const auth = fakeAuth();
      auth.resend.mockResolvedValueOnce(answer);
      const { container, unmount } = render(<SignInForm mode="signup" auth={auth} />);
      auth.signUp.mockResolvedValueOnce({ data: { session: null, user: { identities: [{}] } }, error: null });
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Alice Chen" } });
      fireEvent.change(screen.getByLabelText("Email"), { target: { value: "alice@gmail.com" } });
      fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long enough" } });
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create account" })));
      waitOutRest();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "send a new code" })));
      screens.push(container.innerHTML);
      unmount();
      vi.useRealTimers();
    }
    expect(new Set(screens).size).toBe(1);
    expect(screens[0]).toContain("We asked for a new code");
  });

  it("treats a returned network error as no answer: an error, and resend stays available", async () => {
    const auth = fakeAuth();
    auth.resend
      .mockResolvedValueOnce({
        data: {},
        error: { name: "AuthRetryableFetchError", message: "Failed to fetch", code: undefined },
      })
      .mockResolvedValueOnce({ data: {}, error: null });
    await reachCodeView(auth);

    await userEvent.click(screen.getByRole("button", { name: "send a new code" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Something went wrong/);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    const resend = screen.getByRole("button", { name: "send a new code" });
    expect(resend).toBeEnabled();
    await userEvent.click(resend);
    expect(auth.resend).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status")).toHaveTextContent("We asked for a new code");
  });

  it("unlocks the same code after stalled verification and ignores a late response", async () => {
    const auth = fakeAuth();
    const sdk = createClient("https://example.org", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: supabaseFetch },
    });
    let answer!: (response: Response) => void;
    const transport = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    vi.stubGlobal("fetch", transport);
    try {
      auth.verifyOtp.mockImplementationOnce((args) => sdk.auth.verifyOtp(args));
      await reachCodeView(auth);
      const input = screen.getByLabelText("Confirmation code");
      await userEvent.type(input, "123456");
      await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(transport.mock.lastCall?.[1].signal.aborted).toBe(true);
      expect(screen.getByRole("alert")).toHaveTextContent(/try again/i);
      expect(input).toHaveValue("123456");
      expect(input).not.toHaveAttribute("readonly");
      expect(screen.getByRole("button", { name: "send a new code" })).toBeEnabled();
      await act(async () => answer(Response.json({ error_code: "otp_expired" }, { status: 403 })));
      expect(input).not.toHaveAttribute("aria-invalid");
      await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
      expect(auth.verifyOtp.mock.calls[1]).toEqual(auth.verifyOtp.mock.calls[0]);
      expect(replace).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("preserves rejected code validity across a failed resend", async () => {
    const auth = fakeAuth();
    auth.verifyOtp.mockResolvedValueOnce({
      data: { session: null },
      error: { code: "otp_expired", message: "Expired" },
    });
    auth.resend.mockRejectedValueOnce(new Error("offline"));
    await reachCodeView(auth);
    const input = screen.getByLabelText("Confirmation code");
    await userEvent.type(input, "123456");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await userEvent.click(screen.getByRole("button", { name: "send a new code" }));
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(/wrong or has expired/);
    expect(screen.getByText(/newest code/)).toBeInTheDocument();
    await userEvent.clear(input);
    expect(screen.getByRole("alert")).toHaveTextContent(/newest code/);
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("labels a pending resend and keeps delivery errors off the code field", async () => {
    const auth = fakeAuth();
    let fail!: (error: Error) => void;
    auth.resend.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    await reachCodeView(auth);
    await userEvent.click(screen.getByRole("button", { name: "send a new code" }));
    expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    await act(async () => fail(new Error("offline")));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByLabelText("Confirmation code")).not.toHaveAttribute("aria-invalid");
  });

  it("explains a resend request that never got an answer", async () => {
    const auth = fakeAuth();
    auth.resend.mockRejectedValueOnce(new Error("offline"));
    await reachCodeView(auth);

    await userEvent.click(screen.getByRole("button", { name: "send a new code" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/Something went wrong/);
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

  it("sends the address with its domain as punycode", async () => {
    const auth = await openForgot();
    await userEvent.type(screen.getByLabelText("Email"), "Anna@Bücher.de");
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("anna@xn--bcher-kva.de", expect.anything());
  });

  it("acknowledges success and account-dependent errors identically", async () => {
    const screens: string[] = [];
    for (const error of [
      null,
      { message: "x", code: "over_email_send_rate_limit", name: "AuthApiError", status: 429 },
      // Supabase answers 500 when it can't send to a known address, and 200 for an unknown one.
      { message: "Error sending recovery email", name: "AuthApiError", status: 500 },
      // A stalled mail relay can time out or drop only the request for a known address.
      { message: "Bad Gateway", name: "AuthRetryableFetchError", status: 502 },
      { message: "Gateway Timeout", name: "AuthRetryableFetchError", status: 504 },
    ]) {
      const auth = fakeAuth();
      auth.resetPasswordForEmail.mockResolvedValueOnce({ error });
      const { container, unmount } = render(<SignInForm auth={auth} />);
      await userEvent.click(screen.getByRole("button", { name: "Forgot your password?" }));
      await userEvent.type(screen.getByLabelText("Email"), "a@gmail.com");
      await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));
      screens.push(container.innerHTML);
      unmount();
    }
    expect(screens).toHaveLength(5);
    for (const screen of screens) expect(screen).toBe(screens[0]);
  });

  it.each([
    ["a network failure", { message: "Failed to fetch", name: "AuthRetryableFetchError", status: 0 }],
    ["a 503", { message: "Service Unavailable", name: "AuthRetryableFetchError", status: 503 }],
  ])("asks to try again after %s, which doesn't depend on the address", async (_case, error) => {
    const auth = await openForgot();
    auth.resetPasswordForEmail.mockResolvedValueOnce({ error });
    await userEvent.type(screen.getByLabelText("Email"), "a@gmail.com");
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/Something went wrong/);
    expect(screen.getByRole("heading", { level: 1, name: "Reset your password." })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send reset link" })).toBeEnabled();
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
