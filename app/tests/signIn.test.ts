import assert from "node:assert/strict";
import { test } from "node:test";

import type { AccountCreated, AccountSummary } from "../src/ipc.ts";
import {
  createAccount,
  createSignIn,
  initialSignIn,
  looksLikeEmail,
  MAX_PASSWORD_BYTES,
  MIN_PASSWORD_CHARS,
  newAccountRefusal,
  refusalFields,
  type SignInPorts,
} from "../src/signInStore.ts";

const ada: AccountSummary = { signedIn: true, userId: "aaaa0000-aaaa-4aaa-8aaa-000000000001", email: "ada@example.test" };

/** Ports whose Google sign-in waits until the test settles it. */
function ports(google: boolean | Error = true) {
  const calls = { withGoogle: 0, cancel: 0 };
  let settle: { resolve(summary: AccountSummary): void; reject(error: unknown): void } | null = null;
  const fake: SignInPorts = {
    signInOptions: async () => {
      if (google instanceof Error) throw google;
      return { google };
    },
    signInWithGoogle: () => {
      calls.withGoogle++;
      return new Promise((resolve, reject) => (settle = { resolve, reject }));
    },
    cancelSignIn: async () => {
      calls.cancel++;
      settle?.reject({ reason: "cancelled", message: "Sign-in with Google was cancelled." });
    },
  };
  return { fake, calls, settle: () => settle! };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("Google is offered only when the server says it's on", async () => {
  for (const [answer, offered] of [[true, true], [false, false], [new Error("offline"), false]] as const) {
    const { fake, calls } = ports(answer);
    const signIn = createSignIn(fake, () => assert.fail("no sign-in"));
    assert.deepEqual(signIn.get(), initialSignIn);
    await signIn.loadOptions();
    assert.equal(signIn.get().google, offered);
    // Without the option, pressing does nothing.
    if (!offered) {
      await signIn.google();
      assert.equal(calls.withGoogle, 0);
      assert.equal(signIn.get().phase, "idle");
    }
  }
});

test("a sign-in waits for the browser, then hands the summary to the app", async () => {
  const { fake, calls, settle } = ports();
  const signedIn: AccountSummary[] = [];
  const signIn = createSignIn(fake, (summary) => signedIn.push(summary));
  await signIn.loadOptions();
  let changes = 0;
  signIn.subscribe(() => changes++);
  const pressed = signIn.google();
  assert.equal(signIn.get().phase, "waiting");
  // A second press while waiting doesn't start another flow.
  await signIn.google();
  assert.equal(calls.withGoogle, 1);
  settle().resolve(ada);
  await pressed;
  assert.equal(signIn.get().phase, "idle");
  assert.equal(signIn.get().failure, null);
  assert.deepEqual(signedIn, [ada]);
  assert.ok(changes >= 2);
});

test("a failure shows Rust's fixed sentence, and the email form clears it", async () => {
  const { fake, settle } = ports();
  const signIn = createSignIn(fake, () => assert.fail("no sign-in"));
  await signIn.loadOptions();
  const pressed = signIn.google();
  settle().reject({ reason: "googleDenied", message: "Google sign-in was cancelled or wasn't allowed. Try again, or sign in with your email." });
  await pressed;
  assert.equal(signIn.get().phase, "failed");
  assert.equal(signIn.get().failure, "Google sign-in was cancelled or wasn't allowed. Try again, or sign in with your email.");
  signIn.clearFailure();
  assert.equal(signIn.get().phase, "idle");
  assert.equal(signIn.get().failure, null);

  // Something that isn't a failure from Rust shows a plain sentence.
  const second = signIn.google();
  settle().reject(new Error("raw text that must not show"));
  await second;
  assert.equal(signIn.get().failure, "Something went wrong.");
});

test("Cancel goes back to the screen with no error and asks Rust to end the flow", async () => {
  const { fake, calls } = ports();
  const signIn = createSignIn(fake, () => assert.fail("no sign-in"));
  await signIn.loadOptions();
  const pressed = signIn.google();
  await signIn.cancel();
  await pressed;
  await tick();
  assert.equal(calls.cancel, 1);
  assert.equal(signIn.get().phase, "idle");
  assert.equal(signIn.get().failure, null);
  // Cancel with nothing waiting asks nothing.
  await signIn.cancel();
  assert.equal(calls.cancel, 1);
});

test("an answer to a sign-in that was cancelled is ignored", async () => {
  const { fake, settle } = ports();
  const signedIn: AccountSummary[] = [];
  const signIn = createSignIn({ ...fake, cancelSignIn: async () => undefined }, (summary) => signedIn.push(summary));
  await signIn.loadOptions();
  const first = signIn.google();
  const stale = settle();
  await signIn.cancel();
  stale.resolve(ada);
  await first;
  assert.deepEqual(signedIn, []);
  assert.equal(signIn.get().phase, "idle");
  // A late Rust "cancelled" for a cancelled flow doesn't touch a new one either.
  const second = signIn.google();
  assert.equal(signIn.get().phase, "waiting");
  settle().resolve(ada);
  await second;
  assert.deepEqual(signedIn, [ada]);
});

// MARK: Create account

test("a new account's email and password are checked as Rust and Auth check them, before anything is asked", () => {
  assert.equal(MIN_PASSWORD_CHARS, 8);
  assert.equal(MAX_PASSWORD_BYTES, 72);
  for (const email of ["ada@example.test", "  ada@example.test ", "a@b"]) assert.equal(looksLikeEmail(email), true, email);
  for (const email of ["", "ada", "@example.test", "ada@", "a@b@c", "ada lovelace@example.test", "ada\u0000@example.test"]) {
    assert.equal(looksLikeEmail(email), false, email);
  }
  assert.equal(newAccountRefusal("ada@example.test", "12345678"), null);
  assert.equal(newAccountRefusal("ada@example.test", "x".repeat(72)), null);
  // Characters, not bytes, as the website's field counts them; bytes for bcrypt's limit.
  assert.equal(newAccountRefusal("ada@example.test", "éééééééé"), null);
  assert.deepEqual(newAccountRefusal("ada", "correct horse"), {
    reason: "invalidEmail", message: "Enter a valid email address.", email: true, password: false,
  });
  assert.deepEqual(newAccountRefusal("ada@example.test", "1234567"), {
    reason: "passwordTooShort", message: "Use at least 8 characters.", email: false, password: true,
  });
  assert.equal(newAccountRefusal("ada@example.test", "ééééééé")?.reason, "passwordTooShort");
  assert.equal(newAccountRefusal("ada@example.test", "x".repeat(73))?.reason, "passwordTooLong");
  assert.equal(newAccountRefusal("ada@example.test", "é".repeat(37))?.reason, "passwordTooLong");
  // The email is checked first: one sentence at a time, about the first field.
  assert.equal(newAccountRefusal("", "")?.reason, "invalidEmail");
});

test("each refusal marks the fields it is about", () => {
  assert.deepEqual(refusalFields("invalidCredentials"), { email: true, password: true });
  for (const reason of ["invalidEmail", "accountExists"]) assert.deepEqual(refusalFields(reason), { email: true, password: false });
  for (const reason of ["passwordTooShort", "passwordTooLong", "weakPassword"]) assert.deepEqual(refusalFields(reason), { email: false, password: true });
  for (const reason of ["offline", "rateLimited", "emailRateLimited", "signUpClosed", "server", ""]) {
    assert.deepEqual(refusalFields(reason), { email: false, password: false });
  }
});

test("Create account says to check the email typed here, or signs in, or shows Rust's fixed sentence", async () => {
  const sent: [string, string][] = [];
  const answering = (answer: AccountCreated | { reason: string; message: string }, fails = false) => async (email: string, password: string) => {
    sent.push([email, password]);
    if (fails) throw answer;
    return answer as AccountCreated;
  };
  assert.deepEqual(await createAccount(answering({ outcome: "confirmEmail" }), "  grace@example.test ", "compiler-1952"), {
    kind: "confirm", email: "grace@example.test",
  });
  assert.deepEqual(sent.at(-1), ["grace@example.test", "compiler-1952"]);
  const grace: AccountSummary = { signedIn: true, userId: "u2", email: "grace@example.test" };
  assert.deepEqual(await createAccount(answering({ outcome: "signedIn", account: grace }), "grace@example.test", "compiler-1952"), {
    kind: "signedIn", account: grace,
  });
  const exists = await createAccount(
    answering({ reason: "accountExists", message: "There's already an account with this email. Sign in instead." }, true),
    "ada@example.test", "compiler-1952",
  );
  assert.deepEqual(exists, {
    kind: "refused",
    refusal: { reason: "accountExists", message: "There's already an account with this email. Sign in instead.", email: true, password: false },
  });
  // Anything that isn't Rust's own failure is a plain sentence, never its text.
  const odd = await createAccount(async () => { throw new Error("raw server text ada@example.test"); }, "ada@example.test", "compiler-1952");
  assert.equal(odd.kind === "refused" && odd.refusal.message, "Something went wrong.");
  const unknown = await createAccount(async () => ({ outcome: "whatever" }) as unknown as AccountCreated, "ada@example.test", "compiler-1952");
  assert.equal(unknown.kind, "refused");
  // A refusal the form can say itself never reaches Rust.
  const before = sent.length;
  assert.equal((await createAccount(answering({ outcome: "confirmEmail" }), "ada@example.test", "short")).kind, "refused");
  assert.equal(sent.length, before);
});
