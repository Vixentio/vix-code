// Settings › Projects › Your variables › From your login shell (src-tauri/src/shell_env.rs): off until the person reads
// their shell, sees the names and ticks what this project may have. Names only: no value ever reaches this page.

import { Checkbox } from "@vixentio/ui/affect/checkbox-clean";
import { Button } from "@vixentio/ui";
import { useEffect, useRef, useState } from "react";

import { isFailure, shellVariables as ipc } from "../ipc.ts";
import { direnvLine, parseShell, parseShellOffered, shellLine, shellTicked, type ShellOffered, type ShellVariables as Shell } from "../model/shellVariables.ts";
import { VARIABLE_LIMITS } from "../model/variables.ts";
import { SETTING } from "./SettingsRows.tsx";

/** `own` are the names of the person's own variables, `changed` hears how many the project takes from the shell. */
export function ShellVariables({ project, own, agents, changed }: {
  project: string; own: readonly string[]; agents: boolean; changed: (count: number, after: "read" | "change") => void;
}) {
  const [shell, setShell] = useState<Shell | null>(null);
  const [offered, setOffered] = useState<ShellOffered | null>(null);
  const [busy, setBusy] = useState<"read" | "change" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    ipc.state(project).then((answer) => {
      if (!shown.current) return;
      const read = parseShell(answer);
      setShell(read);
      changed(read.names.length, "read");
    }, () => {});
    return () => { shown.current = false; };
    // One per project (its key): the callback only passes the count on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project]);

  async function run(kind: "read" | "change", work: () => Promise<unknown>) {
    setBusy(kind);
    setProblem(null);
    try {
      const answer = await work();
      if (!shown.current) return;
      if (kind === "read") return setOffered(parseShellOffered(answer));
      const read = parseShell(answer);
      setShell(read);
      setOffered(null);
      changed(read.names.length, "change");
    } catch (error) {
      if (shown.current) setProblem(isFailure(error) ? error.message : "Something went wrong. Try again.");
    } finally {
      if (shown.current) setBusy(null);
    }
  }

  if (!shell?.available) return null;
  const on = shell.names.length > 0;
  return (
    <>
      <div className={SETTING}>
        <div className="min-w-48 flex-1">
          <h3 className="font-medium text-fg">From your login shell</h3>
          <p className="mt-0.5 text-xs text-fg-secondary">{shellLine(shell)}</p>
          {on && <p className="mt-1 break-words font-mono text-[11px] text-fg-tertiary">{shell.names.map((each) => each.name).join(", ")}</p>}
        </div>
        {!offered && (
          <Button size="sm" variant={on ? "plain" : undefined} disabled={!!busy} onClick={() => void run("read", () => ipc.read(project))}>
            {busy === "read" ? "Reading your shell…" : on ? "Change…" : "Choose…"}
          </Button>
        )}
        {on && !offered && <Button size="sm" variant="plain" disabled={!!busy} onClick={() => void run("change", () => ipc.off(project))}>Turn off</Button>}
      </div>
      {offered && <Choose key={offered.id} offered={offered} own={own} agents={agents} busy={!!busy}
        take={(names) => void run("change", () => ipc.take(project, offered.id, names))}
        cancel={() => { setOffered(null); setProblem(null); ipc.take(project, offered.id, []).catch(() => {}); }} />}
      {problem && <p role="alert" className="px-4 py-3 text-xs text-danger">{problem}</p>}
    </>
  );
}

function Choose({ offered, own, agents, busy, take, cancel }: {
  offered: ShellOffered; own: readonly string[]; agents: boolean; busy: boolean; take: (names: string[]) => void; cancel: () => void;
}) {
  const [ticked, setTicked] = useState(() => shellTicked(offered, VARIABLE_LIMITS.perProject - own.length));
  const direnv = direnvLine(offered.direnv);
  return (
    <form aria-label="Variables from your login shell" className="px-4 py-3" onSubmit={(event) => { event.preventDefault(); if (ticked.length) take(ticked); }}>
      <h3 className="font-medium text-fg">Give this project from your shell</h3>
      <p className="mt-0.5 text-xs text-fg-secondary">
        Only the ones you tick. Their values are read again each time and never saved or shown.
        {agents && " Agents can read them is on, so agents get these too."}
      </p>
      {direnv && <p className="mt-1 text-xs text-fg-secondary">{direnv}</p>}
      {offered.names.length > 0 ? (
        <ul className="mt-2 max-h-64 overflow-auto">
          {offered.names.map((each) => (
            <li key={each.name}>
              <Checkbox className="py-1.5" checked={ticked.includes(each.name)} disabled={busy}
                onChange={() => setTicked(ticked.includes(each.name) ? ticked.filter((name) => name !== each.name) : [...ticked, each.name])} label={
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate font-mono text-[12px] text-fg">{each.name}</span>
                    {each.direnv && <span className="text-xs text-fg-tertiary">direnv</span>}
                    {each.credential && <span className="text-xs text-warning">Looks like a credential</span>}
                    {own.includes(each.name) && <span className="text-xs text-fg-tertiary">The one you set above wins</span>}
                  </span>
                } />
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 text-fg-secondary">Your login shell sets nothing this project can take. What only .zshrc or .bashrc sets isn’t part of it.</p>}
      {offered.refused.length > 0 && (
        <p className="mt-2 text-xs text-fg-tertiary">
          Not taken: <span className="break-words font-mono text-[11px]">{offered.refused.join(", ")}</span>. These could change which programs run or are an agent’s own, or their value has several lines.
        </p>
      )}
      <div className="mt-3 flex items-center gap-2">
        <Button type="submit" size="sm" disabled={busy || !ticked.length}>{`Give ${ticked.length || ""}`.trim()}</Button>
        <Button size="sm" variant="plain" disabled={busy} onClick={cancel}>Cancel</Button>
      </div>
    </form>
  );
}
