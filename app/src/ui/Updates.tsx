// Settings › General › Updates: the app's mark, its name and installed version, and what the core says about updates; and
// the row at the sidebar's foot when one is ready. The core checks by itself and never restarts by itself: the person
// restarts here, or quits.

import { Button } from "@vixentio/ui";
import { RotateCw } from "lucide-react";
import { useEffect, useState } from "react";

import mark from "../assets/brand/vix-code-mark.svg";
import { isFailure, updates } from "../ipc.ts";
import { updateStatus, updateWords, type UpdateStatus } from "../model/updates.ts";
import { META, SETTING, SettingsGroup } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

/** What the core says about updates, kept current: null until it first answers. */
export function useUpdateStatus(): UpdateStatus | null {
  return useUpdates()[0];
}

function useUpdates() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    let live = true;
    const take = (value: unknown) => {
      const next = updateStatus(value);
      if (live && next) setStatus(next);
    };
    updates.status().then(take, () => {});
    const unlisten = updates.onStatus(take);
    return () => {
      live = false;
      void unlisten.then((stop) => stop());
    };
  }, []);
  return [status, setStatus] as const;
}

/** A verified update waits: said above Settings in the sidebar, where a click restarts into it. Nothing otherwise. */
export function UpdateRow() {
  const status = useUpdateStatus();
  const [, store] = useStore();
  if (status?.phase !== "ready") return null;
  const { line, canRestart } = updateWords(status);
  const icon = <span aria-hidden className="flex w-4 shrink-0 justify-center"><RotateCw size={15} /></span>;
  if (!canRestart) return <p role="status" title={line} className="tree-row text-fg-secondary">{icon}<span className="truncate">Restarts when work here ends</span></p>;
  return (
    <button type="button" title={line} className="tree-row w-full font-medium"
      onClick={() => void updates.restart().catch(() => store.show({ kind: "settings", section: "general" }))}>
      {icon}Restart to update
    </button>
  );
}

/** The Updates group, once the core has said where updates stand (a group of its own, never an empty one). */
export function UpdatesGroup() {
  const [status, setStatus] = useUpdates();
  const [problem, setProblem] = useState<string | null>(null);

  async function run(ask: () => Promise<unknown>) {
    setProblem(null);
    try {
      const next = updateStatus(await ask());
      if (next) setStatus(next);
    } catch (error) {
      setProblem(isFailure(error) ? error.message : "Something went wrong.");
    }
  }

  if (!status) return null;
  const words = updateWords(status);
  return (
    <SettingsGroup title="Updates" terms={["Updates", "Version", "Vix Code", "Check now", "Restart to update"]}>
      <div className={SETTING}>
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-control border border-edge bg-surface-content">
          <img src={mark} alt="" width={16} height={16} draggable={false} className="size-4 dark:invert" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="flex items-baseline gap-2 font-medium text-fg">
            Vix Code<code className={`selectable ${META}`}>{status.installed}</code>
          </h3>
          <p className="mt-0.5 text-xs text-fg-secondary">{words.line}</p>
          {problem && <p role="alert" className="mt-1 text-xs text-danger">{problem}</p>}
        </div>
        {words.canCheck && (
          <Button onClick={() => { setStatus({ ...status, phase: "checking" }); void run(updates.check); }}>Check now</Button>
        )}
        {words.canRestart && <Button variant="primary" onClick={() => void run(updates.restart)}>Restart to update</Button>}
      </div>
    </SettingsGroup>
  );
}
