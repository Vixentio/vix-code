// Agents on another Mac over SSH (docs/remote-agents.md): the machine's page (its state, a new request, its requests), a
// request's page (the conversation, its cards, its changes), the sheets for setting up and removing, and the sidebar's
// rows. Everything here goes through `remoteStore`, by machine and thread together: no local request, project, file or
// terminal pane is reached from these pages, and what isn't offered there is said rather than shown.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { BusyRing, Button, DIALOG, FIELD, ICON_TRIGGER, Menu, MenuItem, OBJECT, SCRIM, Segmented, Select, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE, StateGlyph, StatusDot } from "@vixentio/ui";
import { ArrowLeft, CircleCheck, Copy, Ellipsis, Server, SquareTerminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { agentName, DEFAULT_AGENT } from "../model/agents.ts";
import { changedFiles, changeLetter, parseUnifiedDiff, splitPath, type ChangeList } from "../model/diff.ts";
import { isRunning, openQuestions, type ChatItem } from "../model/thread.ts";
import { parseRewind, parseTurns, rewindBlocker, turnLine, type LaneTurns, type RewindOutcome } from "../model/turns.ts";
import { ago, MODES, THIS_HOST, type ModeID } from "../model/words.ts";
import { remoteStore } from "../remote/live.ts";
import { remoteTitle, remoteWord, resumes, type RemoteAnswer, type RemoteRef, type RemoteRequest } from "../remote/remotes.ts";
import { newMachineTerminal } from "../terminal/actions.ts";
import { machineHost, machineStore } from "../terminal/live.ts";
import { machineAddress } from "../terminal/machines.ts";
import { askTitle } from "./agentRow.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { AskRow, Dock } from "./Asks.tsx";
import { HeadFold, SECTION, SECTION_HEAD } from "./SectionHead.tsx";
import { Voice } from "./Voice.tsx";
import { COMPOSER_CONTROL, Composer } from "./Composer.tsx";
import { DiffLines } from "./DiffLines.tsx";
import { useDialogFocus } from "./dialogFocus.ts";
import { MessageTime, Stream, ToolRow } from "./Events.tsx";
import { InlineMarkdown, Markdown, OwnWords, useCopy } from "./Markdown.tsx";
import { TreeItem, useFold } from "./Tree.tsx";
import { rowName } from "./treeKeys.ts";
import { useStore } from "./useStore.ts";

const useRemotes = () => useSyncExternalStore(remoteStore.subscribe, remoteStore.version);
const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
const COLUMN = "mx-auto w-full max-w-[1240px]";
const HEADING = "text-xs font-medium text-fg-secondary";

/** Looks again and connects when the engine is there: Connect and Reconnect. */
async function connect(machine: string) {
  await remoteStore.look(machine);
  if (remoteStore.machine(machine).phase === "off") await remoteStore.connect(machine);
}

function OpenTerminal({ machine, onProblem }: { machine: string; onProblem: (words: string | null) => void }) {
  const [, store] = useStore();
  return <Button variant="plain" onClick={() => void newMachineTerminal(store, machine, null).then(onProblem)}><SquareTerminal size={14} aria-hidden />Terminal</Button>;
}

// MARK: The machine's page

export function MachinePage({ machine }: { machine: string }) {
  const [, store] = useStore();
  useRemotes();
  useSyncExternalStore(machineStore.subscribe, machineStore.version);
  useEffect(() => { void remoteStore.open(machine); }, [machine]);
  const [problem, setProblem] = useState<string | null>(null);
  const saved = machineStore.machine(machine);
  const { phase, order, requests, seen } = remoteStore.machine(machine);
  if (!saved) return <p className="px-6 py-6 text-fg-secondary">This machine isn’t in your list any more.</p>;
  const host = saved.address.host;
  return (
    <div className="h-full overflow-y-auto px-6 py-6">
      <div className={COLUMN}>
        <header className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h1 className="title-pane truncate">{host}</h1>
            <p className="mt-1 truncate text-fg-secondary">{machineAddress(saved.address) === host ? "Your machine over ssh" : machineAddress(saved.address)}</p>
          </div>
          <OpenTerminal machine={machine} onProblem={setProblem} />
          {(phase === "on" || phase === "off" || phase === "away") && (
            <Menu label={`${host} actions`} triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={16} />} place="below-right" width="w-56">
              {phase === "on" && <MenuItem onClick={() => void remoteStore.disconnect(machine)}>Disconnect</MenuItem>}
              <MenuItem onClick={() => remoteStore.showSheet({ machine, what: "remove" })}>Remove the engine there…</MenuItem>
            </Menu>
          )}
        </header>
        {problem && <p role="alert" className="mt-3 text-danger">{problem}</p>}
        <MachineState machine={machine} host={host} />
        {phase === "on" && <NewRemoteRequest machine={machine} host={host} folder={saved.address.folder ?? ""} />}
        {order.length > 0 && (
          <section aria-label="Requests" className="mt-8">
            <h2 className={HEADING}>Requests on {host}{phase !== "on" && seen ? ` · as of ${ago(seen)}` : ""}</h2>
            <ul className="mt-2 border-t border-hairline">
              {order.map((id) => <RequestRow key={id} request={requests[id]!} open={() => store.show({ kind: "remote", machine, thread: id })} />)}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function RequestRow({ request, open }: { request: RemoteRequest; open: () => void }) {
  const state = remoteWord(remoteStore.machine(request.ref.machine), request);
  return (
    <li className="border-b border-hairline">
      <button type="button" onClick={open} className="flex min-h-11 w-full items-center gap-2.5 rounded-row px-1 text-left hover:bg-hover">
        <StateGlyph kind={state.tone} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-fg">{remoteTitle(request.thread)}</span>
          <span className="truncate font-mono text-[11px] text-fg-tertiary">{request.folder ?? request.thread.projectName}</span>
        </span>
        <span className="shrink-0 text-xs text-fg-secondary">{state.word}</span>
      </button>
    </li>
  );
}

/** Where the machine stands, and the one thing to press. Connected says it quietly, with what ends when it goes. */
function MachineState({ machine, host }: { machine: string; host: string }) {
  const { phase, words, percent } = remoteStore.machine(machine);
  const box = (children: ReactNode, action?: ReactNode) => (
    <div className={`${OBJECT} mt-5 flex flex-wrap items-center gap-x-4 gap-y-3 p-4`}>
      <div className="min-w-[16rem] flex-1 text-[13px] leading-5">{children}</div>{action}
    </div>
  );
  const busy = (text: string) => box(<p role="status" className="flex items-center gap-2 text-fg-secondary"><BusyRing />{text}</p>);
  switch (phase) {
    case "new": case "looking": return busy(`Asking ${host} what it is…`);
    case "copying": return busy(`Copying the engine to ${host}, ${percent}%`);
    case "connecting": return busy(`Starting the engine on ${host}…`);
    case "removing": return busy(`Removing the engine from ${host}…`);
    case "refused": return box(<p>{words}</p>);
    case "setUp": return box(<>
      <p className="font-medium text-fg">Run agents on {host}</p>
      <p className="mt-1 text-fg-secondary">They work under the same permission modes as here, and their changes come back to Review. It takes a one-time set up for this version of Vix Code.</p>
    </>, <Button variant="primary" onClick={() => remoteStore.showSheet({ machine, what: "setUp" })}>Set up…</Button>);
    case "off": return box(<p className="text-fg-secondary">Not connected. No agents run on {host} for Vix Code now.</p>,
      <Button variant="primary" onClick={() => void connect(machine)}>Connect</Button>);
    case "away": return box(<>
      <p role="alert" className="font-medium text-fg">{host} can’t be reached</p>
      <p className="mt-1 text-fg-secondary">{words ?? "The connection ended."} An agent that was working there stops within five minutes. Its changes so far stay there.</p>
    </>, <Button variant="primary" onClick={() => void connect(machine)}>Reconnect</Button>);
    case "on": return (
      <p className="mt-4 flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary">
        <StatusDot tone="review" word="Connected" />
        <span>Agents there stop when this connection ends or Vix Code quits. Their changes are kept.</span>
      </p>
    );
  }
}

function NewRemoteRequest({ machine, host, folder: usual }: { machine: string; host: string; folder: string }) {
  const [, store] = useStore();
  const { agents } = remoteStore.machine(machine);
  const draft = remoteStore.draft(machine);
  const folder = draft.folder || usual;
  const [mode, setMode] = useState<ModeID>("auto");
  const [picked, setPicked] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const agent = agents.find((each) => each.kind === picked) ?? agents.find((each) => each.kind === DEFAULT_AGENT) ?? agents[0];
  if (!agent) return (
    <p className="mt-6 text-fg-secondary">No agent that Vix Code runs is installed on {host}. Install one there, such as Claude Code, then disconnect and connect again.</p>
  );
  // One that never asks can't be told to ask each time.
  const modes: ModeID[] | undefined = agent.asksFirst ? undefined : MODES.map((each) => each.id).filter((id) => id !== "alwaysAsk");
  const chosen = modes && !modes.includes(mode) ? "auto" : mode;
  const send = (text: string): boolean => {
    if (!folder.trim()) {
      setRefusal(`Enter the project folder on ${host}.`);
      return false;
    }
    setRefusal(null);
    const ref = remoteStore.start(machine, { folder: folder.trim(), instruction: text.trim(), mode: chosen, agent: agent.kind }, (words) => {
      // Back to the form with the words and why; only if the person is still looking at that request.
      const { view } = store.get();
      refused.set(machine, words);
      remoteStore.setDraft(machine, { folder, text });
      if (view.kind === "remote" && ref && view.thread === ref.thread) store.show({ kind: "machine", id: machine });
    });
    if (!ref) return false;
    refused.delete(machine);
    remoteStore.setDraft(machine, { folder, text: "" });
    store.show({ kind: "remote", ...ref });
    return true;
  };
  const problem = refusal ?? refused.get(machine);
  return (
    <section aria-label="New request" className="mt-6">
      <label className="flex flex-col gap-1 text-xs text-fg-secondary">
        <span>Project folder on {host}</span>
        <input className={`${FIELD} w-full font-mono text-xs`} value={folder} placeholder="~/code/acme" spellCheck={false} autoComplete="off" autoCapitalize="off" maxLength={512}
          onChange={(event) => remoteStore.setDraft(machine, { folder: event.target.value })} />
      </label>
      <div className="mt-3">
        <Composer placeholder="Describe the change…" requestBox disabled={false} runOn={null} maxLength={20_000}
          draft={{ text: draft.text, edit: (text) => remoteStore.setDraft(machine, { text }) }}
          mode={chosen} chooseMode={setMode} modes={modes} onSend={send}
          agentControls={<Select label="Agent" value={agent.kind} onChange={setPicked} triggerClassName={COMPOSER_CONTROL}
            trigger={<><ProductMark kind={agent.kind} size={13} />{agent.name}</>} options={agents.map((each) => ({ value: each.kind, label: each.name }))} />} />
      </div>
      {problem && <p role="alert" className="mt-2 text-danger">{problem}</p>}
      <p className="mt-2 px-3 text-xs leading-[18px] text-fg-tertiary">
        The folder is one on {host}, never one here. The agent works in its own copy there, with the sign-ins that are on {host}.
      </p>
    </section>
  );
}
/** Why the last start of each machine was refused, until the next one. */
const refused = new Map<string, string>();

// MARK: A request there

export function RemoteRequestPage({ machine, thread: id }: RemoteRef) {
  const [, store] = useStore();
  useRemotes();
  const ref = useMemo(() => ({ machine, thread: id }), [machine, id]);
  const request = remoteStore.request(ref);
  const { phase, seen } = remoteStore.machine(machine);
  const [tab, setTab] = useState<"conversation" | "changes">("conversation");
  const [removing, setRemoving] = useState(false);
  const host = machineHost(machine);
  const back = () => store.show({ kind: "machine", id: machine });
  if (!request) return (
    <div className="px-6 py-6"><p className="text-fg-secondary">This request isn’t in Vix Code any more.</p><Button className="mt-4" onClick={back}>Back to {host}</Button></div>
  );
  const { thread, gone } = request;
  const on = phase === "on" && !gone;
  const state = remoteWord(remoteStore.machine(machine), request);
  const mode = MODES.find((each) => each.id === request.mode);
  const facts = [`On ${host}`, request.folder ?? thread.projectName, agentName(thread.agent ?? DEFAULT_AGENT), mode?.word].filter(Boolean).join(" · ");
  const remove = async () => {
    setRemoving(false);
    if (await remoteStore.remove(ref)) back();
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline px-6 py-3">
        <Tooltip><button type="button" className={ICON_TRIGGER} aria-label={`Back to ${host}`} onClick={back}><ArrowLeft size={15} aria-hidden /></button></Tooltip>
        <div className="min-w-[14rem] flex-1">
          <h1 className="truncate text-[13px] font-medium text-fg">{remoteTitle(thread)}</h1>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-secondary"><Server size={12} aria-hidden className="shrink-0" /><span className="truncate" title={facts}>{facts}</span></p>
        </div>
        <div className="ml-auto flex items-center gap-3">
          <span role="status"><StatusDot tone={state.tone} word={state.word} /></span>
          <Segmented label="Show" value={tab} onChange={setTab} options={[{ value: "conversation", label: "Conversation" }, { value: "changes", label: thread.task?.files ? `Changes ${thread.task.files}` : "Changes" }]} />
          {on && isRunning(thread) && thread.task && <Button disabled={thread.stopping} onClick={() => void remoteStore.stop(ref)}>{thread.stopping ? "Stopping…" : "Stop"}</Button>}
          <Menu label="Request actions" triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={16} />} place="below-right" width="w-48">
            <MenuItem disabled={phase !== "on"} onClick={() => setRemoving(true)}>Remove request…</MenuItem>
          </Menu>
        </div>
      </header>
      {removing && (
        <div role="alertdialog" aria-label="Remove request" className="flex flex-wrap items-center gap-2 border-b border-hairline px-6 py-2.5 text-[13px]">
          <span className="min-w-0 flex-1">{gone ? "Take this request off the list?" : `Remove this request? Its copy on ${host} goes with it, and changes you haven’t taken from there are lost.`}</span>
          <Button size="sm" variant="danger" onClick={() => void remove()}>Remove</Button>
          <Button size="sm" autoFocus onClick={() => setRemoving(false)}>Keep</Button>
        </div>
      )}
      {!on && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline bg-surface-raised px-6 py-2.5 text-[13px] text-fg-secondary">
          <span className="min-w-[16rem] flex-1">{gone && phase === "on" ? `Vix Code’s engine on ${host} doesn’t have this request. This is what was last seen of it.`
            : phase === "connecting" || phase === "looking" ? `Connecting to ${host}…`
            : `Not connected to ${host}. This is ${seen ? `from ${ago(seen)}` : "what was last seen"}${isRunning(thread) ? ", when the agent was working. Whether it still is isn’t known; it stops within five minutes of losing the connection" : ""}.`}</span>
          {phase !== "on" && <Button size="sm" disabled={phase === "connecting" || phase === "looking"} onClick={() => (phase === "setUp" || phase === "refused" ? back() : void connect(machine))}>{phase === "setUp" || phase === "refused" ? `Open ${host}` : "Reconnect"}</Button>}
        </div>
      )}
      {tab === "changes" ? <Changes key={id} request={request} on={on} host={host} /> : <Conversation request={request} on={on} host={host} />}
    </div>
  );
}

/** How many of a long conversation's rows are drawn before the person asks for more. */
const SHOWN = 200;

function Conversation({ request, on, host }: { request: RemoteRequest; on: boolean; host: string }) {
  const { ref, thread } = request;
  const [more, setMore] = useState(1);
  const running = isRunning(thread) && on;
  const items = thread.items.slice(-SHOWN * more);
  const questions = openQuestions(thread);
  const plan = thread.task?.attention === "planApproval" ? thread.task.plan : null;
  const waiting = !thread.task;
  return (
    <>
      <Stream>
        <ul className={`${COLUMN} flex flex-col gap-3 pt-[26px] pb-6 pl-7`}>
          {items.length < thread.items.length && <li><Button size="sm" variant="plain" onClick={() => setMore(more + 1)}>Show earlier</Button></li>}
          {items.map((item, index) => <Row key={item.kind + item.id} item={item} active={running} first={index === 0 || items[index - 1]!.kind === "you"} />)}
          {running && !questions.length && !plan && <li role="status" className="flex items-center gap-2 text-[13px] text-fg-secondary"><BusyRing />{waiting ? `Making a copy on ${host}…` : "Working"}</li>}
          {plan && (
            <li className={`${OBJECT} p-4`} aria-label="Plan">
              <h2 className="title-section">Plan</h2>
              {plan.goals.length > 0 && <ul className="mt-1.5 list-disc pl-5">{plan.goals.map((goal, index) => <li key={index}><InlineMarkdown text={goal} /></li>)}</ul>}
              <ol className="mt-2 flex flex-col gap-1.5">
                {plan.changes.map((change, index) => (
                  <li key={index}><InlineMarkdown text={change.description} />{change.files.length > 0 && <span className="ml-1 font-mono text-xs text-fg-tertiary">{change.files.join(", ")}</span>}</li>
                ))}
              </ol>
              <div className="mt-3 flex justify-end gap-2">
                <Button disabled={!on || thread.stopping} onClick={() => void remoteStore.stop(ref)}>Cancel</Button>
                <Button variant="primary" disabled={!on} onClick={() => void remoteStore.approvePlan(ref)}>Approve plan</Button>
              </div>
            </li>
          )}
        </ul>
      </Stream>
      <div className="px-6 pb-4">
        <div className={COLUMN}>
          {resumes(request) && on && <p className="mb-2 flex items-center gap-3 px-3 text-xs text-fg-secondary"><span className="flex-1">The agent stopped. Go on where it was, or write what to do next.</span>
            <Button size="sm" onClick={() => void remoteStore.send(ref, "")}>Resume</Button></p>}
          {questions.length > 0 && <Questions remote={ref} questions={questions} on={on} />}
          <Composer placeholder={on ? "Reply, or ask for a change" : `Not connected to ${host}`} disabled={!on || waiting} runOn={null} mode={request.mode ?? undefined} maxLength={4_000}
            onSend={(text) => remoteStore.send(ref, text)} />
        </div>
      </div>
    </>
  );
}

/** `first`: it starts a stretch of the agent's own rows, so Vix Code is named over it. */
function Row({ item, active, first }: { item: ChatItem; active: boolean; first: boolean }) {
  switch (item.kind) {
    case "you": return (
      <li className="not-first:mt-3"><Voice you at={item.at} /><div className="selectable text-[14px] leading-[22px] whitespace-pre-wrap"><OwnWords text={item.text} /></div></li>
    );
    case "agent": return <li>{first && <Voice />}<span className="sr-only"><MessageTime at={item.at} /></span><Markdown className="selectable md-talk" text={item.text} /></li>;
    case "tool": return <li>{first && <Voice />}<ToolRow tool={item} active={active} /></li>;
    case "question": return item.resolved ? (
      <li className="flex min-h-7 items-center gap-2 text-[13px] text-fg-secondary"><CircleCheck size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
        <span className="shrink-0">Answered</span><span className="min-w-0 truncate text-fg">{item.summary}</span></li>
    ) : null;
    case "notice": return <li role={item.tone === "failed" ? "alert" : undefined} className={`selectable text-[13px] ${item.tone === "failed" ? "text-danger" : "text-fg-secondary"}`}>{item.text}</li>;
    case "turn": return <li className="flex items-center gap-3 text-xs text-fg-tertiary"><span aria-hidden className="h-px flex-1 bg-hairline" />Turn {item.number}<span aria-hidden className="h-px flex-1 bg-hairline" /></li>;
  }
}

function Questions({ remote, questions, on }: { remote: RemoteRef; questions: readonly Extract<ChatItem, { kind: "question" }>[]; on: boolean }) {
  const [shown, setShown] = useState<string | null>(null);
  const at = Math.max(0, questions.findIndex((question) => question.id === shown));
  const question = questions[at]!;
  return (
    <Dock key={question.id} label="Permission question" attached at={at} count={questions.length} onNext={() => setShown(questions[(at + 1) % questions.length]!.id)}>
      <Question remote={remote} question={question} on={on} />
    </Dock>
  );
}

function Question({ remote, question, on }: { remote: RemoteRef; question: Extract<ChatItem, { kind: "question" }>; on: boolean }) {
  const [busy, setBusy] = useState(false);
  const answer = (value: RemoteAnswer) => {
    setBusy(true);
    void remoteStore.answer(remote, question.id, value).finally(() => setBusy(false));
  };
  return (
    <AskRow title={<InlineMarkdown text={askTitle(question.summary, "Vix Code")} />} reason={question.reason && <InlineMarkdown text={question.reason} />}
      below={!on && <p className="mt-2 text-xs text-fg-secondary">It can be answered once {machineHost(remote.machine)} is connected again.</p>}>
      {question.offersAlwaysAllow && <Button variant="plain" disabled={busy || !on} onClick={() => answer("alwaysAllow")}>Always allow</Button>}
      <Button disabled={busy || !on} onClick={() => answer("deny")}>Deny</Button>
      <Button variant="primary" disabled={busy || !on} onClick={() => answer("allowOnce")}>Allow once</Button>
    </AskRow>
  );
}

// MARK: What it changed

const NONE = {}, NO_DRAFTS: never[] = [], nothing = () => {};
const WHY: Record<string, string> = { binary: "A binary file: no text to show.", tooLarge: "Too large to show here.", unavailable: "Its contents weren’t kept." };
/** The scope with every change; the others are a turn's number. */
const ALL = 0;

function Changes({ request, on, host }: { request: RemoteRequest; on: boolean; host: string }) {
  const { ref, thread } = request;
  const [turns, setTurns] = useState<LaneTurns | null>(null);
  const [scope, setScope] = useState(ALL);
  const [changes, setChanges] = useState<ChangeList | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [file, setFile] = useState<{ diff: string; reason: string | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const task = thread.task;
  // Read again when the agent's work moved on.
  const stamp = `${task?.state}:${task?.files}:${task?.added}:${task?.removed}:${thread.written.length}:${again}`;
  useEffect(() => {
    if (!on || !task) return;
    let live = true;
    void Promise.all([remoteStore.read(ref, scope === ALL ? { ask: "diff" } : { ask: "turnDiff", turn: scope }), remoteStore.read(ref, { ask: "turns" })]).then(([list, all]) => {
      if (!live) return;
      if ("problem" in list) { setProblem(list.problem); return; }
      setProblem(null);
      const read = changedFiles(list.answer);
      setChanges(read);
      setSelected((path) => (path && read.files.some((each) => each.path === path) ? path : read.files[0]?.path ?? null));
      if ("answer" in all) setTurns(parseTurns(all.answer));
    });
    return () => { live = false; };
  }, [ref, on, !task, scope, stamp]);
  useEffect(() => {
    if (!on || !selected) { setFile(null); return; }
    let live = true;
    void remoteStore.read(ref, scope === ALL ? { ask: "fileDiff", path: selected } : { ask: "turnFileDiff", turn: scope, path: selected }).then((read) => {
      if (!live) return;
      const { diff, reason } = "problem" in read ? { diff: "", reason: read.problem } : (read.answer ?? {}) as { diff?: unknown; reason?: unknown };
      setFile({ diff: typeof diff === "string" ? diff : "", reason: typeof reason === "string" ? WHY[reason] ?? reason : null });
    });
    return () => { live = false; };
  }, [ref, on, scope, selected, stamp]);
  const hunks = useMemo(() => parseUnifiedDiff(file?.diff ?? "").map((hunk, index) => ({ ...hunk, index })), [file]);
  if (!changes) return <p role="status" className="px-6 py-6 text-fg-secondary">{problem ?? (on && task ? "Reading the changes…" : on ? "No changes yet." : `The changes are on ${host}. Reconnect to see them.`)}</p>;
  const options = [{ value: ALL, label: "All changes" }, ...(turns?.turns ?? []).map((turn) => ({ value: turn.number, label: turnLine(turn) }))];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-6 py-2">
        <Select<number> size="sm" label="Which changes" value={scope} onChange={(next) => { setScope(next); setSelected(null); }} options={options} />
        <span className="ml-auto" />
        {on && turns && turns.turns.length > 0 && <GoBack key={scope} request={request} turns={turns} scope={scope} done={() => { setScope(ALL); setAgain(again + 1); }} />}
      </div>
      {problem && <p role="alert" className="px-6 py-2 text-danger">{problem}</p>}
      {changes.files.length === 0 ? <p className="px-6 py-6 text-fg-secondary">{isRunning(thread) ? "The agent is still working. Its changes show here when its turn ends." : "No files changed."}</p> : (
        <div className="flex min-h-0 flex-1">
          <ul aria-label="Changed files" className="w-60 shrink-0 overflow-y-auto border-r border-hairline p-2">
            {changes.files.map((each) => {
              const [folder, name] = splitPath(each.path);
              const { letter, word } = changeLetter(each.change);
              return (
                <li key={each.path}>
                  <button type="button" aria-current={each.path === selected || undefined} title={`${word} · ${each.path}`} onClick={() => setSelected(each.path)}
                    className={`flex h-7 w-full items-center gap-2 rounded-row px-2 text-left text-xs ${each.path === selected ? "bg-selection text-fg" : "text-fg-secondary hover:bg-hover"}`}>
                    <span className="min-w-0 flex-1 truncate"><span className="text-fg">{name}</span> <span className="text-fg-tertiary">{folder}</span></span>
                    <span aria-label={word} className="font-mono text-[11px] text-fg-tertiary">{letter}</span>
                  </button>
                </li>
              );
            })}
            {changes.truncated && <li className="px-2 py-1 text-xs text-fg-tertiary">More files changed than are listed here.</li>}
          </ul>
          <div className={`selectable min-w-0 flex-1 overflow-auto font-mono text-[length:var(--vx-code-size,12px)] leading-[1.6] ${on ? "" : "opacity-70"}`}>
            {file?.reason && <p className="px-4 py-3 font-sans text-fg-secondary">{file.reason}</p>}
            {file && !file.reason && !hunks.length && <p className="px-4 py-3 font-sans text-fg-secondary">No text changes to show.</p>}
            {selected && hunks.length > 0 && <DiffLines key={selected} path={selected} hunks={hunks} remarks={NONE} split={false} ignoreSpace={false} drafts={NO_DRAFTS} add={nothing} />}
          </div>
        </div>
      )}
      <TakeIt request={request} host={host} />
    </div>
  );
}

/** Back to how the copy was after the chosen turn (or before the first), after saying what that puts back. */
function GoBack({ request, turns, scope, done }: { request: RemoteRequest; turns: LaneTurns; scope: number; done: () => void }) {
  const [asked, setAsked] = useState<RewindOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const blocked = rewindBlocker({ lane: turns, unsupported: false, taskState: request.thread.task?.state ?? null, busy }, scope);
  const where = scope === ALL ? "the start" : `turn ${scope}`;
  const go = async (preview: boolean) => {
    setBusy(true);
    const read = await remoteStore.read(request.ref, { ask: "rewind", turn: scope, preview });
    setBusy(false);
    const outcome = "answer" in read ? parseRewind(read.answer) : null;
    setProblem("problem" in read ? read.problem : outcome ? null : "That didn’t work. Try again.");
    setAsked(preview ? outcome : null);
    if (!preview && outcome) done();
  };
  if (asked) return (
    <span className="flex flex-wrap items-center gap-2 text-xs">
      <span>Go back to {where}? {asked.restoredCount === 1 ? "1 file is" : `${asked.restoredCount} files are`} put back{asked.keptCount ? `, ${asked.keptCount} kept as changed since` : ""}.</span>
      <Button size="sm" variant="primary" disabled={busy} onClick={() => void go(false)}>Go back</Button>
      <Button size="sm" variant="plain" disabled={busy} onClick={() => setAsked(null)}>Cancel</Button>
    </span>
  );
  return <span className="flex items-center gap-2 text-xs">{problem && <span role="alert" className="text-danger">{problem}</span>}
    <Button size="sm" variant="plain" disabled={!!blocked} title={blocked ?? undefined} onClick={() => void go(true)}>Go back to {where}…</Button></span>;
}

/** Publish isn't offered for a request there, so its page says where the change is. */
function TakeIt({ request, host }: { request: RemoteRequest; host: string }) {
  const { copied, copy } = useCopy(request.copy ?? "");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-hairline px-6 py-2.5 text-xs text-fg-secondary">
      <span>Vix Code doesn’t publish from another machine. The change is on {host}{request.thread.branch ? <>, on the branch <code className="font-mono text-fg">{request.thread.branch}</code></> : null}, in its copy{request.copy ? ":" : "."}</span>
      {request.copy && <><code className="selectable min-w-0 truncate font-mono text-[11px] text-fg" title={request.copy}>{request.copy}</code>
        <Button size="sm" variant="plain" onClick={copy}><Copy size={12} aria-hidden />{copied ? "Copied" : "Copy path"}</Button></>}
    </div>
  );
}

// MARK: The sheets

/** Set up and Remove the engine there: what is copied or deleted, where, and what isn't, before anything happens. */
export function RemoteSheet() {
  useRemotes();
  const sheet = remoteStore.sheet();
  return sheet ? <Sheet key={sheet.machine + sheet.what} {...sheet} /> : null;
}

function Sheet({ machine, what }: { machine: string; what: "setUp" | "remove" }) {
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const host = machineHost(machine);
  const { look } = remoteStore.machine(machine);
  const close = () => remoteStore.showSheet(null);
  const facts: [string, ReactNode][] = what === "setUp" ? [
    ["What is copied", `Vix Code’s engine and its guard${look ? `, ${megabytes(look.size)}` : ""}. Nothing else.`],
    ["Where to", <code className="font-mono text-[11px] break-all" key="folder">{look?.folder ?? "~/.vix-code/engine"}</code>],
    ["What stays here", `Sign-ins, keys, variables and files of ${THIS_HOST.inSentence}. Agents there use the sign-ins on ${host}.`],
  ] : [
    ["What is deleted", <code className="font-mono text-[11px]" key="folder">~/.vix-code/engine</code>],
    ["What stays there", <>Your requests and their copies, in <code className="font-mono text-[11px]" key="data">~/.vix-code/data</code>. They show again after a new set up.</>],
  ];
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="remote-title"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[16vh] left-1/2 max-h-[76vh] -translate-x-1/2 overflow-y-auto ${DIALOG}`}>
        <h2 id="remote-title" className={SHEET_TITLE}>{what === "setUp" ? `Set up agents on ${host}` : `Remove the engine from ${host}?`}</h2>
        <p className={`mt-1.5 ${SHEET_TEXT}`}>{what === "setUp"
          ? "Vix Code copies its own engine there over ssh, checks that it arrived whole, and starts it. The engine is what keeps your permission modes and prepares Review. It runs only while Vix Code is connected."
          : `Agents working on ${host} stop first; their changes so far are kept.`}</p>
        <dl className="mt-4 border-t border-hairline text-[13px] leading-5">
          {facts.map(([term, value]) => (
            <div key={term} className="grid grid-cols-[8.5rem_1fr] gap-3 border-b border-hairline py-2.5"><dt className="text-fg-secondary">{term}</dt><dd className="min-w-0 text-fg">{value}</dd></div>
          ))}
        </dl>
        {what === "setUp" && <p className="mt-3 text-xs text-fg-secondary">A new version of Vix Code asks before it copies its engine again. You can remove it from this machine’s page.</p>}
        <div className={SHEET_ACTIONS}>
          <Button onClick={close}>Cancel</Button>
          {what === "setUp" ? <Button variant="primary" onClick={() => void remoteStore.setUp(machine)}>Copy and start</Button>
            : <Button variant="danger" onClick={() => void remoteStore.removeEngine(machine)}>Remove</Button>}
        </div>
      </div>
    </div>
  );
}

// MARK: The sidebar

/** The machines agents run on, after the projects: each with its requests, which are never among the projects' own. */
export function RemoteTree() {
  useRemotes();
  useSyncExternalStore(machineStore.subscribe, machineStore.version);
  return machineStore.list().filter((machine) => {
    const { phase, order } = remoteStore.machine(machine.id);
    return order.length > 0 || !["new", "refused"].includes(phase);
  }).map((machine) => <MachineItem key={machine.id} machine={machine.id} host={machine.address.host} />);
}

function MachineItem({ machine, host }: { machine: string; host: string }) {
  const [state, store] = useStore();
  const fold = useFold(`machine:${machine}`, true);
  const known = remoteStore.machine(machine);
  const { view } = state;
  const word = known.phase === "on" ? "Connected" : known.phase === "away" ? "Can’t be reached" : "Not connected";
  return (
    <TreeItem id={`machine:${machine}`} name={rowName(host, word)} title={`${host} · Agents over ssh · ${word}`} className={SECTION} rowClassName={`group ${SECTION_HEAD}`} fold={fold}
      current={view.kind === "machine" && view.id === machine} onActivate={() => store.show({ kind: "machine", id: machine })}
      row={<><span className="min-w-0 truncate">{host}</span>{known.order.length > 0 && <HeadFold fold={fold} />}
        {known.phase !== "on" && <span aria-hidden className="ml-auto shrink-0 pl-2">{word}</span>}</>}>
      {known.order.map((id) => {
        const request = known.requests[id]!;
        const status = remoteWord(known, request);
        const title = remoteTitle(request.thread);
        return (
          <TreeItem key={id} id={`remote:${machine}:${id}`} name={rowName(title, status.word)} title={`${title} · ${status.word} · on ${host}`}
            current={view.kind === "remote" && view.machine === machine && view.thread === id} onActivate={() => store.show({ kind: "remote", machine, thread: id })}
            row={<><StateGlyph kind={status.tone} /><span className="min-w-0 flex-1 truncate">{title}</span></>} />
        );
      })}
    </TreeItem>
  );
}
