// Settings › Agents, in pictures: what a new request may do without asking (Auto or Never ask, as two cards), and what
// a sandboxed agent can still reach, folded under the one line that matters most (model/agents.ts › SANDBOX_FACTS).

import { Check, CircleHelp, FileText, FolderLock, Globe, KeyRound, ListChecks, Play, Shield, SquareTerminal, Wrench, type LucideIcon } from "lucide-react";
import { useState } from "react";

import { LEVELS, SANDBOX_FACTS, SANDBOX_LINE, type SandboxFact } from "../model/agents.ts";
import { ChoiceCards, SettingFold, useShown, type Choice } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

/** A request's steps as the mode treats them: an edit, a command, then the network. */
function ModePicture({ asks }: { asks: boolean }) {
  const steps: [LucideIcon, string][] = [[FileText, "w-3/5"], [SquareTerminal, "w-2/5"], [Globe, "w-1/2"]];
  return (
    <span className="flex flex-col gap-2.5 bg-surface-content px-4 py-3.5">
      {steps.map(([Icon, width], index) => (
        <span key={width} className="flex items-center gap-2.5">
          <Icon size={13} className="shrink-0 text-fg-tertiary" />
          <span className="flex flex-1"><span className={`h-1 rounded-full bg-control ${width}`} /></span>
          {asks && index === 2 ? <CircleHelp size={13} className="shrink-0 text-warning" /> : <Check size={13} className="shrink-0 text-fg-secondary" />}
        </span>
      ))}
    </span>
  );
}

const MODES: readonly Choice<"auto" | "never">[] = [
  { value: "auto", label: "Auto", detail: "Asks before deleting your files, secrets and sending something.", description: "Gets on with the work: reads, edits, runs commands and opens your app. Asks before deleting your files, secrets and commands that send something or act elsewhere.", picture: <ModePicture asks /> },
  { value: "never", label: "Never ask", detail: "Edits files and runs commands without asking.", description: "Agents edit files and run commands without asking you. What is never allowed is still refused.", picture: <ModePicture asks={false} /> },
];

/** Never ask as every new request's default, or Auto. Rust keeps it and asks natively each time it is turned on
 *  (src-tauri/src/confirm.rs); going back to Auto never asks. A declined question leaves it off and says nothing. */
export function PermissionCards() {
  const [{ runWithoutAsking }, store] = useStore();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!useShown("Permissions Never ask Run without asking Auto")) return null;
  const on = runWithoutAsking.on;
  return (
    <div data-setting="Permissions" className="px-4 pt-3 pb-4">
      <h3 className="mb-2.5 font-medium text-fg">Permissions</h3>
      <ChoiceCards label="Permissions for new requests" value={on ? "never" : "auto"} choices={MODES} onChange={async (next) => {
        if (busy) return;
        setBusy(true);
        setProblem(await store.setRunWithoutAsking(next === "never"));
        setBusy(false);
      }} />
      <p className="mt-3 text-xs text-fg-secondary">Never ask still refuses pushing code and deleting whole folders.</p>
      {on && <p className="mt-1 text-xs text-fg-secondary">Possible secrets are taken out of your words, not out of pictures or attachments. Dev servers and setup start without asking too, even after an agent changed the scripts.</p>}
      {problem && <p role="alert" className="mt-2 text-xs text-danger">{problem}</p>}
    </div>
  );
}

const FACT_ICONS: Record<SandboxFact, LucideIcon> = { copy: FolderLock, internet: Globe, secrets: KeyRound, programs: ListChecks, writes: FileText, setup: Wrench, start: Play };

/** What holds the agents back, and what doesn't. The line with the internet stays on the page; the rest opens. */
export function SandboxRow() {
  return (
    <SettingFold label="What a sandboxed agent can do" detail={SANDBOX_LINE} icon={<Shield aria-hidden size={16} className="text-fg-tertiary" />}
      search="What a sandboxed agent can do sandbox internet secrets asks first">
      <ul className="grid gap-x-6 gap-y-4 px-4 pt-1 pb-4 sm:grid-cols-2">
        {SANDBOX_FACTS.map(({ id, name, detail }) => {
          const Icon = FACT_ICONS[id];
          return (
            <li key={id} className="flex gap-3">
              <Icon aria-hidden size={15} className="mt-0.5 shrink-0 text-fg-tertiary" />
              <span className="min-w-0 text-xs">
                <span className="block font-medium text-fg">{name}</span>
                <span className="mt-0.5 block text-fg-secondary">{detail}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="border-t border-hairline px-4 py-3 text-xs text-fg-secondary">{LEVELS.asksFirst.word}: {LEVELS.asksFirst.detail}</p>
    </SettingFold>
  );
}
