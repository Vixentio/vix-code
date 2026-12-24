// Settings › Projects › Your variables: the person's own names and values for one project on this computer
// (src-tauri/src/personal_env.rs). A value is typed or taken from a .env file once; after that this page only says that
// it's set. Read and changed here directly: nothing else in the window needs them, so no store holds even the names.

import { Checkbox } from "@vixentio/ui/affect/checkbox-clean";
import { Button, FIELD, Select, StatusDot } from "@vixentio/ui";
import { FileInput, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { isFailure, variables as ipc } from "../ipc.ts";
import { parseOffered, parseVariables, referenceProblem, startTicked, VARIABLE_LIMITS, variableNameProblem, VAULTS, vaultOf, type OfferedFile, type Variables, type Vault } from "../model/variables.ts";
import { THIS_HOST } from "../model/words.ts";
import { SETTING, Setting, SettingsGroup, SettingSwitch } from "./SettingsRows.tsx";
import { ShellVariables } from "./ShellVariables.tsx";

const words = (error: unknown) => isFailure(error) ? error.message : "Something went wrong. Try again.";

export function ProjectVariables({ project, projects, choose }: {
  project: string; projects: readonly { id: string; name: string }[]; choose: (project: string) => void;
}) {
  const [state, setState] = useState<Variables | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [offered, setOffered] = useState<OfferedFile | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  /** Where the value is: typed here, or looked up in the person's vault. */
  const [from, setFrom] = useState<"value" | Vault>("value");
  /** How many it takes from the login shell. */
  const [fromShell, setFromShell] = useState(0);
  const valueField = useRef<HTMLInputElement>(null);
  // An answer for a project the person left is dropped.
  const shown = useRef(project);
  shown.current = project;

  useEffect(() => {
    setState(null); setProblem(null); setOffered(null); setName(""); setValue(""); setFrom("value"); setFromShell(0);
    ipc.read(project).then((answer) => { if (shown.current === project) setState(parseVariables(answer)); },
      (error) => { if (shown.current === project) setProblem(words(error)); });
  }, [project]);

  async function change(work: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setProblem(null);
    try {
      const answer = await work();
      if (shown.current === project) setState(parseVariables(answer));
      return true;
    } catch (error) {
      if (shown.current !== project) return false;
      setProblem(words(error));
      // Part of it may have been kept: say what is.
      await ipc.read(project).then((answer) => { if (shown.current === project) setState(parseVariables(answer)); }, () => {});
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function pick() {
    setBusy(true);
    setProblem(null);
    try {
      const answer = await ipc.pick(project);
      if (answer && shown.current === project) setOffered(parseOffered(answer));
    } catch (error) {
      setProblem(words(error));
    } finally {
      setBusy(false);
    }
  }

  const typed = name.trim();
  const local = (typed ? variableNameProblem(typed) : null) ?? (from !== "value" && value ? referenceProblem(from, value.trim()) : null);
  const known = state?.variables.some((each) => each.name === typed);
  const picker = projects.length > 1
    ? <Select size="sm" label="Project for your variables" value={project} onChange={choose} options={projects.map((each) => ({ value: each.id, label: each.name }))} />
    : <span className="text-xs text-fg-tertiary">{projects[0]?.name}</span>;
  return (
    <SettingsGroup title="Your variables" note={state?.variables.length || undefined} action={picker}
      terms={["Variables", "Environment variables", ".env", "1Password", "AWS Secrets Manager", "Agents can read them", "Login shell", "direnv", ...(state?.variables.map((each) => each.name) ?? [])]}
      description="For this project’s setup and dev server. Use test values, not production keys."
      more="Yours win over the team’s variable and the .env value of the same name. A value isn’t shown again, and none is written to a file, a brief or your team’s data. A server that runs now gets a change when it starts again."
      footer={`Kept in ${THIS_HOST.inSentence}’s credential store.`}>
      {state?.variables.length ? (
        <ul className="divide-y divide-hairline">
          {state.variables.map((variable) => (
            <li key={variable.name} className={`${SETTING} min-h-11!`}>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-[12px] text-fg">{variable.name}</span>
                {variable.reference && <span className="selectable block font-mono text-[11px] break-all text-fg-tertiary">{variable.reference}</span>}
              </span>
              {variable.reference ? <span className="text-xs text-fg-secondary">From {VAULTS[vaultOf(variable.reference)!].name}</span>
                : <StatusDot tone={variable.set ? "review" : "waiting"} word={variable.set ? "Set" : "Not set"} className="text-xs text-fg-secondary" />}
              <Button size="sm" variant="plain" disabled={busy} aria-label={`Replace ${variable.name}`}
                onClick={() => { setName(variable.name); setValue(variable.reference ?? ""); setFrom(variable.reference ? vaultOf(variable.reference)! : "value"); valueField.current?.focus(); }}>Replace</Button>
              <Button size="sm" variant="plain" disabled={busy} aria-label={`Remove ${variable.name}`}
                onClick={() => void change(() => ipc.set(project, variable.name, null))}><Trash2 size={13} aria-hidden />Remove</Button>
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-4 text-fg-secondary">{state ? "No variables yet." : problem ? "Your variables can’t be shown." : "Reading your variables…"}</p>}
      {state && !offered && (
        <form aria-label="Set a variable of yours" className={SETTING} autoComplete="off"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!typed || local || busy || (from !== "value" && !value)) return;
            if (await change(() => from === "value" ? ipc.set(project, typed, value) : ipc.refer(project, typed, value.trim()))) { setName(""); setValue(""); }
          }}>
          <input aria-label="Name" className={`${FIELD} w-44 font-mono`} placeholder="DATABASE_URL" value={name} disabled={busy} maxLength={VARIABLE_LIMITS.name}
            spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => setName(event.target.value)} />
          <Select label="Where the value is" value={from} className="h-8" onChange={(next) => { setFrom(next as "value" | Vault); setValue(""); }}
            options={[{ value: "value", label: "Value" }, ...Object.entries(VAULTS).map(([id, vault]) => ({ value: id, label: vault.name }))]} />
          {from === "value" ? (
            <input ref={valueField} type="password" aria-label="Value" autoComplete="new-password" className={`${FIELD} min-w-0 flex-1 font-mono`} placeholder="Value"
              value={value} disabled={busy} maxLength={VARIABLE_LIMITS.value} spellCheck={false} onChange={(event) => setValue(event.target.value)} />
          ) : (
            // A reference isn't a secret: it's shown so it can be checked.
            <input ref={valueField} type="text" aria-label={`${VAULTS[from].name} reference`} autoComplete="off" autoCapitalize="off" autoCorrect="off" className={`${FIELD} min-w-48 flex-1 font-mono`}
              placeholder={VAULTS[from].example} value={value} disabled={busy} maxLength={500} spellCheck={false} onChange={(event) => setValue(event.target.value)} />
          )}
          <Button type="submit" size="sm" disabled={busy || !typed || !!local || (from !== "value" && !value)}>{known ? "Replace" : "Set"}</Button>
          <Button size="sm" variant="plain" disabled={busy} onClick={() => void pick()}><FileInput size={13} aria-hidden />Import .env…</Button>
          {local ? <p role="alert" className="basis-full text-xs text-danger">{local}</p> : from !== "value" && (
            <p className="basis-full text-xs text-fg-secondary">
              Your own {VAULTS[from].tool} command looks it up each time the dev server starts, and {VAULTS[from].name} may ask you first. Only the server gets it: not setup, and not an agent’s own process.
            </p>
          )}
        </form>
      )}
      {offered && <Import key={offered.id} offered={offered} have={state?.variables.length ?? 0} busy={busy}
        done={(names) => { setOffered(null); void change(() => ipc.take(project, offered.id, names)); }} />}
      {problem && <p role="alert" className="px-4 py-3 text-xs text-danger">{problem}</p>}
      {state && !offered && <ShellVariables key={project} project={project} own={state.variables.map((each) => each.name)} agents={state.agents}
        changed={(count, after) => { setFromShell(count); if (after === "change") void change(() => ipc.read(project)); }} />}
      {state && (state.variables.length > 0 || fromShell > 0) && (
        <Setting label="Agents can read them"
          detail={state.agents
            ? "Agents in this project can read every value and use it."
            : "While setup or the dev server runs, an agent could still get at a value."}>
          <SettingSwitch label="Agents can read them" on={state.agents} disabled={busy} onChange={(on) => void change(() => ipc.agents(project, on))} />
        </Setting>
      )}
    </SettingsGroup>
  );
}

/** The names a picked file has, ticked by the person. The values stay in Rust until Take. */
function Import({ offered, have, busy, done }: { offered: OfferedFile; have: number; busy: boolean; done: (names: string[]) => void }) {
  const [ticked, setTicked] = useState(() => startTicked(offered, have));
  return (
    <form aria-label={`Variables in ${offered.file}`} className="px-4 py-3" onSubmit={(event) => { event.preventDefault(); if (ticked.length) done(ticked); }}>
      <h3 className="font-medium text-fg">Take from <span className="font-mono text-[12px]">{offered.file}</span></h3>
      <p className="mt-0.5 text-xs text-fg-secondary">The file was read once, here. Only the ones you tick are kept.</p>
      {offered.names.length > 0 ? (
        <ul className="mt-2 max-h-64 overflow-auto">
          {offered.names.map((each) => (
            <li key={each.name}>
              <Checkbox className="py-1.5" checked={ticked.includes(each.name)} disabled={busy}
                onChange={() => setTicked(ticked.includes(each.name) ? ticked.filter((name) => name !== each.name) : [...ticked, each.name])} label={
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate font-mono text-[12px] text-fg">{each.name}</span>
                    {each.replaces && <span className="text-xs text-warning">Replaces yours</span>}
                  </span>
                } />
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 text-fg-secondary">Nothing in this file can be taken.</p>}
      {offered.refused.length > 0 && (
        <p className="mt-2 text-xs text-fg-tertiary">
          Not taken: <span className="font-mono text-[11px]">{offered.refused.join(", ")}</span>. These could change which programs run, or their value has several lines.
        </p>
      )}
      <div className="mt-3 flex items-center gap-2">
        <Button type="submit" size="sm" disabled={busy || !ticked.length}>{`Take ${ticked.length || ""}`.trim()}</Button>
        <Button size="sm" variant="plain" disabled={busy} onClick={() => done([])}>Cancel</Button>
      </div>
    </form>
  );
}
