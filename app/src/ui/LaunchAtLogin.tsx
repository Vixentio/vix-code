// Settings › General › Launch at login: the system's own login item (src-tauri/src/login_item.rs). The switch shows
// what the system says, read when the page opens and again whenever the window comes back to the front (the person
// may have changed it in System Settings meanwhile). Off until the person turns it on.

import { Button } from "@vixentio/ui";
import { useEffect, useState } from "react";

import { isFailure, loginItem } from "../ipc.ts";
import { loginItemState, loginItemWords, type LoginItemState } from "../model/loginItem.ts";
import { Setting, SettingSwitch } from "./SettingsRows.tsx";

export function LaunchAtLogin() {
  const [state, setState] = useState<LoginItemState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const read = () => loginItem.state().then((value) => { if (live) setState(loginItemState(value)); }, () => {});
    read();
    window.addEventListener("focus", read);
    return () => { live = false; window.removeEventListener("focus", read); };
  }, []);

  // A core without the command (an older one) has no row.
  if (!state) return null;
  const words = loginItemWords(state);
  const toggle = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const next = loginItemState(await loginItem.set(!words.on));
      if (next) setState(next);
    } catch (error) {
      setProblem(isFailure(error) ? error.message : "Something went wrong.");
      loginItem.state().then((value) => setState(loginItemState(value) ?? state), () => {});
    } finally {
      setBusy(false);
    }
  };
  return (
    <Setting label="Launch at login" detail={(words.detail || problem) && <>
      {words.detail}
      {problem && <span role="alert" className="mt-1 block text-danger">{problem}</span>}
    </>}>
      <span className="flex items-center gap-2">
        {words.openSettings && <Button size="sm" onClick={() => void loginItem.openSettings().catch(() => {})}>Open Login Items</Button>}
        <SettingSwitch label="Launch at login" on={words.on} disabled={!words.enabled || busy} onChange={() => void toggle()} />
      </span>
    </Setting>
  );
}
