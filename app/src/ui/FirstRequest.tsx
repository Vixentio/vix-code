// What New request says before anything has been asked here: what each mode does, which agents this computer has, and,
// when none can run, what to install. Every name, version and state comes from the engine's answer (`agents.list`).

import { Button, OBJECT, StatusDot } from "@vixentio/ui";
import { Check, ChevronRight, Copy, RefreshCw } from "lucide-react";
import { useState } from "react";

import type { AgentInfo } from "../model/agents.ts";
import { MODES, THIS_HOST, type ModeID } from "../model/words.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { agentRowGroups, runnableNames, type AgentRow } from "./firstRun.ts";
import { useCopy } from "./Markdown.tsx";

const label = "px-3 text-xs text-fg-tertiary";
/** A group of rows as one object, rows parted by hairlines (the modes, the agents). */
const GROUP = `${OBJECT} mt-2 divide-y divide-hairline`;

/** The three modes, a line each; the one the composer has chosen reads in full colour. */
export function ModeList({ mode }: { mode: ModeID }) {
  return (
    <section aria-label="Modes">
      <h2 className={label}>Modes</h2>
      <dl className={GROUP}>
        {MODES.map((item) => {
          const chosen = item.id === mode;
          return (
            <div key={item.id} aria-current={chosen || undefined} className="px-3 py-2.5">
              <dt className={`flex items-center gap-2 text-[13px] ${chosen ? "text-fg" : "text-fg-secondary"}`}>
                <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${chosen ? "bg-accent" : "border border-fg-tertiary"}`} />
                {item.word}
              </dt>
              <dd className={`mt-0.5 pl-3.5 text-xs leading-[18px] ${chosen && item.id === "bypassPermissions" ? "text-warning" : "text-fg-tertiary"}`}>{item.detail}</dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

/** The agents on this computer and the ones Vix Code suggests, with what this computer said about each; below them,
 *  folded, the other agents the engine knows about under quiet headings, each with its one line. */
export function AgentList({ agents, title = `Agents on ${THIS_HOST.inSentence}` }: { agents: readonly AgentInfo[] | null; title?: string }) {
  const [runs, ...others] = agentRowGroups(agents);
  const count = others.reduce((sum, group) => sum + group.rows.length, 0);
  return (
    <section aria-label={title}>
      <h2 className={label}>{title}</h2>
      <ul className={GROUP}>
        {runs?.rows.map((row) => <AgentRowItem key={row.kind} row={row} dot />)}
      </ul>
      {count > 0 && (
        <details className="group mt-3 px-3">
          <summary className="flex w-fit items-center gap-1 rounded-control text-xs text-fg-secondary hover:text-fg">
            <ChevronRight aria-hidden size={12} className="group-open:rotate-90" />
            Other agents <span className="text-fg-tertiary">{count}</span>
          </summary>
          {others.map((group) => (
            <section key={group.status} aria-label={group.title} className="mt-3">
              <h3 className="text-xs text-fg-tertiary">{group.title}</h3>
              <ul className={`${GROUP} -mx-3`}>
                {group.rows.map((row) => <AgentRowItem key={row.kind} row={row} />)}
              </ul>
            </section>
          ))}
        </details>
      )}
    </section>
  );
}

/** One agent: its mark, name and version, the dot and word for the agents Vix Code runs (the others' heading says it),
 *  its one line, and the install or update line to copy. */
function AgentRowItem({ row, dot = false }: { row: AgentRow; dot?: boolean }) {
  return (
    <li className="px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <span className={`flex ${dot ? "" : "opacity-70"}`}><ProductMark kind={row.kind} size={14} /></span>
        <span className={`truncate ${dot ? "text-fg" : "text-fg-secondary"}`}>{row.name}</span>
        {row.version && <code className="shrink-0 font-mono text-[11px] text-fg-tertiary">{row.version}</code>}
        {dot && <StatusDot tone={row.tone} word={row.word} className="ml-auto shrink-0 text-xs" />}
      </div>
      {row.note && <p className="mt-0.5 pl-[22px] text-xs leading-[18px] text-fg-tertiary">{row.note}</p>}
      {(row.installHint ?? row.updateHint) && <CommandLine command={(row.installHint ?? row.updateHint)!} />}
    </li>
  );
}

/** Nothing can start: no agent CLI is installed, or every one is too old. Said where the request would start. */
export function NoAgents({ agents, checkAgain }: { agents: readonly AgentInfo[]; checkAgain: () => Promise<void> }) {
  const old = agents.some((agent) => (agent.status ?? "runs") === "runs" && agent.installed && !agent.supported);
  const [checking, setChecking] = useState(false);
  return (
    <section aria-labelledby="no-agent" className="mt-8">
      <h2 id="no-agent" className="title-section">{old ? `No agent on ${THIS_HOST.inSentence} is ready to run` : `No coding agent on ${THIS_HOST.inSentence} yet`}</h2>
      <p className="mt-1.5 text-fg-secondary">
        Vix Code runs {runnableNames(agents)}. {old ? "Install or update one" : "Install one"} with its line below in
        Terminal, sign in to it once there, then check again. The lines use npm, which comes with Node.js.
      </p>
      <div className="mt-6 max-w-[420px]">
        <AgentList agents={agents} title="Agents" />
      </div>
      <Button className="mt-6" disabled={checking} onClick={() => {
        setChecking(true);
        void checkAgain().finally(() => setChecking(false));
      }}>
        <RefreshCw aria-hidden size={14} />{checking ? "Checking…" : "Check again"}
      </Button>
    </section>
  );
}

/** An install or update line, as text the person copies and runs themselves; Vix Code never runs it. */
function CommandLine({ command }: { command: string }) {
  const { copied, copy } = useCopy(command);
  return (
    <p className="mt-0.5 flex min-w-0 items-center gap-1 pl-[22px]">
      <code className="selectable min-w-0 truncate font-mono text-xs text-fg-secondary" title={command}>{command}</code>
      <button type="button" onClick={copy} title={copied ? "Copied" : "Copy"} aria-label={copied ? "Copied" : `Copy ${command}`}
        className="flex size-6 shrink-0 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg">
        {copied ? <Check aria-hidden size={12} /> : <Copy aria-hidden size={12} />}
      </button>
    </p>
  );
}
