// The sign-in screen's Google state: whether to offer it (the server's answer, through Rust) and where a sign-in is.
// Rust holds the flow, the code and every token; this only knows waiting, failed and the fixed words Rust answered.

import type { AccountCreated, AccountSummary, Failure } from "./ipc.ts";

export type GooglePhase = "idle" | "waiting" | "failed";

export interface SignInState {
  /** Offer Continue with Google: only when the server said Google is on. */
  google: boolean;
  phase: GooglePhase;
  /** Rust's fixed sentence for the last failure. */
  failure: string | null;
}

export interface SignInPorts {
  signInOptions(): Promise<{ google: boolean }>;
  signInWithGoogle(): Promise<AccountSummary>;
  cancelSignIn(): Promise<void>;
}

export const initialSignIn: SignInState = { google: false, phase: "idle", failure: null };

// Only Rust's failures (a fixed word and its sentence) are shown; anything else is a plain sentence.
const isFailure = (error: unknown): error is Failure =>
  !!error && typeof error === "object" && typeof (error as Failure).reason === "string" && typeof (error as Failure).message === "string";
const messageOf = (error: unknown) => (isFailure(error) ? error.message : "Something went wrong.");
const reasonOf = (error: unknown) => (isFailure(error) ? error.reason : undefined);

export function createSignIn(ports: SignInPorts, signedIn: (summary: AccountSummary) => void) {
  let state = initialSignIn;
  const listeners = new Set<() => void>();
  const set = (change: Partial<SignInState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  // A newer press (or Cancel) makes an older answer stale.
  let attempt = 0;

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** Asks once whether to offer Google; any failure leaves it off. */
    async loadOptions() {
      try {
        const options = await ports.signInOptions();
        set({ google: options?.google === true });
      } catch {
        set({ google: false });
      }
    },

    async google() {
      if (!state.google || state.phase === "waiting") return;
      const mine = ++attempt;
      set({ phase: "waiting", failure: null });
      try {
        const summary = await ports.signInWithGoogle();
        if (mine !== attempt) return;
        set({ phase: "idle" });
        signedIn(summary);
      } catch (error) {
        if (mine !== attempt) return;
        // Cancel is the person's own choice: back to the screen, no error.
        if (reasonOf(error) === "cancelled") set({ phase: "idle", failure: null });
        else set({ phase: "failed", failure: messageOf(error) });
      }
    },

    async cancel() {
      if (state.phase !== "waiting") return;
      attempt++;
      set({ phase: "idle", failure: null });
      await ports.cancelSignIn().catch(() => undefined);
    },

    /** The email form starts: Google's failure sentence goes. */
    clearFailure() {
      if (state.phase === "failed") set({ phase: "idle", failure: null });
    },
  };
}

export type SignInStore = ReturnType<typeof createSignIn>;

// MARK: Sign in or create an account

/** The card's two ways in: Sign in, or Create account. Google is the same button in both: a first Google sign-in
 *  makes the account. */
export type AccountMode = "signIn" | "create";

/** A refusal said under the form, with the fields it's about marked (aria-invalid). */
export interface FormRefusal {
  reason: string;
  message: string;
  email: boolean;
  password: boolean;
}

/** Auth's minimum (the website asks for the same), and what bcrypt reads; Rust checks both again (auth.rs). */
export const MIN_PASSWORD_CHARS = 8;
export const MAX_PASSWORD_BYTES = 72;

/** The same shape Rust accepts (auth.rs `valid_email`): one @ with something on each side, no spaces. */
export function looksLikeEmail(email: string): boolean {
  const address = email.trim();
  const parts = address.split("@");
  return address.length >= 3 && address.length <= 254 && !/[\s\p{Cc}]/u.test(address) && parts.length === 2 && parts.every((part) => part !== "");
}

/** Which fields a refusal is about. A wrong password marks both (the pair didn't match). */
export function refusalFields(reason: string): { email: boolean; password: boolean } {
  switch (reason) {
    case "invalidCredentials":
      return { email: true, password: true };
    case "invalidEmail":
    case "accountExists":
      return { email: true, password: false };
    case "passwordTooShort":
    case "passwordTooLong":
    case "weakPassword":
      return { email: false, password: true };
    default:
      return { email: false, password: false };
  }
}

/** Rust's sentences for the same refusals, said here at once (the form checks before it asks). */
const LOCAL: Record<string, string> = {
  invalidEmail: "Enter a valid email address.",
  passwordTooShort: `Use at least ${MIN_PASSWORD_CHARS} characters.`,
  passwordTooLong: "That password is too long.",
};

export function formRefusal(reason: string, message: string): FormRefusal {
  return { reason, message, ...refusalFields(reason) };
}

/** What's wrong with a new account's email and password before anything leaves, or null. */
export function newAccountRefusal(email: string, password: string): FormRefusal | null {
  const reason = !looksLikeEmail(email)
    ? "invalidEmail"
    : [...password].length < MIN_PASSWORD_CHARS
      ? "passwordTooShort"
      : new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES
        ? "passwordTooLong"
        : null;
  return reason ? formRefusal(reason, LOCAL[reason]!) : null;
}

export type CreateResult =
  | { kind: "confirm"; email: string }
  | { kind: "signedIn"; account: AccountSummary }
  | { kind: "refused"; refusal: FormRefusal };

/** Create account: the local checks, then Rust. Only Rust's fixed words are shown; the email to check is the one
 *  typed here (Rust never echoes it). */
export async function createAccount(
  create: (email: string, password: string) => Promise<AccountCreated>,
  email: string,
  password: string,
): Promise<CreateResult> {
  const refused = newAccountRefusal(email, password);
  if (refused) return { kind: "refused", refusal: refused };
  const address = email.trim();
  try {
    const answer = await create(address, password);
    if (answer?.outcome === "confirmEmail") return { kind: "confirm", email: address };
    if (answer?.outcome === "signedIn" && answer.account?.signedIn) return { kind: "signedIn", account: answer.account };
    return { kind: "refused", refusal: formRefusal("", "Something went wrong.") };
  } catch (error) {
    return { kind: "refused", refusal: formRefusal(reasonOf(error) ?? "", messageOf(error)) };
  }
}
