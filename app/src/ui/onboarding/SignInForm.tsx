import { ArrowLeft, Check, CircleAlert, Eye, EyeOff, MailCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import googleDark2x from "../../assets/google/google-sign-in-dark@2x.png";
import googleDark3x from "../../assets/google/google-sign-in-dark@3x.png";
import googleLight2x from "../../assets/google/google-sign-in-light@2x.png";
import googleLight3x from "../../assets/google/google-sign-in-light@3x.png";
import { formRefusal, MIN_PASSWORD_CHARS, type FormRefusal } from "../../signInStore.ts";
import { ALL_ON, Cube } from "./Cube.tsx";

export type SignInAnswer = { kind: "signedIn"; email: string } | { kind: "confirm"; email: string } | { kind: "refused"; refusal: FormRefusal } | { kind: "cancelled" };

/** What the page asks of whoever shows it: the app's account calls, or a preview's own answers. */
export interface SignInPorts {
  password: (email: string, password: string) => Promise<SignInAnswer>;
  create: (email: string, password: string) => Promise<SignInAnswer>;
  /** The server said Google is on. */
  googleOffered: boolean;
  google: () => Promise<SignInAnswer>;
  cancelGoogle: () => void;
  /** Opens the website's reset page; answers what went wrong, or null. */
  forgot: () => Promise<string | null>;
}

/** Sign in or create an account, on the mark. Labels stay above the fields; a refusal shows under them, once. */
export function SignInForm({ ports, onSignedIn, onLocal }: { ports: SignInPorts; onSignedIn: (email: string) => void; onLocal: () => void }) {
  const [creating, setCreating] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState<"form" | "google" | null>(null);
  const [refused, setRefused] = useState<FormRefusal | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const emailField = useRef<HTMLInputElement>(null), passwordField = useRef<HTMLInputElement>(null);
  useEffect(() => { emailField.current?.focus({ preventScroll: true }); return () => clearTimeout(timer.current); }, []);

  async function take(which: "form" | "google", ask: () => Promise<SignInAnswer>) {
    const mine = ++attempt.current;
    setBusy(which);
    setRefused(null);
    const answer = await ask();
    if (mine !== attempt.current) return;
    setBusy(null);
    if (answer.kind === "cancelled") return;
    if (answer.kind === "refused") {
      const { refusal } = answer;
      setRefused(refusal);
      const field = refusal.password ? passwordField.current : refusal.email ? emailField.current : null;
      // A wrong password is selected, so typing again replaces it.
      if (refusal.reason === "invalidCredentials") field?.select();
      else field?.focus();
      return;
    }
    setPassword("");
    if (answer.kind === "confirm") return setConfirming(answer.email);
    setDone(true);
    timer.current = setTimeout(() => onSignedIn(answer.email), 700);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || done) return;
    void take("form", () => (creating ? ports.create : ports.password)(email.trim(), password));
  }

  function change(next: boolean) {
    setCreating(next);
    setRefused(null);
    setPassword("");
  }

  if (confirming) {
    return (
      <div className="ob-in flex w-[400px] flex-col items-center text-center" key="confirm" role="status">
        <MailCheck aria-hidden size={32} strokeWidth={1.5} />
        <h1 className="ob-display ob-title mt-6">Check your email</h1>
        <p className="ob-lead mt-4">We sent a link to <span className="font-medium break-all text-fg">{confirming}</span>. Confirm it, then sign in here. Not there after a few minutes? Look in spam.</p>
        <button type="button" className="ob-button ob-primary mt-8 w-full" onClick={() => { setConfirming(null); change(false); }}>Sign in</button>
      </div>
    );
  }

  return (
    <div className="flex w-[380px] flex-col">
      <Cube on={ALL_ON} className="mx-auto h-11! w-11!" />
      <div key={creating ? "create" : "in"} className="ob-in mt-5 text-center">
        <h1 className="ob-display ob-title whitespace-nowrap">{creating ? "Create your account" : "Sign in to Vix Code"}</h1>
        <p className="ob-lead mt-3">For your team, cloud runs and reviews.</p>
      </div>

      {ports.googleOffered && <div className="mt-7 flex h-11 justify-center">
        {busy === "google" ? (
          <div className="ob-swap-in flex w-full items-center justify-between text-[15px]" role="status">
            <span className="text-fg-secondary">Finish signing in in your browser.</span>
            <button type="button" className="ob-link" onClick={() => { attempt.current++; setBusy(null); ports.cancelGoogle(); }}>Cancel</button>
          </div>
        ) : (
          <button type="button" aria-label="Sign in with Google" disabled={!!busy || done} className="rounded-[4px] transition-transform active:scale-[0.98] disabled:opacity-50"
            onClick={() => void take("google", ports.google)}>
            <img className="h-11 w-auto dark:hidden" src={googleLight2x} srcSet={`${googleLight2x} 2x, ${googleLight3x} 3x`} alt="" draggable={false} />
            <img className="hidden h-11 w-auto dark:block" src={googleDark2x} srcSet={`${googleDark2x} 2x, ${googleDark3x} 3x`} alt="" draggable={false} />
          </button>
        )}
      </div>}
      {ports.googleOffered ? <p className="my-4 text-center text-[13px] text-fg-tertiary">or use your email</p> : <div className="h-7" />}

      <form onSubmit={submit} noValidate className="flex flex-col">
        <label className="flex flex-col gap-2 text-[13px] font-medium">Email
          <input ref={emailField} className="ob-field font-normal" type="email" name="email" autoComplete={creating ? "email" : "username"} spellCheck={false} autoCapitalize="none" autoCorrect="off" value={email}
            aria-invalid={refused?.email} aria-describedby={refused ? "ob-refused" : undefined} onChange={(e) => { setEmail(e.target.value); setRefused(null); }} />
        </label>
        <div className="mt-4 grid grid-cols-[1fr_auto] items-baseline gap-y-2 text-[13px]">
          <label htmlFor="ob-password" className="font-medium">Password</label>
          <div className="relative col-span-2 row-start-2">
            <input ref={passwordField} id="ob-password" className="ob-field pr-12!" type={shown ? "text" : "password"} name="password" autoComplete={creating ? "new-password" : "current-password"}
              spellCheck={false} autoCapitalize="none" autoCorrect="off" value={password} aria-invalid={refused?.password} aria-describedby={refused ? "ob-refused" : creating ? "ob-rule" : undefined}
              onChange={(e) => { setPassword(e.target.value); setRefused(null); }} />
            <button type="button" aria-pressed={shown} aria-label="Show password" title="Show password" onClick={() => setShown(!shown)}
              className="absolute top-1/2 right-2 flex size-8 -translate-y-1/2 items-center justify-center rounded-[8px] text-fg-secondary hover:bg-hover hover:text-fg">
              {shown ? <EyeOff aria-hidden size={16} /> : <Eye aria-hidden size={16} />}
            </button>
          </div>
          {creating
            ? <span id="ob-rule" className="col-start-2 row-start-1 text-fg-secondary">At least {MIN_PASSWORD_CHARS} characters</span>
            : <button type="button" className="col-start-2 row-start-1 rounded-[4px] text-fg-secondary hover:text-fg hover:underline" onClick={() => void ports.forgot().then((problem) => setRefused(problem ? formRefusal("", problem) : null))}>Forgot password?</button>}
        </div>
        {refused && (
          <p id="ob-refused" role="alert" className="ob-swap-in mt-3 flex items-start gap-2 text-danger">
            <CircleAlert aria-hidden size={15} className="mt-0.5 shrink-0" />{refused.message}
          </p>
        )}
        <button type="submit" className="ob-button ob-primary mt-5" disabled={!!busy || (!done && (!email.trim() || (creating ? password.length < MIN_PASSWORD_CHARS : !password)))} data-done={done || undefined}>
          {done ? <span className="ob-swap-in flex items-center gap-2" role="status"><Check aria-hidden size={18} />Signed in</span>
            : busy === "form" ? (creating ? "Creating account…" : "Signing in…") : creating ? "Create account" : "Sign in"}
        </button>
      </form>

      <p className="mt-5 text-center text-fg-secondary">
        {creating ? "Already have an account? " : "New here? "}
        <button type="button" className="ob-link" onClick={() => change(!creating)}>{creating ? "Sign in" : "Create an account"}</button>
      </p>
      <button type="button" className="ob-button ob-plain mx-auto mt-3" disabled={done} onClick={onLocal}>Use without an account</button>
    </div>
  );
}

export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="ob-button ob-plain -ml-3.5 px-3.5!"><ArrowLeft aria-hidden size={16} />Back</button>
  );
}
