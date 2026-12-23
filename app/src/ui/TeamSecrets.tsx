// Settings › Team setup › Secrets: a team project's secrets by name, with who set each and when. A value is typed or
// pasted once and sent; it stays in its own field until then and is in no state, list or message (the field empties when
// it's saved, cancelled or left). Replacing and deleting ask in the row first. Who may is the server's (`canEdit`).

import { Button, FIELD, Select } from "@vixentio/ui";
import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import type { TeamProject } from "../model/cloud.ts";
import { SECRET_LIMITS, secretNameProblem, seesSecrets, severalLines, type TeamSecret } from "../model/teamSecrets.ts";
import { ago } from "../model/words.ts";
import { envKey } from "../teamSetupStore.ts";
import { SETTING, SettingsGroup } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

type Asking = { kind: "replace" | "delete"; name: string };

export function TeamSecrets({ projects }: { projects: TeamProject[] }) {
  const [state, store] = useStore();
  const [chosen, setChosen] = useState<string | null>(null);
  const link = projects.find((each) => each.project === chosen) ?? projects[0]!;
  const picker = projects.length > 1
    ? <Select size="sm" label="Project for secrets" value={link.project} onChange={setChosen} options={projects.map((each) => ({ value: each.project, label: each.name }))} />
    : <span className="text-xs text-fg-tertiary">{link.name}</span>;
  const setup = state.teamSetup.secrets[envKey(link.share, link.project)];
  const sees = seesSecrets(link.role);
  useEffect(() => { if (sees) void store.teamSetup.loadSecrets(link.share, link.project); }, [sees, link.share, link.project, store]);
  const list = setup?.list ?? null;
  return (
    <SettingsGroup title="Secrets" note={list?.secrets.length || undefined} action={picker} terms={["Secrets", "Team secrets", ...(list?.secrets.map((each) => each.name) ?? [])]}
      description="For setup and the dev server in cloud runs. Nobody can read a value back."
      footer={!sees || !list ? undefined
        : `${list.canEdit ? "" : "Only the team’s owner and the approvers they named change these. "}Vix Code keeps no copy and doesn’t use them on this computer.`}>
      {!sees ? <p className="px-4 py-4 text-fg-secondary">Only the team’s editors and owner see a project’s secrets.</p>
        : setup?.unavailable ? <p className="px-4 py-4 text-fg-secondary">Team secrets need a newer Vixentio server.</p>
        : !list ? <p className="px-4 py-4 text-fg-secondary">{setup?.failure ?? "Reading the project’s secrets…"}</p>
        // Another project's rows start with empty fields.
        : <Rows key={link.project} share={link.share} project={link.project} secrets={list.secrets} canEdit={list.canEdit}
            busy={setup?.pending ?? null} problem={setup?.problem ?? null} />}
    </SettingsGroup>
  );
}

function Rows({ share, project, secrets, canEdit, busy, problem }: {
  share: string; project: string; secrets: TeamSecret[]; canEdit: boolean; busy: string | null; problem: { id: string; words: string } | null;
}) {
  const [, store] = useStore();
  const [asking, setAsking] = useState<Asking | null>(null);
  useEffect(() => () => store.teamSetup.clearSecretProblem(share, project), [share, project, store]);
  const ask = (next: Asking | null) => { setAsking(next); store.teamSetup.clearSecretProblem(share, project); };
  return <>
    {secrets.length > 0 ? (
      <ul className="divide-y divide-hairline">
        {secrets.map((secret) => (
          <li key={secret.name} className={`${SETTING} min-h-12!`}>
            <div className="min-w-48 flex-1">
              <p className="truncate font-mono text-[12px] text-fg">{secret.name}</p>
              <p className="mt-0.5 text-xs text-fg-secondary">{setWords(secret)}</p>
            </div>
            {canEdit && asking?.name !== secret.name && <>
              <Button size="sm" variant="plain" disabled={!!busy} aria-label={`Replace ${secret.name}`} onClick={() => ask({ kind: "replace", name: secret.name })}>Replace</Button>
              <Button size="sm" variant="plain" disabled={!!busy} aria-label={`Delete ${secret.name}`} onClick={() => ask({ kind: "delete", name: secret.name })}><Trash2 size={13} aria-hidden />Delete</Button>
            </>}
            {asking?.name === secret.name && <Question asking={asking} busy={busy === secret.name} cancel={() => ask(null)}
              confirm={async (value) => {
                const done = asking.kind === "delete"
                  ? await store.teamSetup.removeSecret(share, project, secret.name)
                  : await store.teamSetup.setSecret(share, project, secret.name, value);
                if (done) setAsking(null);
                return done;
              }} />}
            {problem?.id === secret.name && <p role="alert" className="basis-full text-xs text-danger">{problem.words}</p>}
          </li>
        ))}
      </ul>
    ) : <p className="px-4 py-4 text-fg-secondary">No secrets yet.</p>}
    {canEdit && secrets.length < SECRET_LIMITS.perProject && <NewSecret share={share} project={project} names={secrets.map((each) => each.name)} busy={busy}
      problem={problem && !secrets.some((each) => each.name === problem.id) ? problem.words : null} />}
  </>;
}

function setWords(secret: TeamSecret): string {
  const when = secret.updatedAt ? ago(secret.updatedAt) : "";
  return [`Set by ${secret.setByName ?? "a teammate"}${when ? ` ${when}` : ""}`, secret.onComputers && "editors’ computers may have it"].filter(Boolean).join(", ");
}

/** Replace or delete, asked in the secret's row. */
function Question({ asking, busy, cancel, confirm }: {
  asking: Asking; busy: boolean; cancel: () => void; confirm: (value: string) => Promise<boolean>;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(false);
  const replacing = asking.kind === "replace";
  const question = replacing ? `Replace ${asking.name}?` : `Delete ${asking.name}?`;
  return (
    <form role="group" aria-label={question} autoComplete="off" className="flex basis-full flex-wrap items-center gap-2 rounded-control bg-surface-content px-3 py-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || (replacing && !typed)) return;
        await confirm(field.current?.value ?? "");
      }}>
      <div className="min-w-48 flex-1 basis-full">
        <p className="text-fg">{question}</p>
        <p className="mt-0.5 text-xs text-fg-secondary">
          {replacing ? "Cloud runs that start after this get the new value. The old one can’t be brought back."
            : "Cloud runs that start after this don’t get it. The value can’t be brought back."}
        </p>
      </div>
      {replacing && <ValueField field={field} label={`New value for ${asking.name}`} disabled={busy} autoFocus onTyped={setTyped} />}
      <Button type="submit" size="sm" variant={replacing ? "quiet" : "destructive"} disabled={busy || (replacing && !typed)}>
        {busy ? (replacing ? "Replacing…" : "Deleting…") : replacing ? "Replace" : "Delete"}
      </Button>
      <Button size="sm" variant="plain" disabled={busy} autoFocus={!replacing} onClick={cancel}>Cancel</Button>
    </form>
  );
}

function NewSecret({ share, project, names, busy, problem }: { share: string; project: string; names: string[]; busy: string | null; problem: string | null }) {
  const [, store] = useStore();
  const [name, setName] = useState("");
  const [typed, setTyped] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const local = name ? secretNameProblem(name) ?? (names.includes(name) ? `${name} is set already. Use Replace beside it.` : null) : null;
  return (
    <form aria-label="Set a secret" autoComplete="off" className={SETTING}
      onSubmit={async (event) => {
        event.preventDefault();
        const input = field.current;
        if (!name || local || busy || !input?.value) return;
        if (await store.teamSetup.setSecret(share, project, name, input.value)) { input.value = ""; setName(""); setTyped(false); }
      }}>
      <input aria-label="Secret’s name" className={`${FIELD} w-44 font-mono`} placeholder="API_SECRET" value={name} disabled={!!busy} maxLength={SECRET_LIMITS.name}
        spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => setName(event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))} />
      <ValueField field={field} label="Secret’s value" disabled={!!busy} onTyped={setTyped} />
      <Button type="submit" size="sm" disabled={!!busy || !name || !typed || !!local}>Set</Button>
      {(local ?? problem) && <p role="alert" className="basis-full text-xs text-danger">{local ?? problem}</p>}
    </form>
  );
}

/** The field a value is typed in, masked. The value stays in the field itself; the page only knows whether there is one. */
function ValueField({ field, label, disabled, autoFocus, onTyped }: {
  field: RefObject<HTMLInputElement | null>; label: string; disabled: boolean; autoFocus?: boolean; onTyped: (typed: boolean) => void;
}) {
  const [refused, setRefused] = useState(false);
  return <>
    <input ref={field} type="password" aria-label={label} autoComplete="new-password" spellCheck={false} autoFocus={autoFocus} disabled={disabled}
      className={`${FIELD} min-w-0 flex-1 font-mono`} placeholder="Value"
      onChange={(event) => { setRefused(false); onTyped(event.target.value !== ""); }}
      onPaste={(event) => {
        // A one-line field drops line breaks, so a key with several lines would be saved broken.
        if (!severalLines(event.clipboardData.getData("text"))) return;
        event.preventDefault();
        setRefused(true);
      }} />
    {refused && <p role="alert" className="order-last basis-full text-xs text-danger">That value has several lines, which this field can’t keep, so it wasn’t pasted. Encode it on one line first.</p>}
  </>;
}
