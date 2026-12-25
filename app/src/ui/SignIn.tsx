import { useStore } from "./useStore.ts";
import { useAccountPorts } from "./onboarding/accountPorts.ts";
import { Backdrop } from "./onboarding/Backdrop.tsx";
import "./onboarding/onboarding.css";
import { SignInForm } from "./onboarding/SignInForm.tsx";

/** Sign in, or create an account, with Google in the browser or with an email and password: the same Vixentio accounts
 *  as the website. A new account confirms its email first; Forgot password? opens the website, which sends the reset
 *  link. Vix Code works without an account too. */
export function SignIn() {
  const [, store] = useStore();
  const { ports, enter } = useAccountPorts();
  return (
    <Backdrop>
      <div className="ob-in flex h-full justify-center overflow-y-auto px-6 py-12" data-tauri-drag-region>
        <div className="my-auto"><SignInForm ports={ports} onSignedIn={enter} onLocal={() => store.useLocally()} /></div>
      </div>
    </Backdrop>
  );
}
