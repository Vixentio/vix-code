// Settings › Hosting › Keep awake with the lid closed, and the status bar's "Keeping awake" (src-tauri/src/power.rs).
// The state is the core's: read when shown, again when the window comes back to the front (the person may have
// allowed the helper in System Settings meanwhile) and on every change the core reports. Off until turned on.

import { Button, StatusDot } from "@vixentio/ui";
import { Coffee } from "lucide-react";
import { useEffect, useState } from "react";

import { isFailure, power } from "../ipc.ts";
import { AWAKE_CAUTION, awakeState, awakeStatusLine, awakeWords, type AwakeState } from "../model/awake.ts";
import { Setting, SettingSwitch } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

function useAwake(): [AwakeState | null, (state: AwakeState) => void] {
  const [state, setState] = useState<AwakeState | null>(null);
  useEffect(() => {
    let live = true;
    const take = (value: unknown) => { const next = awakeState(value); if (live && next) setState(next); };
    const read = () => power.state().then(take, () => {});
    read();
    window.addEventListener("focus", read);
    const stop = power.onState(take);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
      void stop.then((unlisten) => unlisten(), () => {});
    };
  }, []);
  return [state, setState];
}

export function KeepAwake() {
  const [state, setState] = useAwake();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A core without the command (an older one) has no row.
  if (!state) return null;
  const words = awakeWords(state);
  const toggle = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const next = awakeState(await power.set(!words.on));
      if (next) setState(next);
    } catch (error) {
      setProblem(isFailure(error) ? error.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Setting label="Keep awake with the lid closed" detail={<>
      {words.detail}
      {words.caution && ` ${AWAKE_CAUTION}`}
      {problem && <span role="alert" className="mt-1 block text-danger">{problem}</span>}
    </>}>
      <span className="flex items-center gap-3">
        {words.status && <StatusDot tone={words.status.tone} word={words.status.word} className="text-xs text-fg-secondary" />}
        {words.openSettings && <Button size="sm" onClick={() => void power.openLoginItems().catch(() => {})}>Open Login Items</Button>}
        {busy && <span role="status" className="text-xs text-fg-secondary">Updating…</span>}
        <SettingSwitch label="Keep awake with the lid closed" on={words.on} disabled={!words.enabled || busy} onChange={() => void toggle()} />
      </span>
    </Setting>
  );
}

/** The status bar: said only while the helper confirms this Mac is kept awake, one click from the setting. */
export function KeepAwakeStatus() {
  const [state] = useAwake();
  const [, store] = useStore();
  const line = awakeStatusLine(state);
  if (!line) return null;
  return (
    <button type="button" onClick={() => store.show({ kind: "settings", section: "hosting" })}
      title="This Mac stays awake with its lid closed while you host or agents run. Open Settings, Hosting."
      className="flex shrink-0 items-center gap-1.5 rounded-control px-1.5 py-0.5 hover:bg-hover">
      <Coffee size={13} aria-hidden />{line}
    </button>
  );
}
