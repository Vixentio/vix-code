// The line over a machine's terminal: what Vix Code doesn't protect there, and the machine's ports open in the built-in
// browser, each with its window and a way to close it. A port opens when the person asks (or clicks its address in the
// terminal), for this window alone, and closes with the terminal (src-tauri/src/machine_ports.rs).

import { Button, FIELD, Menu, PICKER_SM, StatusDot } from "@vixentio/ui";
import { Globe, X } from "lucide-react";
import { useEffect, useState } from "react";

import { machineStore } from "../terminal/live.ts";

type Say = (text: string | null) => void;

/** `tabs`: the page's terminals. One that reconnected after its machine changed left its old address's ports behind.
 *  `moved`: what to say while a terminal is on an address its machine no longer has. */
export function MachineNotice({ page, tabs, moved, say }: { page: string; tabs: string; moved: string | null; say: Say }) {
  useEffect(() => { void machineStore.refreshPorts(page); }, [page, tabs]);
  const opening = machineStore.opening(page);
  return (
    <div className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 pr-2 pb-1 pl-6 text-xs text-fg-tertiary">
      <span className="min-w-0">Vix Code’s permission rules, sandbox and review don’t apply to what runs here.</span>
      {moved && <span role="status" className="min-w-0 text-fg-secondary">{moved}</span>}
      <span className="ml-auto flex flex-wrap items-center gap-x-3">
        {opening !== null && <StatusDot tone="running" word={`Opening port ${opening}`} />}
        {machineStore.ports(page).map((port) => (
          <span key={port} className="flex items-center">
            <Button size="sm" variant="plain" title="Show it in Vix Code’s browser" onClick={() => void machineStore.openPort(page, String(port)).then(say)}>
              <Globe size={12} aria-hidden />Port {port}
            </Button>
            <button type="button" aria-label={`Close port ${port}`} title="Close this port" onClick={() => void machineStore.closePort(page, port).then(say)}
              className="flex size-5 items-center justify-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg">
              <X size={11} aria-hidden />
            </button>
          </span>
        ))}
      </span>
    </div>
  );
}

export function OpenPort({ page, host, say }: { page: string; host: string; say: Say }) {
  const [text, setText] = useState("");
  return (
    <Menu popover place="below-right" width="w-72" label={`Open a port of ${host}`} className="shrink-0" triggerClassName={`${PICKER_SM} text-fg-secondary`}
      trigger={<><Globe size={13} aria-hidden />Open port</>}>
      <form onSubmit={(event) => {
        event.preventDefault();
        event.currentTarget.closest("details")?.removeAttribute("open");
        say(null);
        void machineStore.openPort(page, text).then(say);
        setText("");
      }}>
        <label className="flex flex-col gap-1.5 text-xs text-fg-secondary">
          Port of a server running on {host}
          <span className="flex gap-2">
            <input className={`${FIELD} min-w-0 flex-1`} value={text} inputMode="numeric" placeholder="5173" autoComplete="off" onChange={(event) => setText(event.target.value)} />
            <Button type="submit" disabled={!text.trim()}>Open</Button>
          </span>
        </label>
        <p className="mt-2 text-xs leading-5 text-fg-tertiary">Opens in Vix Code’s browser, for this window alone. No other program here can use it.</p>
      </form>
    </Menu>
  );
}
