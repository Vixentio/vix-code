import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { account, type AccountSummary, type Failure } from "../../ipc.ts";
import { createAccount, createSignIn, formRefusal, refusalFields } from "../../signInStore.ts";
import { signInFailure } from "../firstRun.ts";
import { useStore } from "../useStore.ts";
import type { SignInAnswer, SignInPorts } from "./SignInForm.tsx";

const refused = (error: unknown): SignInAnswer => {
  const reason = (error as Partial<Failure> | null)?.reason;
  return { kind: "refused", refusal: formRefusal(typeof reason === "string" ? reason : "", signInFailure(error)) };
};

/** The sign-in form's questions, asked of the real account. The window hears of the account in `enter`, once the form
 *  has said so. */
export function useAccountPorts(): { ports: SignInPorts; enter: () => void } {
  const [, store] = useStore();
  const got = useRef<AccountSummary | null>(null);
  const signIn = useMemo(() => createSignIn(account, (summary) => { got.current = summary; }), []);
  const google = useSyncExternalStore(signIn.subscribe, signIn.get);
  useEffect(() => { void signIn.loadOptions(); }, [signIn]);
  const ports = useMemo((): SignInPorts => {
    const took = (summary: AccountSummary): SignInAnswer => { got.current = summary; return { kind: "signedIn", email: summary.email ?? "" }; };
    return {
      googleOffered: google.google,
      async password(email, password) {
        try { return took(await account.signInWithPassword(email, password)); } catch (error) { return refused(error); }
      },
      async create(email, password) {
        const answer = await createAccount(account.create, email, password);
        return answer.kind === "signedIn" ? took(answer.account) : answer;
      },
      async google() {
        got.current = null;
        await signIn.google();
        const summary = got.current as AccountSummary | null;
        if (summary) return took(summary);
        const { failure } = signIn.get();
        return failure ? { kind: "refused", refusal: { reason: "", message: failure, ...refusalFields("") } } : { kind: "cancelled" };
      },
      cancelGoogle: () => void signIn.cancel(),
      async forgot() {
        try { await account.openPasswordReset(); return null; } catch (error) { return signInFailure(error); }
      },
    };
  }, [signIn, google.google]);
  return { ports, enter: () => { if (got.current) store.signedIn(got.current); } };
}
