// Whether a cloud run's page has a Terminal: only while the server says this person may open one there, or while one is
// open here (model/cloudTerminal.ts). xterm.js stays out of this file; the pane loads it (CloudTerminalPane.tsx).

import { useWindow } from "@vixentio/ui";
import { useEffect, useSyncExternalStore } from "react";

import { cloudTerminal } from "../ipc.ts";
import { createCloudTerminals, NO_TERMINAL_HERE } from "../model/cloudTerminal.ts";
import type { CloudState } from "../model/cloudWatch.ts";

export const cloudTerminals = createCloudTerminals(cloudTerminal);
/** How often a run's page asks again, while it shows. */
const AGAIN = 60_000;

export function useCloudTerminal(cloud: CloudState | null | undefined): boolean {
  const win = useWindow();
  const run = cloud?.run ?? null;
  const ended = cloud?.ended ?? true;
  const entry = useSyncExternalStore(cloudTerminals.subscribe, () => (run ? cloudTerminals.get(run) : NO_TERMINAL_HERE));
  const here = entry.phase === "opening" || entry.phase === "open";
  useEffect(() => {
    if (!run || ended || here) return;
    void cloudTerminals.read(run);
    const again = setInterval(() => { if (!win.document.hidden) void cloudTerminals.read(run); }, AGAIN);
    return () => clearInterval(again);
  }, [run, ended, here, win]);
  // One that ended stays to be read until the person leaves it, its run's end included.
  return !!run && (here || entry.phase === "ended" || (entry.offered && !ended));
}
