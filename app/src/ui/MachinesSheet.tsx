// Terminal on another machine: the computers the person already reaches with `ssh name`. A row opens a terminal there,
// its shell or an agent's own program; the form keeps one more, or gives a kept one another address. Nothing here asks for a password: ssh itself does, in the
// terminal, when the machine wants one. What Vix Code can't protect there is said before anything opens.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Button, DIALOG, FIELD, ICON_TRIGGER_SM, SCRIM, Select, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { Bot, Pencil, Plus, Server, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";

import { agentName } from "../model/agents.ts";
import { THIS_HOST } from "../model/words.ts";
import { newMachineTerminal } from "../terminal/actions.ts";
import { machineStore, terminalSessions } from "../terminal/live.ts";
import { formOf, machineAddress, type Machine, type MachineForm } from "../terminal/machines.ts";
import { TERMINAL_AGENTS } from "../terminal/presets.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { useStore } from "./useStore.ts";

const EMPTY: MachineForm = { host: "", user: "", port: "", folder: "" };
const SHELL = "shell";
const FIELDS: readonly { key: keyof MachineForm; label: string; example: string; wide?: boolean }[] = [
  { key: "host", label: "Name", example: "build-box", wide: true },
  { key: "user", label: "User", example: "From your ssh settings" },
  { key: "port", label: "Port", example: "From your ssh settings" },
  { key: "folder", label: "Folder", example: "~/code/acme", wide: true },
];

/** What a machine is reached with, to add one or change it. */
function Fields({ form, onChange }: { form: MachineForm; onChange: (form: MachineForm) => void }) {
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-3">
      {FIELDS.map(({ key, label, example, wide }) => (
        <label key={key} className={`flex min-w-0 flex-col gap-1 text-xs text-fg-secondary ${wide ? "col-span-2" : ""}`}>
          <span>{label}{key === "host" ? <span className="text-fg-tertiary"> · what you type after ssh</span> : key === "folder" ? <span className="text-fg-tertiary"> · where terminals start there, if not the home folder</span> : null}</span>
          <input className={`${FIELD} w-full`} value={form[key]} placeholder={example} autoFocus={key === "host"} spellCheck={false} autoComplete="off" autoCapitalize="off"
            inputMode={key === "port" ? "numeric" : undefined} maxLength={255}
            onChange={(event) => onChange({ ...form, [key]: event.target.value })} />
        </label>
      ))}
    </div>
  );
}

export function MachinesSheet() {
  useSyncExternalStore(machineStore.subscribe, machineStore.version);
  // Only while it's open: the focus trap and the focus it gives back belong to one opening.
  return machineStore.sheet().open ? <Sheet /> : null;
}

function Sheet() {
  const [, store] = useStore();
  useSyncExternalStore(machineStore.subscribe, machineStore.version);
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const machines = machineStore.list();
  const { busy, error } = machineStore.sheet();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [start, setStart] = useState(SHELL);
  const [removing, setRemoving] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  /** The one whose Edit has the keyboard back once its form is gone. */
  const [edited, setEdited] = useState<string | null>(null);
  useEffect(() => { void machineStore.load(); }, []);
  const showForm = (adding || !machines.length) && !editing;
  const close = () => machineStore.show(false);
  const alert = useRef<HTMLParagraphElement>(null);
  // In a short window the sheet scrolls: a refusal comes into view with it.
  useEffect(() => { if (error) alert.current?.scrollIntoView({ block: "nearest" }); }, [error]);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!(await machineStore.add(form))) return;
    setForm(EMPTY);
    setAdding(false);
  };
  const edit = (machine: Machine) => {
    machineStore.say(null);
    setRemoving(null);
    setAdding(false);
    setForm(formOf(machine.address));
    setEditing(machine.id);
  };
  const endEdit = () => {
    machineStore.say(null);
    setForm(EMPTY);
    setEdited(editing);
    setEditing(null);
  };
  const saveEdit = async (event: FormEvent, machine: Machine) => {
    event.preventDefault();
    if (!(await machineStore.edit(machine.id, form))) return;
    endEdit();
    await terminalSessions.refreshAddresses();
  };
  const open = async (machine: Machine) => {
    const problem = await newMachineTerminal(store, machine.id, start === SHELL ? null : start);
    if (problem) machineStore.say(problem);
    else close();
  };
  const remove = async (machine: Machine) => {
    setRemoving(null);
    if (await machineStore.remove(machine.id)) terminalSessions.dropMachine(machine.id);
  };

  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="machines-title" aria-describedby="machines-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[12vh] left-1/2 max-h-[80vh] -translate-x-1/2 overflow-y-auto ${DIALOG} w-[min(560px,calc(100vw-48px))]`}>
        <h2 id="machines-title" className={SHEET_TITLE}>Another machine</h2>
        <p id="machines-body" className={`mt-1.5 ${SHEET_TEXT}`}>
          For a computer you already reach with ssh. Vix Code runs {THIS_HOST.inSentence}’s own ssh with your settings and keys, and never asks for or keeps a password.
        </p>
        <p className="mt-2 text-[13px] leading-5 text-fg">
          In a terminal, programs there run as you, with your rights on that machine. Vix Code’s permission rules, sandbox and review don’t apply to them, and an agent uses the sign-in you made there. Agents runs requests on another Mac under those rules instead.
        </p>

        {machines.length > 0 && (
          <section aria-label="Your machines" className="mt-5">
            <div className="flex items-center justify-between gap-2 pb-2">
              <span className="text-xs font-medium text-fg-secondary">Your machines</span>
              <span className="flex items-center gap-2 text-xs text-fg-secondary">
                Start with
                <Select size="sm" label="What the terminal starts with" value={start} onChange={setStart}
                  options={[{ value: SHELL, label: "Shell" }, ...TERMINAL_AGENTS.map((agent) => ({ value: agent, label: agentName(agent), group: "An agent installed there" }))]} />
              </span>
            </div>
            <ul className="border-t border-hairline">
              {machines.map((machine) => (
                <li key={machine.id} className="flex min-h-11 items-center gap-2.5 border-b border-hairline py-1.5">
                  {editing !== machine.id && <Server size={14} aria-hidden className="shrink-0 text-fg-secondary" />}
                  {editing === machine.id ? (
                    <form aria-label={`Edit ${machine.address.host}`} className="min-w-0 flex-1 py-2" onSubmit={(event) => void saveEdit(event, machine)}>
                      <Fields form={form} onChange={setForm} />
                      {terminalSessions.pages().some((page) => page.machine === machine.id) && (
                        <p className="mt-3 text-xs leading-5 text-fg-secondary">
                          Terminals already open on {machine.address.host} stay on the address they started with, and so do their ports. Reconnect opens them at the new one.
                        </p>
                      )}
                      <div className="mt-3 flex justify-end gap-2">
                        <Button size="sm" variant="plain" onClick={endEdit}>Cancel</Button>
                        <Button type="submit" size="sm" variant="primary" disabled={busy || !form.host.trim()}>Save</Button>
                      </div>
                    </form>
                  ) : removing === machine.id ? <>
                    <span className="min-w-0 flex-1 text-xs text-fg">Remove {machine.address.host}? Its terminals close, and what runs in them ends. Agents there stop, and Vix Code’s folder stays in your home folder there.</span>
                    <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove(machine)}>Remove</Button>
                    <Button size="sm" autoFocus onClick={() => setRemoving(null)}>Keep</Button>
                  </> : <>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] text-fg" title={machineAddress(machine.address)}>{machineAddress(machine.address)}</span>
                      <span className={`block truncate text-fg-tertiary ${machine.address.folder ? "font-mono text-[11px]" : "text-xs"}`}>{machine.address.folder ?? "Home folder"}</span>
                    </span>
                    <Button size="sm" variant="plain" onClick={() => { close(); store.show({ kind: "machine", id: machine.id }); }} aria-label={`Agents on ${machine.address.host}`}><Bot size={12} aria-hidden />Agents</Button>
                    <Button size="sm" onClick={() => void open(machine)} aria-label={`Open a terminal on ${machine.address.host}`}><SquareTerminal size={12} aria-hidden />Open</Button>
                    <Tooltip content="Edit"><button type="button" className={ICON_TRIGGER_SM} aria-label={`Edit ${machine.address.host}`} autoFocus={edited === machine.id} onClick={() => edit(machine)}>
                      <Pencil size={13} aria-hidden />
                    </button></Tooltip>
                    <Tooltip content="Remove"><button type="button" className={ICON_TRIGGER_SM} aria-label={`Remove ${machine.address.host}`} onClick={() => setRemoving(machine.id)}>
                      <X size={13} aria-hidden />
                    </button></Tooltip>
                  </>}
                </li>
              ))}
            </ul>
          </section>
        )}

        {showForm ? (
          <form aria-label="Add a machine" className="mt-5" onSubmit={(event) => void add(event)}>
            <Fields form={form} onChange={setForm} />
            <div className="mt-3 flex justify-end gap-2">
              {machines.length > 0 && <Button size="sm" variant="plain" onClick={() => { setAdding(false); machineStore.say(null); }}>Cancel</Button>}
              <Button type="submit" size={machines.length ? "sm" : "md"} variant={machines.length ? "quiet" : "primary"} disabled={busy || !form.host.trim()}>
                <Plus size={13} aria-hidden />Add machine
              </Button>
            </div>
          </form>
        ) : !editing && (
          <Button size="sm" variant="plain" className="mt-2 -ml-2" onClick={() => setAdding(true)}><Plus size={13} aria-hidden />Add a machine</Button>
        )}

        {error && <p ref={alert} role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
        <div className={SHEET_ACTIONS}><Button onClick={close}>Close</Button></div>
      </div>
    </div>
  );
}
