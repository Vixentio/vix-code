import { useWindow } from "@vixentio/ui/window";
import { ArrowUp, Check, ChevronDown, Cloud, Folder, GitBranch, Laptop, Monitor, Paperclip, Plus, Server, ShieldCheck, Square } from "lucide-react";
import { Menu, MenuItem, PICKER_SM, Select } from "@vixentio/ui";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { RunOnState } from "../model/cloud.ts";
import { HERE } from "../model/computerNotes.ts";
import type { HostComputer } from "../model/computers.ts";
import { MODES, type ModeID } from "../model/words.ts";
import { CLOUD_HOST, HOST } from "./selectors.ts";
import { matchesShortcut, sends, shortcutText } from "./shortcuts.ts";
import { sideCommand } from "../model/laneControls.ts";
import { WORDS as ATTACHMENT_WORDS, type Attachment } from "../model/attachments.ts";
import { AttachmentChips, SecretFindings } from "./Attachments.tsx";
import { ComputerItem } from "./Computers.tsx";
import { receiveFile } from "../fileStore.ts";
import { MarkupSheet } from "./MarkupSheet.tsx";
import { useAttachments } from "./useAttachments.ts";
import { useStore } from "./useStore.ts";
import { insertPrompt, type TeamPrompt } from "../model/teamSetup.ts";
import { SlashList, useSlash } from "./SlashPrompts.tsx";
import { MentionList, useMention, type MentionSource } from "./Mentions.tsx";
import { insertMention } from "../model/mentions.ts";
import { stepHistory } from "../model/promptHistory.ts";
import { PromptHistoryIcon, PromptHistoryList, type PromptHistoryControl } from "./PromptHistory.tsx";
import { fitToWords, toMessageBox } from "./messageBox.ts";
import { useVoiceInput, VoiceButton, VoiceLine } from "./VoiceInput.tsx";

export type RunHost = "local" | "cloud" | "computer";

export interface RunOnProps {
  host: RunHost;
  /** `computer`: the other computer's key, with "computer". */
  onChoose?: (host: RunHost, computer?: string) => void;
  state?: RunOnState;
  cloudRegion?: string | null;
  /** The team project's other computers, and whose project they're shared with. */
  computers?: { list: readonly HostComputer[]; project: string; chosen: string | null };
  /** The person's own machines over ssh. Choosing one goes to its page with the words, since its folders are its own. */
  machines?: { list: readonly { id: string; host: string }[]; open: (machine: string) => void };
}

/** Where it runs. `inBox`: a control of the box's top row, as the project beside it is. */
export function RunOn({ runOn, inBox = false }: { runOn?: RunOnProps; inBox?: boolean }) {
  const [{ computerNotes }] = useStore();
  const note = computerNotes.notes[HERE];
  const host = runOn?.host ?? "local";
  const others = runOn?.computers;
  const chosen = host === "computer" ? others?.list.find((computer) => computer.key === others.chosen) : undefined;
  const label = host === "cloud" ? CLOUD_HOST : host === "computer" ? chosen?.label ?? "Another computer" : HOST;
  const Icon = host === "cloud" ? Cloud : host === "computer" ? Monitor : Laptop;

  if (!runOn?.onChoose) {
    return (
      <span className="flex h-6 items-center gap-1.5 whitespace-nowrap">
        <Icon size={13} aria-hidden /><span className="sr-only">Run on</span><span className="text-fg-secondary">{label}</span>
      </span>
    );
  }

  const localEnabled = runOn.state?.local.enabled ?? true;
  const localReason = runOn.state?.local.reason ?? null;
  const cloudEnabled = runOn.state?.cloud.enabled ?? false;
  const cloudReason = runOn.state?.cloud.reason ?? "Checking cloud runs…";
  const computersReason = runOn.state?.computers.reason ?? null;

  const choose = (next: RunHost, computer?: string) => runOn.onChoose?.(next, computer);

  return (
    <Menu place="above-left" width="w-80" panelLabel="Run on" panelClassName="max-h-[60vh] overflow-y-auto" label={`Run on: ${label}`} triggerClassName={inBox ? `${COMPOSER_CONTROL} text-fg-secondary hover:text-fg` : `${PICKER_SM} -ml-1.5 text-fg-secondary`}
      trigger={<><Icon size={13} aria-hidden />{!inBox && <span className="@max-[30rem]:hidden">Run on</span>}<span className={`max-w-48 truncate ${inBox ? "" : "text-fg"}`}>{label}</span><ChevronDown size={12} aria-hidden className={inBox ? "text-fg-tertiary" : ""} /></>}>
        <MenuItem role="menuitemradio" aria-checked={host === "local"} disabled={!localEnabled} onClick={() => choose("local")}>
          <Laptop size={14} className={`shrink-0 ${note ? "mt-0.5 self-start" : ""}`} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{HOST}</span>
            {note && <span className="text-xs text-fg-secondary">{note}</span>}
          </span>
          {host === "local" && <Check size={13} className="ml-auto shrink-0 text-accent" />}
        </MenuItem>
        {!localEnabled && localReason && (
          <p className="px-7 pb-1 text-xs leading-4 text-fg-tertiary">{localReason}</p>
        )}

        <MenuItem role="menuitemradio" aria-checked={host === "cloud"} disabled={!cloudEnabled} onClick={() => choose("cloud")}>
          <Cloud size={14} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{CLOUD_HOST}</span>
          {cloudEnabled && runOn.cloudRegion && (
            <span className="text-xs text-fg-tertiary">{runOn.cloudRegion}</span>
          )}
          {host === "cloud" && <Check size={13} className="ml-auto shrink-0 text-accent" />}
        </MenuItem>
        {!cloudEnabled && cloudReason && (
          <p className="px-7 pb-1 text-xs leading-4 text-fg-tertiary">{cloudReason}</p>
        )}

        <div className="mt-0.5 border-t border-hairline pt-0.5">
          {/* Each computer with its own state: one that can't take work now stays listed, saying why. */}
          <p className="truncate px-2 pt-1.5 pb-1 text-xs text-fg-tertiary">Other computers{others?.list.length ? ` for ${others.project}` : ""}</p>
          {computersReason ? <p className="px-2 pb-1.5 text-xs leading-4 text-fg-tertiary">{computersReason}</p> : others?.list.map((computer) => (
            <ComputerItem key={computer.key} computer={computer} chosen={chosen?.key === computer.key} choose={() => choose("computer", computer.key)} />
          ))}
        </div>
        {!!runOn.machines?.list.length && (
          <div className="mt-0.5 border-t border-hairline pt-0.5">
            <p className="px-2 pt-1.5 pb-1 text-xs text-fg-tertiary">Your machines over ssh</p>
            {runOn.machines.list.map((machine) => (
              <MenuItem key={machine.id} onClick={() => runOn.machines!.open(machine.id)}><Server size={14} aria-hidden className="shrink-0" /><span className="min-w-0 truncate">{machine.host}…</span></MenuItem>
            ))}
          </div>
        )}
    </Menu>
  );
}

interface Props {
  /** Whether the person is writing here, for the others in the request: true at each change, false once it's empty. */
  onTyping?: (typing: boolean) => void;
  fileLane?: string;
  placeholder: string;
  model?: string | null;
  mode?: ModeID;
  chooseMode?: (mode: ModeID) => void;
  /** The modes there are to choose from (another computer's own list); absent: all of them. */
  modes?: readonly ModeID[];
  /** Where the words go; null for words that aren't a run's (guidance on a teammate's request). */
  runOn?: RunOnProps | null;
  /** The agent (a picker for a new request, the lane's agent when steering) and its model. */
  agentControls?: ReactNode;
  extraControls?: ReactNode;
  /** The box's top row, over the words: what they are about (a new request's project, start and computer). */
  head?: ReactNode;
  /** Further rows of the + menu, which then holds Attach and Earlier messages too; absent: those are buttons. */
  more?: ReactNode;
  disabled: boolean;
  /** While `disabled`, the next message can still be written: only sending it waits. */
  writable?: boolean;
  secondary?: boolean;
  requestBox?: boolean;
  maxLength?: number;
  draft?: { text: string; edit: (text: string) => void };
  /** The box takes attachments: pasted pictures, dropped files and Attach (model/attachments.ts). `off` says why not
   *  here, while still showing the button (a cloud lane, an older engine); absent: no attachments at all. */
  attach?: { off: string | null; text?: string | null; pictures?: number | null };
  /** What was attached goes with the words; answering false keeps both in the box. */
  onSend: (text: string, attachments: Attachment[]) => void | boolean | Promise<void | boolean>;
  /** ⌥⏎ (design § 6.2): queue the words for when the lane's turn ends. Answers why not, or null when queued. */
  onQueue?: (text: string) => string | null | Promise<string | null>;
  /** The hint for ⌥⏎ beside the keys ("Queue"), while queueing is what it does; absent: no hint. */
  queueHint?: string | null;
  /** `/side ` opens the lane's side chat with what follows (engine `sideChatV1`); absent: `/` is just text. */
  onSide?: (question: string) => void;
  /** false: the box draws no send arrow of its own, because its sheet's primary button sends (↩ still does). */
  sendButton?: boolean;
  /** What Stop does while something is under way. It takes the arrow's place while the box is empty: there it stays within
   *  reach, however long the conversation above grows. */
  stop?: { label: string; act: () => void };
  /** What the box is called to a screen reader; absent: "Message to the agent" (or "Request"). */
  fieldLabel?: string;
  /** Says on the send button where the words go ("Send to the agent"), when the person has a choice; absent: the arrow. */
  sendLabel?: string;
  /** Where the words go, after the computer on the muted line under the box: the folder and the branch
   *  ("vixcheck · from master"). Absent: the computer alone. */
  where?: ReactNode;
  /** The lane's token meter, after `where` on the muted line (it opens a panel, so it isn't clipped with `where`). */
  meter?: ReactNode;
  /** `@` offers the lane's files, terminal output and to-do list (Mentions.tsx); absent: `@` is just text. */
  mentions?: MentionSource;
  /** The team's saved prompts or slash source a `/` offers; absent: `/` is just text. */
  prompts?: readonly TeamPrompt[] | Parameters<typeof useSlash>[0];
  /** What the person sent before in this project (PromptHistory.tsx): ↑ in an empty box, and the list; absent: neither. */
  history?: PromptHistoryControl;
}

/** The folder and branch on the composer's muted line ("vixcheck · from master"); the branch in mono. */
export function ComposerWhere({ folder, branch }: { folder?: string | null; branch?: string | null }) {
  if (!folder && !branch) return null;
  return (
    <>
      {folder && (
        <span className="flex max-w-48 min-w-0 shrink-0 items-center gap-1.5 @max-[26rem]:max-w-24 @max-[22rem]:shrink" title={folder}>
          <Folder size={12} aria-hidden className="shrink-0" /><span className="min-w-0 truncate">{folder}</span>
        </span>
      )}
      {branch && (
        <span className="flex min-w-0 items-center gap-1.5" title={branch}>
          <GitBranch size={12} aria-hidden className="shrink-0" /><code className="truncate font-mono text-[11px]">{branch}</code>
        </span>
      )}
    </>
  );
}

/** The composer's box, shared by every place one writes to an agent or a bot. */
export const COMPOSER_BOX = "rounded-card border border-edge bg-surface-raised shadow-object transition-colors duration-150 focus-within:border-control";

/** The send button: solid when there is something to send (`ready`), quiet otherwise; `secondary` when another
 *  primary action on screen waits first. */
export function sendClass(ready: boolean, secondary = false) {
  const tone = ready && !secondary ? "bg-fg text-surface-content hover:opacity-90" : ready ? "bg-fill text-fg hover:bg-fill-hover" : "bg-fill text-fg-tertiary";
  return `grid size-7 shrink-0 place-items-center rounded-control transition-colors duration-150 ${tone}`;
}

/** One control in the composer's row (the mode, the project, the agent, the model): the same height, shape and type. */
export const COMPOSER_CONTROL = "relative flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2 whitespace-nowrap text-[12.5px] transition-colors duration-150 hover:bg-hover";

/** The permission mode as a quiet control in the composer's row, as the row's other controls are; only Never ask
 *  takes a colour (the warning one), because it is the one that lets everything through. */
function modePill(mode: ModeID | undefined) {
  const tone = mode === "bypassPermissions" ? "text-warning" : "text-fg-secondary";
  return `${COMPOSER_CONTROL} ${tone}`;
}

export function Composer({
  fileLane, placeholder, model, mode, chooseMode, modes, runOn, agentControls, extraControls, head, more, disabled, writable = false, secondary, requestBox, maxLength, draft, attach, onSend,
  onQueue, queueHint, onSide, onTyping, sendButton = true, stop, fieldLabel, sendLabel, where, meter, prompts, mentions, history,
}: Props) {
  const win = useWindow();
  const [searching, setSearching] = useState(false);
  // Which earlier message the box holds while ↑ and ↓ walk through them.
  const walk = useRef<number | null>(null);
  const [queueProblem, setQueueProblem] = useState<string | null>(null);
  const attachments = useAttachments(attach?.text ?? null, attach?.pictures ?? null);
  useLayoutEffect(() => fileLane && attach && !attach.off && !disabled
    ? receiveFile(fileLane, (file) => attachments.add([file], "drop")) : undefined, [fileLane, attach, disabled, attachments]);
  const [dropping, setDropping] = useState(false);
  // The picture being marked up.
  const [marking, setMarking] = useState<Attachment | null>(null);
  const attached = attach ? attachments.state.items : [];
  const adding = !!attach && attachments.state.pending.length > 0;
  const [localText, setLocalText] = useState("");
  const text = draft?.text ?? localText;
  const edit = draft?.edit ?? setLocalText;
  const field = useRef<HTMLTextAreaElement>(null);
  const isRequest = requestBox ?? !!chooseMode, shut = disabled && !isRequest && !writable;
  const listID = useId();
  const slash = useSlash(prompts, text, (prompt, at) => {
    const next = insertPrompt(text, at, prompt.body);
    edit(next.value);
    win.requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
      slash.caret(next.caret);
    });
  });
  const mentionID = useId();
  const limit = maxLength ?? (isRequest ? 20000 : 4000);
  const mention = useMention(mentions, text, (option, at) => {
    const next = insertMention(text, at, option, limit);
    if ("error" in next) { setQueueProblem(next.error); return; }
    edit(next.value);
    win.requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
      mention.caret(next.caret);
    });
  });
  const listOpen = slash.open ? listID : mention.open ? mentionID : null;
  const activeOption = slash.open ? `${listID}-${slash.active}` : mention.open && mention.options.length ? `${mentionID}-${mention.active}` : undefined;
  const voice = useVoiceInput({ field, text, edit, limit, disabled: shut });
  // Words are what a message is; attachments go with them, once they are all kept.
  const ready = !disabled && !!(text.trim() || voice.heard) && !adding;
  const current = MODES.find((m) => m.id === mode);

  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    const resize = () => fitToWords(input);
    resize();
    let width = input.clientWidth;
    const observer = new win.ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      resize();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [text, win]);

  /** Words brought back into the box, with the caret after them. */
  function bringBack(value: string) {
    edit(value);
    setQueueProblem(null);
    win.requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(value.length, value.length);
      slash.caret(value.length);
      mention.caret(value.length);
    });
  }

  /** ↑ or ↓: an earlier message or a later one; false when the arrow is the field's own. */
  function stepBack(event: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!history || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return false;
    if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
    const step = stepHistory(history.entries.filter((entry) => entry.text.length <= limit), walk.current,
      { text, start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd }, event.key === "ArrowUp" ? -1 : 1);
    if (!step) return false;
    walk.current = step.index;
    bringBack(step.text);
    return true;
  }

  async function send() {
    if (!ready) return;
    const value = voice.finish();
    // Text files are read for passwords and keys first; a finding waits for Remove or Send anyway.
    const sending = attached.length ? await attachments.check() : attached;
    if (!sending) return;
    onTyping?.(false);
    const result = await onSend(value, sending);
    if (result !== false) {
      history?.remember(value);
      walk.current = null;
      edit("");
      if (sending.length) attachments.sent();
    }
  }

  async function queue() {
    if (!onQueue || disabled) return;
    if (attached.length) {
      setQueueProblem(ATTACHMENT_WORDS.queue);
      return;
    }
    const value = voice.finish();
    const problem = await onQueue(value);
    setQueueProblem(problem);
    if (problem === null) {
      if (value.trim()) history?.remember(value);
      walk.current = null;
      edit("");
    }
  }

  /** Files pasted into the words or dropped on the box. */
  function take(files: readonly File[], from: "paste" | "drop") {
    if (!attach || !files.length) return;
    if (attach.off) attachments.refuse(attach.off);
    else attachments.add(files, from);
  }
  const hasFiles = (event: React.DragEvent) => !!attach && Array.from(event.dataTransfer.types).includes("Files");

  const pill = modePill(mode);
  const wraps = chooseMode || extraControls ? "flex-wrap" : "@max-[18rem]:flex-wrap";
  // A box that takes nothing queues nothing.
  const queues = !!onQueue && !disabled && queueHint;
  const line = runOn !== null || !!where || !!meter || !!queues;
  return (
    <div className="relative @container">
      <SlashList slash={slash} id={listID} />
      <MentionList mention={mention} id={mentionID} />
      {searching && history && (
        <PromptHistoryList history={history} limit={limit} close={(chosen, how) => {
          setSearching(false);
          if (how !== "left") bringBack(chosen ?? text);
        }} />
      )}
      {/* One object, the reference's proportions: the words, then a row with the mode at the left and the agent, its
          model and send at the right. Where it runs is the muted line under it; key hints live in titles. */}
      <div className={`${COMPOSER_BOX} ${dropping ? "border-accent!" : ""}`}
        onDragEnter={(event) => { if (hasFiles(event)) { event.preventDefault(); setDropping(true); } }}
        onDragOver={(event) => { if (hasFiles(event)) { event.preventDefault(); event.dataTransfer.dropEffect = attach?.off ? "none" : "copy"; } }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false); }}
        onDrop={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          setDropping(false);
          take(Array.from(event.dataTransfer.files), "drop");
        }}>
        {head && <div className="flex flex-wrap items-center gap-x-1 gap-y-1 border-b border-hairline px-2 py-1.5 text-[12.5px] text-fg-secondary">{head}</div>}
        {attach && <AttachmentChips items={attachments.state.items} pending={attachments.state.pending} remove={attachments.remove} markup={setMarking} />}
        <textarea
          ref={field} rows={1} aria-label={fieldLabel ?? (isRequest ? "Request" : "Message to the agent")} autoFocus={isRequest}
          role={listOpen ? "combobox" : undefined} aria-expanded={listOpen ? true : undefined} aria-controls={listOpen ?? undefined}
          aria-activedescendant={activeOption}
          onSelect={(event) => { slash.caret(event.currentTarget.selectionStart); mention.caret(event.currentTarget.selectionStart); }}
          placeholder={placeholder} maxLength={limit} value={text} disabled={shut}
          className={`selectable block w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-[14px] leading-[22px] outline-none placeholder:text-fg-tertiary ${head ? "max-h-[min(40vh,360px)] min-h-32" : `max-h-[min(25vh,180px)] ${isRequest ? "min-h-24" : "min-h-16"}`}`}
          onChange={(event) => {
            onTyping?.(!!event.target.value.trim());
            const question = onSide ? sideCommand(event.target.value) : null;
            if (question !== null) {
              edit("");
              onSide!(question);
            } else edit(event.target.value);
            slash.caret(event.target.selectionStart);
            mention.caret(event.target.selectionStart);
            setQueueProblem(null);
          }}
          onCompositionStart={() => voice.composing(true)} onCompositionEnd={() => voice.composing(false)}
          onPaste={(event) => {
            // A screenshot on the clipboard (or a copied file) attaches; words paste as words.
            const files = Array.from(event.clipboardData.files);
            if (!attach || !files.length) return;
            event.preventDefault();
            take(files, "paste");
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (voice.key(event) || slash.key(event) || mention.key(event)) return;
            if (stepBack(event)) event.preventDefault();
            else if (history && matchesShortcut(event, "promptHistory")) {
              event.preventDefault();
              setSearching(true);
            } else if (sends(event)) {
              event.preventDefault();
              void send();
            } else if (onQueue && matchesShortcut(event, "queue")) {
              event.preventDefault();
              void queue();
            }
          }}
        />
        <VoiceLine voice={voice} />
        {/* One row; it wraps only where the person chooses things in it (a new request's project, mode and agent), or
            in a composer too narrow for one row. A lane's agent and model stay beside the mode, the model
            truncating; narrower, the agent's mark stands for its name and the gauge for the effort. */}
        <div className={`flex ${wraps} items-center gap-x-1 gap-y-1 px-2 pt-1 pb-2 text-[13px] text-fg-secondary`}>
          {more && (
            <Menu label="Add to this request" panelLabel="Add to this request" place="above-left" width="w-64"
              triggerClassName="grid size-7 shrink-0 place-items-center rounded-control text-fg-secondary transition-colors duration-150 hover:bg-hover hover:text-fg" trigger={<Plus size={16} aria-hidden />}>
              {attach && (
                <MenuItem title={attach.off ?? "Or paste or drop them"} onClick={() => (attach.off ? attachments.refuse(attach.off) : attachments.pick())}>
                  <Paperclip size={14} aria-hidden className="shrink-0 text-fg-secondary" /><span className={`min-w-0 flex-1 truncate ${attach.off ? "text-fg-tertiary" : ""}`}>Attach files…</span>
                </MenuItem>
              )}
              {!!history?.entries.length && (
                <MenuItem onClick={() => setSearching(true)}>
                  <PromptHistoryIcon size={14} aria-hidden className="shrink-0 text-fg-secondary" /><span className="min-w-0 flex-1 truncate">Earlier messages</span><kbd>{shortcutText("promptHistory")}</kbd>
                </MenuItem>
              )}
              {more}
            </Menu>
          )}
          {!more && attach && (
            <button type="button" aria-label="Attach files" aria-disabled={!!attach.off || undefined}
              title={attach.off ?? (attach.pictures ? `Attach up to ${attach.pictures} pictures (or paste or drop them)` : "Attach images or files (or paste or drop them)")}
              onClick={() => (attach.off ? attachments.refuse(attach.off) : attachments.pick())}
              className={`grid size-7 shrink-0 place-items-center rounded-control transition-colors duration-150 ${attach.off ? "text-fg-tertiary" : "text-fg-secondary hover:bg-hover hover:text-fg"}`}>
              <Paperclip size={15} aria-hidden />
            </button>
          )}
          {!more && !!history?.entries.length && (
            <button type="button" aria-label="Earlier messages" aria-expanded={searching} disabled={shut}
              title={`Earlier messages in this project (${shortcutText("promptHistory")}, or ↑ in an empty box)`}
              onMouseDown={(event) => event.preventDefault()} onClick={() => setSearching(!searching)}
              className="grid size-7 shrink-0 place-items-center rounded-control text-fg-secondary transition-colors duration-150 hover:bg-hover hover:text-fg disabled:text-fg-tertiary @max-[26rem]:hidden">
              <PromptHistoryIcon size={15} aria-hidden />
            </button>
          )}
          {current && (chooseMode ? (
            <Select<ModeID> label="Permission mode" value={mode ?? current.id} onChange={chooseMode} title={current.detail} width="w-44"
              triggerClassName={pill}
              trigger={<><ShieldCheck size={13} aria-hidden />{current.word}<ChevronDown size={12} aria-hidden /></>}
              options={MODES.filter((m) => !modes || modes.includes(m.id)).map((m) => ({ value: m.id, label: m.word }))} />
          ) : (
            <span className={pill} title={current.detail}><ShieldCheck size={13} aria-hidden />{current.word}</span>
          ))}
          {extraControls}
          <span className={`ml-auto flex min-w-0 ${wraps} items-center justify-end gap-1`}>
            {agentControls}
            {model && <span className="min-w-0 truncate px-1 text-fg-tertiary" title={model}>{model}</span>}
            <span className="flex shrink-0 items-center gap-1">
              <VoiceButton voice={voice} disabled={shut} />
              {stop && !text.trim() && !voice.heard && !adding ? (
                <button key="stop" type="button" aria-label={stop.label} title={stop.label} onClick={(event) => { toMessageBox(event.currentTarget); stop.act(); }} className={`ml-1.5 ${sendClass(true, true)}`}>
                  <Square size={11} fill="currentColor" aria-hidden />
                </button>
              ) : sendButton && (
                <button type="button" aria-label={sendLabel ?? "Send"} title={`${sendLabel ?? "Send"} (${shortcutText("send")})`} disabled={!ready} onClick={() => void send()}
                  className={`${voice.shown ? "ml-0.5" : "ml-1.5"} ${sendClass(ready, secondary)} ${sendLabel ? "w-auto! grid-flow-col gap-1.5 px-3 text-[12.5px] whitespace-nowrap @max-[30rem]:px-2" : ""}`}>
                  {sendLabel && <span className="@max-[30rem]:hidden">{sendLabel}</span>}<ArrowUp size={16} strokeWidth={2.25} aria-hidden />
                </button>
              )}
            </span>
          </span>
        </div>
        {onSide && /^\/s?i?d?e?$/u.test(text) && (
          <p className="flex items-center gap-2 px-3.5 pb-2.5 text-xs text-fg-secondary">
            <code className="text-fg">/side</code>Ask about this work without steering the agent
          </p>
        )}
        {queueProblem && <p role="status" className="px-3.5 pb-2.5 text-xs text-warning">{queueProblem}</p>}
        {attach && (
          <SecretFindings state={attachments.state} remove={attachments.remove}
            sendAnyway={(id) => {
              attachments.approve(id);
              // The last finding answered: the message goes, as the button says.
              if (Object.keys(attachments.state.secrets ?? {}).every((other) => other === id)) void send();
            }} />
        )}
        {attach && attachments.state.problem && <p role="status" className="px-3.5 pb-2.5 text-xs text-warning">{attachments.state.problem}</p>}
        {attach && <span className="sr-only" aria-live="polite">{attachments.said}</span>}
      </div>
      {line && (
        <div className="mt-2 flex min-w-0 items-center gap-x-3 px-3 text-xs text-fg-tertiary">
          {runOn !== null && <RunOn runOn={runOn} />}
          {where && <span className="flex min-w-0 items-center gap-3 truncate">{where}</span>}
          {meter}
          {queues && (
            <span className="ml-auto shrink-0 whitespace-nowrap @max-[30rem]:hidden" title={`${queueHint} (${shortcutText("queue")})`}>
              {queueHint} {shortcutText("queue")}
            </span>
          )}
        </div>
      )}
      {marking && <MarkupSheet name={marking.name} {...attachments.unmarked(marking)} onClose={() => setMarking(null)}
        onDone={(picture, marks) => attachments.mark(marking, picture, marks)} />}
    </div>
  );
}
