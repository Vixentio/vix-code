import { Button, FIELD, ICON_TRIGGER, Menu, MenuItem, Segmented, Select } from "@vixentio/ui";
import { Archive, Check, Ellipsis, Pencil, Plus, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";

import type { TeamProject } from "../model/cloud.ts";
import {
  teamsOf, envNameProblem, envValueProblem, ENV_LIMITS, ENV_RULE, PROMPT_LIMITS, promptProblem, type PromptKind, type PromptProposal, type TeamPrompt,
} from "../model/teamSetup.ts";
import { envKey, type PromptEdit } from "../teamSetupStore.ts";
import { CloudEnvironment } from "./CloudEnvironment.tsx";
import { InlineMarkdown } from "./Markdown.tsx";
import { META, SETTING, SettingsGroup, SettingsPage } from "./SettingsRows.tsx";
import { TeamSecrets } from "./TeamSecrets.tsx";
import { useStore } from "./useStore.ts";

// Settings › Team setup (not Teams, the account's page): the team's prompts and standing instructions, which every member reads (editors propose, approvers
// save and decide others' proposals, a proposer withdraws their own), and a team project's variables, which every
// member reads and only approvers change. Who may is the server's (`canPropose`, `canSave`, `canEdit`); this page only
// offers what it said. Variables go only to the app or dev server a project starts, never to an agent.

const WELL = "w-full rounded-control border border-hairline bg-surface-content px-2 py-1.5 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control disabled:opacity-50";
const KIND_OPTIONS = [{ value: "prompt" as const, label: "Prompt" }, { value: "instruction" as const, label: "Standing instruction" }];

export function TeamSettings() {
  const [state] = useStore();
  const teams = teamsOf(state.teamProjects);
  const [chosen, setChosen] = useState<string | null>(null);
  const team = teams.find((each) => each.share === chosen) ?? teams[0] ?? null;
  const description = "Prompts, standing instructions and app settings your team shares.";
  if (!state.account?.signedIn) {
    return <SettingsPage title="Team setup" description={description}><p className="mt-6 text-fg-secondary">Sign in to see your team’s prompts and settings.</p></SettingsPage>;
  }
  if (!team) {
    return <SettingsPage title="Team setup" description={description}><p className="mt-6 text-fg-secondary">{state.teamError ?? "You’re not in a team with projects yet."}</p></SettingsPage>;
  }
  return (
    <SettingsPage title="Team setup" description={description}
      aside={teams.length > 1 ? <Select label="Team" value={team.share} onChange={setChosen} options={teams.map((each) => ({ value: each.share, label: each.title }))} /> : undefined}>
      <Prompts key={`prompts:${team.share}`} share={team.share} />
      <Variables key={`env:${team.share}`} projects={team.projects} />
      <TeamSecrets key={`secrets:${team.share}`} projects={team.projects} />
      <CloudEnvironment key={`cloud-env:${team.share}`} projects={team.projects} />
    </SettingsPage>
  );
}

/** Who wrote a prompt, and who saved it when that was someone else. */
const by = (prompt: TeamPrompt) => [prompt.authorName && `By ${prompt.authorName}`, prompt.approvedByName && prompt.approvedByName !== prompt.authorName && `saved by ${prompt.approvedByName}`]
  .filter(Boolean).join(", ");

function Prompts({ share }: { share: string }) {
  const [state, store] = useStore();
  const setup = state.teamSetup.prompts[share];
  const me = state.account?.userId ?? null;
  const [edit, setEdit] = useState<PromptEdit | null>(null);
  useEffect(() => { void store.teamSetup.loadPrompts(share); }, [share, store]);

  if (setup?.unavailable) {
    return <SettingsGroup title="Prompts"><p className="px-4 py-4 text-fg-secondary">Team prompts need a newer Vixentio server.</p></SettingsGroup>;
  }
  const read = setup?.prompts ?? null;
  const busy = setup?.pending ?? null;
  const problemOf = (id: string) => (setup?.problem?.id === id ? setup.problem.words : null);
  const instructions = read?.prompts.filter((p) => p.kind === "instruction") ?? [];
  const prompts = read?.prompts.filter((p) => p.kind === "prompt") ?? [];
  const mayChange = !!read && (read.canSave || read.canPropose);
  const editor = edit && <Editor edit={edit} setEdit={setEdit} approver={!!read?.canSave} busy={busy === (edit.prompt ?? "new")} problem={problemOf(edit.prompt ?? "new")}
    onSend={async () => { if (await store.teamSetup.savePrompt(share, edit, !!read?.canSave)) setEdit(null); }}
    onCancel={() => { setEdit(null); store.teamSetup.clearProblem(share); }} />;
  const row = (prompt: TeamPrompt) => (
    <li key={prompt.id} className={`${SETTING} flex-col items-stretch! gap-1!`}>
      {edit?.prompt === prompt.id ? editor : <>
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium text-fg">{prompt.name}</span>
          <span className={META} title={by(prompt)}>v{prompt.latest}{prompt.authorName ? ` · ${prompt.authorName}` : ""}</span>
          {mayChange && (
            <Menu label={`More for ${prompt.name}`} trigger={<span className="flex" title="More"><Ellipsis size={15} aria-hidden /></span>} triggerClassName={ICON_TRIGGER} place="below-right" width="w-40">
              <MenuItem disabled={!!busy || !!edit} aria-label={`Edit ${prompt.name}`}
                onClick={() => setEdit({ prompt: prompt.id, base: prompt.latest, kind: prompt.kind, name: prompt.name, body: prompt.body })}>
                <Pencil size={14} aria-hidden className="shrink-0 text-fg-tertiary" />Edit
              </MenuItem>
              {read?.canSave && <MenuItem disabled={!!busy} aria-label={`Archive ${prompt.name}`} onClick={() => void store.teamSetup.archive(share, prompt.id)}>
                <Archive size={14} aria-hidden className="shrink-0 text-fg-tertiary" />Archive
              </MenuItem>}
            </Menu>
          )}
        </div>
        <p className={`text-xs text-fg-secondary ${mayChange ? "line-clamp-1" : "line-clamp-3"}`}><InlineMarkdown text={prompt.body} compact /></p>
        <p className="sr-only">{by(prompt)}</p>
        {problemOf(prompt.id) && <p role="alert" className="text-xs text-danger">{problemOf(prompt.id)}</p>}
      </>}
    </li>
  );
  return <>
    <SettingsGroup title="Standing instructions" note={instructions.length || undefined}
      description="Every agent run of this team gets these."
      more="In its brief, on any member’s computer or in the cloud."
      action={mayChange && !edit ? <Button size="sm" onClick={() => setEdit({ prompt: null, base: 0, kind: "instruction", name: "", body: "" })}><Plus size={13} />New</Button> : undefined}>
      {edit && !edit.prompt && edit.kind === "instruction" && <div className="px-4 py-3">{editor}</div>}
      {!read ? <p className="px-4 py-4 text-fg-secondary">{setup?.failure ?? "Reading the team’s prompts…"}</p>
        : instructions.length ? <ul className="divide-y divide-hairline">{instructions.map(row)}</ul>
        : <p className="px-4 py-4 text-fg-secondary">None yet.</p>}
    </SettingsGroup>
    <SettingsGroup title="Prompts" note={prompts.length || undefined}
      description="Type / in a team project’s composer to use one."
      action={mayChange && !edit ? <Button size="sm" onClick={() => setEdit({ prompt: null, base: 0, kind: "prompt", name: "", body: "" })}><Plus size={13} />New</Button> : undefined}
      footer={read && !mayChange ? "Only the team’s editors and owner change prompts." : read && !read.canSave ? "Your changes wait for the team’s owner or an approver they named." : undefined}>
      {edit && !edit.prompt && edit.kind === "prompt" && <div className="px-4 py-3">{editor}</div>}
      {read && (prompts.length ? <ul className="divide-y divide-hairline">{prompts.map(row)}</ul> : <p className="px-4 py-4 text-fg-secondary">None yet.</p>)}
    </SettingsGroup>
    {read && read.proposals.length > 0 && (
      <SettingsGroup title="Open proposals" note={read.proposals.length}>
        <ul className="divide-y divide-hairline">
          {read.proposals.map((proposal) => (
            <Proposal key={proposal.id} proposal={proposal} current={read.prompts.find((p) => p.id === proposal.prompt) ?? null} me={me}
              canDecide={read.canSave} busy={busy} problem={problemOf(proposal.id)}
              onDecide={(accept) => void store.teamSetup.decide(share, proposal.id, accept)}
              onWithdraw={() => void store.teamSetup.withdraw(share, proposal.id)} />
          ))}
        </ul>
      </SettingsGroup>
    )}
    {setup?.problem?.id === "new" && !edit && <p role="alert" className="mt-2 text-xs text-danger">{setup.problem.words}</p>}
  </>;
}

function Proposal({ proposal, current, me, canDecide, busy, problem, onDecide, onWithdraw }: {
  proposal: PromptProposal; current: TeamPrompt | null; me: string | null; canDecide: boolean; busy: string | null; problem: string | null;
  onDecide: (accept: boolean) => void; onWithdraw: () => void;
}) {
  const own = !!me && proposal.proposedBy === me;
  const what = current ? (current.name === proposal.name ? "A change" : `Changes “${current.name}”`) : proposal.kind === "instruction" ? "New standing instruction" : "New prompt";
  return (
    <li className={`${SETTING} flex-col items-stretch! gap-1!`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium text-fg">{proposal.name}</span>
        <span className="text-xs text-fg-tertiary">{what} · {own ? "you" : proposal.proposedByName ?? "a teammate"}</span>
      </div>
      <p className="line-clamp-3 text-xs text-fg-secondary"><InlineMarkdown text={proposal.body} compact /></p>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {canDecide && !own && <>
          <Button size="sm" disabled={!!busy} onClick={() => onDecide(true)}><Check size={13} />Accept</Button>
          <Button size="sm" variant="plain" disabled={!!busy} onClick={() => onDecide(false)}><X size={13} />Decline</Button>
        </>}
        {own && <Button size="sm" variant="plain" disabled={!!busy} onClick={onWithdraw}><Undo2 size={13} />Withdraw</Button>}
        {own && <span className="text-xs text-fg-tertiary">Waits for an approver</span>}
      </div>
      {problem && <p role="alert" className="text-xs text-danger">{problem}</p>}
    </li>
  );
}

function Editor({ edit, setEdit, approver, busy, problem, onSend, onCancel }: {
  edit: PromptEdit; setEdit: (edit: PromptEdit) => void; approver: boolean; busy: boolean; problem: string | null; onSend: () => void; onCancel: () => void;
}) {
  const local = promptProblem(edit.name, edit.body);
  return (
    <form aria-label={edit.prompt ? "Change a prompt" : "New prompt"} className="flex flex-col gap-2"
      onSubmit={(event) => { event.preventDefault(); if (!local && !busy) onSend(); }}>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<PromptKind> label="Kind" value={edit.kind} options={KIND_OPTIONS} onChange={(kind) => setEdit({ ...edit, kind })} />
        <input aria-label="Name" className={`${FIELD} min-w-0 flex-1`} placeholder="Name" maxLength={PROMPT_LIMITS.name * 2} value={edit.name} disabled={busy} autoFocus
          onChange={(event) => setEdit({ ...edit, name: event.target.value })} />
      </div>
      <textarea aria-label="What it says" className={`${WELL} min-h-28 resize-y`} rows={5} maxLength={PROMPT_LIMITS.body * 2} value={edit.body} disabled={busy}
        placeholder={edit.kind === "instruction" ? "Keep commits small and explain why in the message." : "Review this change for missing tests and unclear names."}
        onChange={(event) => setEdit({ ...edit, body: event.target.value })} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy || !!local}>{approver ? "Save" : "Propose"}</Button>
        <Button type="button" variant="plain" disabled={busy} onClick={onCancel}>Cancel</Button>
        <span className="text-xs text-fg-tertiary">{approver ? "Saved for the whole team." : "Waits for the team’s owner or an approver they named."}</span>
        <span className="ml-auto font-mono text-[11px] text-fg-tertiary tabular-nums">{[...edit.body].length}/{PROMPT_LIMITS.body}</span>
      </div>
      {problem && <p role="alert" className="text-xs text-danger">{problem}</p>}
    </form>
  );
}

function Variables({ projects }: { projects: TeamProject[] }) {
  const [state, store] = useStore();
  const [chosen, setChosen] = useState<string | null>(null);
  const link = projects.find((each) => each.project === chosen) ?? projects[0]!;
  const key = envKey(link.share, link.project);
  const setup = state.teamSetup.env[key];
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  useEffect(() => { void store.teamSetup.loadEnv(link.share, link.project); }, [link.share, link.project, store]);

  const env = setup?.env ?? null;
  const busy = setup?.pending ?? null;
  const typed = name.trim().toUpperCase();
  const local = name ? envNameProblem(typed) ?? envValueProblem(value) : null;
  const problem = setup?.problem;
  const picker = projects.length > 1
    ? <Select size="sm" label="Project" value={link.project} onChange={setChosen} options={projects.map((each) => ({ value: each.project, label: each.name }))} />
    : <span className="text-xs text-fg-tertiary">{link.name}</span>;
  return (
    <SettingsGroup title="Environment variables" note={env?.variables.length || undefined} action={picker}
      description="For the dev server on members’ computers. Never given to agents."
      more={`The project’s own .env files and secrets win. ${ENV_RULE}`}
      footer={env && !env.canEdit ? "Only the team’s owner and the approvers they named change these." : "Secret values go in Secrets, below."}>
      {setup?.unavailable ? <p className="px-4 py-4 text-fg-secondary">Team variables need a newer Vixentio server.</p>
        : !env ? <p className="px-4 py-4 text-fg-secondary">{setup?.failure ?? "Reading the project’s variables…"}</p>
        : <>
          {env.variables.length > 0 ? (
            <ul className="divide-y divide-hairline">
              {env.variables.map((variable) => (
                <li key={variable.name} className={`${SETTING} min-h-11!`}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[12px] text-fg">{variable.name}<span className="text-fg-tertiary">=</span>{variable.value}</span>
                    {variable.retired && <span className="text-xs text-warning">No longer shared: this name isn’t allowed now.</span>}
                    {problem?.id === variable.name && <span role="alert" className="block text-xs text-danger">{problem.words}</span>}
                  </span>
                  {env.canEdit && <Button size="sm" variant="plain" disabled={!!busy} aria-label={`Delete ${variable.name}`}
                    onClick={() => void store.teamSetup.deleteVariable(link.share, link.project, variable.name)}><Trash2 size={13} />Delete</Button>}
                </li>
              ))}
            </ul>
          ) : <p className="px-4 py-4 text-fg-secondary">No variables yet.</p>}
          {env.canEdit && env.variables.length < ENV_LIMITS.perProject && (
            <form aria-label="Set a variable" className={SETTING}
              onSubmit={async (event) => {
                event.preventDefault();
                if (local || !typed) return;
                if (await store.teamSetup.setVariable(link.share, link.project, typed, value)) { setName(""); setValue(""); }
              }}>
              <input aria-label="Name" className={`${FIELD} w-44 font-mono`} placeholder="VITE_API_URL" value={name} disabled={!!busy} maxLength={64}
                onChange={(event) => setName(event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))} />
              <input aria-label="Value" className={`${FIELD} min-w-0 flex-1 font-mono`} placeholder="https://api.example.test" value={value} disabled={!!busy}
                maxLength={ENV_LIMITS.value} onChange={(event) => setValue(event.target.value)} />
              <Button type="submit" size="sm" disabled={!!busy || !typed || !!local}>Set</Button>
              {(local ?? (problem && !env.variables.some((v) => v.name === problem.id) ? problem.words : null)) && (
                <p role="alert" className="basis-full text-xs text-danger">{local ?? problem?.words}</p>
              )}
            </form>
          )}
        </>}
    </SettingsGroup>
  );
}
