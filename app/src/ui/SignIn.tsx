import { Button, FIELD, OBJECT, Segmented, type Segment } from "@vixentio/ui";
import { CircleAlert, Eye, EyeOff, MailCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";

import googleDark2x from "../assets/google/google-sign-in-dark@2x.png";
import googleDark3x from "../assets/google/google-sign-in-dark@3x.png";
import googleLight2x from "../assets/google/google-sign-in-light@2x.png";
import googleLight3x from "../assets/google/google-sign-in-light@3x.png";
import { account, type Failure } from "../ipc.ts";
import { createAccount, createSignIn, formRefusal, MIN_PASSWORD_CHARS, type AccountMode, type FormRefusal } from "../signInStore.ts";
import { THIS_HOST } from "../model/words.ts";
import { Brand } from "./Brand.tsx";
import { signInFailure } from "./firstRun.ts";
import { useStore } from "./useStore.ts";

// The app's field (FIELD), at this screen's 36 px, on the card's raised surface.
const field = `${FIELD} h-9! w-full px-3! aria-invalid:border-danger`;

/** Google's own pre-approved sign-in button artwork, light and dark, at its own proportions (188 by 44); never a drawn
 *  logo. Shown at the height of this screen's Sign in button. */
function GoogleArtwork() {
  const image = "h-9 w-auto select-none";
  return (
    <>
      <img className={`${image} dark:hidden`} src={googleLight2x} srcSet={`${googleLight2x} 2x, ${googleLight3x} 3x`} alt="" draggable={false} />
      <img className={`${image} hidden dark:block`} src={googleDark2x} srcSet={`${googleDark2x} 2x, ${googleDark3x} 3x`} alt="" draggable={false} />
    </>
  );
}

/** Sign in, or create an account, with Google in the browser or with an email and password: the same Vixentio
 *  accounts as the website, so one made here works there and the other way round. A new account confirms its email
 *  first (Auth sends the link); Forgot password? opens the website, which sends the reset link. Vix Code works without
 *  an account too: local agents need none. A refusal shows under the fields, above the action, with the fields it's
 *  about marked; a wrong password is selected, so typing again replaces it. */
export function SignIn() {
  const [, store] = useStore();
  const [mode, setMode] = useState<AccountMode>("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<FormRefusal | null>(null);
  /** The address a new account's confirmation went to, while the card says to check it. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const emailField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const signIn = useMemo(() => createSignIn(account, (summary) => store.signedIn(summary)), [store]);
  const google = useSyncExternalStore(signIn.subscribe, signIn.get);
  const waiting = google.phase === "waiting";
  const creating = mode === "create";

  useEffect(() => {
    void signIn.loadOptions();
  }, [signIn]);

  function choose(next: AccountMode) {
    if (busy || next === mode) return;
    setMode(next);
    setPassword("");
    setFailure(null);
    setConfirming(null);
    signIn.clearFailure();
  }

  function refuse(refusal: FormRefusal) {
    setFailure(refusal);
    const field = refusal.password ? passwordField : refusal.email ? emailField : null;
    if (field) requestAnimationFrame(() => (refusal.reason === "invalidCredentials" ? field.current?.select() : field.current?.focus()));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || waiting) return;
    setBusy(true);
    setFailure(null);
    signIn.clearFailure();
    try {
      if (creating) {
        const result = await createAccount(account.create, email, password);
        if (result.kind === "refused") return refuse(result.refusal);
        setPassword("");
        if (result.kind === "signedIn") store.signedIn(result.account);
        else setConfirming(result.email);
        return;
      }
      const summary = await account.signInWithPassword(email, password);
      setPassword("");
      store.signedIn(summary);
    } catch (error) {
      const refused = error as Partial<Failure>;
      refuse(formRefusal(typeof refused.reason === "string" ? refused.reason : "", signInFailure(error)));
    } finally {
      setBusy(false);
    }
  }

  async function forgotPassword() {
    setFailure(null);
    try {
      await account.openPasswordReset();
    } catch (error) {
      setFailure(formRefusal("", signInFailure(error)));
    }
  }

  /** From "check your email" back to signing in with the same address. */
  function backToSignIn() {
    setMode("signIn");
    setConfirming(null);
    requestAnimationFrame(() => passwordField.current?.focus());
  }

  const ready = !!email.trim() && !!password;

  return (
    <div className="flex h-full flex-col overflow-auto bg-surface-content py-10" data-tauri-drag-region>
      <div className="m-auto w-[380px]">
        <h1 className="sr-only">{creating ? "Create a Vixentio account" : "Sign in to Vix Code"}</h1>
        <div className="px-1"><Brand tagline /></div>

        {/* One object on the work area: Sign in or Create account, Google or the email and password, and the one
            primary action. */}
        <div className={`${OBJECT} mt-7 p-6`}>
          <Segmented<AccountMode> label="Sign in or create an account" value={mode} onChange={choose}
            options={MODES} className="flex w-full [&>button]:flex-1 [&>button]:justify-center" />

          {confirming !== null ? (
            <div className="mt-6 flex flex-col">
              <div role="status">
                <MailCheck aria-hidden size={20} className="text-fg-secondary" />
                <p className="mt-3 text-fg">Check <span className="font-medium break-all">{confirming}</span> to confirm your account, then sign in here.</p>
                <p className="mt-1.5 text-xs leading-[18px] text-fg-tertiary">The link opens vixentio.ai. Nothing after a few minutes? Look in spam.</p>
              </div>
              <Button variant="primary" className="mt-5 h-9!" onClick={backToSignIn} autoFocus>Sign in</Button>
            </div>
          ) : (
            <>
              {google.google && (
                <div className="mt-5 flex flex-col gap-3">
                  {waiting ? (
                    <div className="flex h-9 items-center justify-between gap-3" role="status" aria-live="polite">
                      <span className="text-fg-secondary">Finish signing in in your browser.</span>
                      <Button onClick={() => void signIn.cancel()}>Cancel</Button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-google-sign-in
                      className="self-start rounded-control focus-visible:outline-offset-2 disabled:opacity-50"
                      aria-label="Sign in with Google"
                      disabled={busy}
                      onClick={() => void signIn.google()}
                    >
                      <GoogleArtwork />
                    </button>
                  )}
                  {google.failure && <Refusal>{google.failure}</Refusal>}
                </div>
              )}

              {google.google && (
                <div className="mt-5 flex items-center gap-3 text-xs text-fg-tertiary" aria-hidden>
                  <span className="h-px flex-1 bg-hairline" />or with your email<span className="h-px flex-1 bg-hairline" />
                </div>
              )}

              <form className={`${google.google ? "mt-4" : "mt-5"} flex flex-col`} onSubmit={(event) => void submit(event)} noValidate>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs text-fg-secondary">Email</span>
                  <input ref={emailField} className={field} type="email" name="email" autoComplete={creating ? "email" : "username"} inputMode="email" spellCheck={false}
                    autoCapitalize="none" autoCorrect="off" value={email} aria-invalid={failure?.email || undefined}
                    aria-describedby={failure?.email ? "sign-in-failure" : undefined}
                    onChange={(e) => { setEmail(e.target.value); setFailure(null); }} autoFocus />
                </label>
                {/* A grid, so Forgot password? sits beside the label but comes after the field (and its eye) when
                    tabbing: email, password, then the way out. */}
                <div className="mt-4 grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-1.5">
                  <label htmlFor="sign-in-password" className="col-start-1 row-start-1 text-xs text-fg-secondary">Password</label>
                  {/* Paste and password managers work as in any field; the eye shows what was typed, for this field only. */}
                  <div className="relative col-span-2 row-start-2">
                    <input id="sign-in-password" ref={passwordField} className={`${field} pr-9!`} type={shown ? "text" : "password"} name="password"
                      autoComplete={creating ? "new-password" : "current-password"} spellCheck={false} autoCapitalize="none" autoCorrect="off" value={password}
                      aria-invalid={failure?.password || undefined}
                      aria-describedby={failure ? "sign-in-failure" : creating ? "sign-in-password-rule" : undefined}
                      onChange={(e) => { setPassword(e.target.value); setFailure(null); }} />
                    {/* A toggle keeps one name; aria-pressed says whether the password shows. */}
                    <button type="button" aria-pressed={shown} aria-label="Show password" title="Show password"
                      onClick={() => setShown((now) => !now)}
                      className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg">
                      {shown ? <EyeOff aria-hidden size={14} /> : <Eye aria-hidden size={14} />}
                    </button>
                  </div>
                  {/* The website sends the reset email; Vix Code has no reset of its own. */}
                  {!creating && (
                    <button type="button" onClick={() => void forgotPassword()} title="Opens vixentio.ai, which sends a reset link"
                      className="col-start-2 row-start-1 rounded-control text-xs text-fg-secondary hover:text-fg hover:underline">
                      Forgot password?
                    </button>
                  )}
                  {/* The rule, until a refusal about the password says it in its place. */}
                  {creating && !failure?.password && <p id="sign-in-password-rule" className="col-span-2 row-start-3 text-xs text-fg-tertiary">At least {MIN_PASSWORD_CHARS} characters.</p>}
                </div>
                {failure && <Refusal id="sign-in-failure">{failure.message}</Refusal>}
                <Button variant="primary" type="submit" className="mt-5 h-9!" disabled={busy || waiting || !ready}>
                  {creating ? (busy ? "Creating account…" : "Create account") : busy ? "Signing in…" : "Sign in"}
                </Button>
              </form>
            </>
          )}
          <p className="mt-3 text-xs leading-[18px] text-fg-tertiary">One Vixentio account, here and on vixentio.ai: for your teams, cloud runs, Bots and review.</p>
        </div>

        {/* The quiet way on: no account. */}
        <div className="mt-5 flex flex-col items-center gap-1 text-center">
          <Button variant="plain" onClick={() => store.useLocally()}>Use without an account</Button>
          <p className="text-xs leading-[18px] text-balance text-fg-tertiary">Agents on {THIS_HOST.inSentence} work the same without one. You can sign in later from the Vix Code menu.</p>
        </div>
      </div>
    </div>
  );
}

const MODES = [
  { value: "signIn", label: "Sign in" },
  { value: "create", label: "Create account" },
] as const satisfies readonly Segment<AccountMode>[];

/** A refusal, said once, beside what it's about. */
function Refusal({ id, children }: { id?: string; children: string }) {
  return (
    <p id={id} role="alert" className="mt-3 flex items-start gap-2 text-danger">
      <CircleAlert aria-hidden size={14} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
