// Talking with a bot in its home (model/botChat.ts, engine `botChatV1`): what the person asked and where it stands, the
// bot's answer with its cards (a mail to send, work on code), and the message box. Vix Code sends nothing: a draft opens
// in the person's own mail and they press Send there.

import { BusyRing, Button, FIELD, OBJECT, Select, StateGlyph } from "@vixentio/ui";
import { ArrowUp, Check, ChevronRight, CircleAlert, CodeXml, Copy, ExternalLink, Mail, Square } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import {
  actionWord, blanksOf, CHAT_LIMITS, fitsLink, isAddress, keptWord, problemWord, replacedDraft, requestKey, startsItself, stateWord, underWay, type MailDraft, type MailPlace,
} from "../model/botChat.ts";
import { accountsRead, readWords, SUGGESTION_LEAD, whenWord, type BotMessage, type LocalBot } from "../model/localBots.ts";
import { agentName, agentState } from "../model/agents.ts";
import { writtenBy, type BotAgentChoice } from "../model/botAgents.ts";
import { newRequestMode } from "../model/runWithoutAsking.ts";
import { summariseRequest } from "../model/request.ts";
import { AgentPicker, useAgents } from "./AgentPicker.tsx";
import { COMPOSER_BOX, sendClass } from "./Composer.tsx";
import { Markdown, useCopy } from "./Markdown.tsx";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

/** What the person asked, at the right; under it, until there is an answer, where it stands. */
export function Asked({ bot, message, now }: { bot: LocalBot; message: BotMessage; now: number }) {
  const [{ agents }, store] = useStore();
  const when = whenWord(message.at, now);
  const { state } = message;
  return (
    <>
      <article aria-label={`You, ${when}`} title={when} className={`${OBJECT} mt-8 ml-auto max-w-[80%] px-3.5 py-2.5 ${state === "waiting" ? "opacity-70" : ""}`}>
        {message.kind === "do" && <p className="mb-0.5 text-xs text-fg-tertiary">{actionWord(message.about?.kind).replace("…", "")}</p>}
        <p className="text-[14px] leading-6 break-words whitespace-pre-wrap">{message.text}</p>
      </article>
      {message.kept && (
        <p className="mt-1.5 flex items-center justify-end gap-1.5 text-xs text-fg-tertiary"><Check size={12} aria-hidden />{keptWord(message.kept)}</p>
      )}
      {state === "waiting" && (
        <p role="status" className="mt-1 flex min-h-6 items-center justify-end gap-1 text-xs text-fg-tertiary">
          {stateWord(state)}
          <Button size="sm" variant="plain" aria-label={`Don’t ask: ${message.text.slice(0, 80)}`} onClick={() => void store.localBots.sayStop(bot.id, message.id)}>Don’t ask</Button>
        </p>
      )}
      {underWay(message) && (
        <p role="status" className="mt-5 flex min-h-7 items-center gap-2.5 text-[13px] text-fg-secondary">
          <span className="flex size-4 items-center justify-center"><BusyRing className="size-3" /></span>{stateWord(state!, accountsRead(bot))}
          <Button size="sm" variant="plain" onClick={() => void store.localBots.sayStop(bot.id, message.id)}><Square size={10} aria-hidden />Stop</Button>
        </p>
      )}
      {(state === "failed" || state === "stopped") && (
        <p role="status" className="mt-5 flex min-h-7 items-start gap-2.5 text-[13px] text-fg-secondary">
          <span className="flex h-6 w-4 shrink-0 items-center justify-center">
            {state === "failed" ? <CircleAlert size={14} aria-hidden className="text-fg-tertiary" /> : <StateGlyph kind="done" />}
          </span>
          <span className="min-w-0 leading-6">
            {state === "failed" ? problemWord(message.problem, agentName(message.agent ?? bot.agent, agents), message.why) : "Stopped before it answered."}
            <Button size="sm" variant="plain" className="ml-1.5" onClick={() => void store.localBots.again(bot.id, message.id)}>Try again</Button>
          </span>
        </p>
      )}
    </>
  );
}

/** The bot's answer: its words, then its cards. */
export function Answer({ bot, message, now }: { bot: LocalBot; message: BotMessage; now: number }) {
  const [state] = useStore();
  const { read, missed } = readWords(message.read);
  const when = whenWord(message.at, now);
  const folded = replacedDraft(state.localBots.messages[bot.id]?.items ?? [], message.id);
  const sources = [writtenBy(message, state.agents), read, ...missed].filter(Boolean).join(" · ");
  return (
    <article aria-label={`${bot.name}, ${when}`} title={when} className="mt-5 scroll-mt-7">
      {message.text && <Markdown text={message.text} known={message.addresses} className="text-[14px] leading-6" />}
      {message.draft && <DraftCard key={`${message.id}:${folded}`} bot={bot} message={message.id} draft={message.draft} folded={folded} />}
      {message.request && <RequestCard bot={bot} message={message} />}
      {sources && <p className="mt-2.5 text-xs text-fg-tertiary">{sources}</p>}
    </article>
  );
}

/** A mail the bot wrote, for the person to change and send themselves. */
function DraftCard({ bot, message, draft, folded }: { bot: LocalBot; message: string; draft: MailDraft; folded: boolean }) {
  const [, store] = useStore();
  const [open, setOpen] = useState(!folded);
  const [mine, setMine] = useState(draft);
  const { copied, copy } = useCopy(mine.body);
  const ids = useId();
  const to = mine.to.trim();
  const badAddress = !!to && !isAddress(to);
  const saveable = !badAddress && !!mine.body.trim();
  const keep = () => {
    if (saveable && (to !== draft.to || mine.subject !== draft.subject || mine.body !== draft.body)) void store.localBots.editDraft(bot.id, message, { ...mine, to });
  };
  const change = (part: Partial<MailDraft>) => setMine({ ...mine, ...part });
  const fits = { gmail: fitsLink({ ...mine, to }, "gmail"), mail: fitsLink({ ...mine, to }, "mail") };
  const openIn = (place: MailPlace) => {
    keep();
    void store.localBots.openDraft(bot.id, { ...mine, to }, place);
  };
  if (!open) {
    return (
      <button type="button" aria-expanded={false} onClick={() => setOpen(true)}
        className={`${OBJECT} mt-3 flex min-h-10 w-full items-center gap-2.5 px-3 text-left text-[13px] text-fg-secondary hover:bg-hover`}>
        <ChevronRight size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
        <span className="min-w-0 flex-1 truncate">Earlier draft{draft.subject && `: ${draft.subject}`}</span>
      </button>
    );
  }
  const blanks = blanksOf(`${mine.subject}\n${mine.body}`);
  const hint = badAddress ? "That isn’t a mail address."
    : !fits.gmail && !fits.mail ? "Too long to open in your mail: copy it instead."
    : !fits.gmail ? "Too long to open in Gmail: open it in Mail, or copy it."
    : !fits.mail ? "Too long to open in Mail: open it in Gmail, or copy it."
    : blanks.length ? `Still to fill in: ${blanks.slice(0, 3).join(", ")}${blanks.length > 3 ? "…" : ""}`
    : "Nothing is sent from here. You press Send in your mail.";
  const field = `${FIELD} h-8 w-full min-w-0`;
  return (
    <section aria-label="Draft mail" className={`${OBJECT} mt-3 overflow-hidden`}>
      <h3 className="flex h-9 items-center gap-2 border-b border-hairline px-3 text-xs font-medium text-fg-secondary">
        <Mail size={14} aria-hidden className="text-fg-tertiary" />Draft<span className="ml-auto font-normal text-fg-tertiary">Not sent</span>
      </h3>
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 px-3 pt-3">
        <label htmlFor={`${ids}to`} className="text-xs text-fg-secondary">To</label>
        <input id={`${ids}to`} type="email" value={mine.to} maxLength={CHAT_LIMITS.address} placeholder="Add an address" autoComplete="off" spellCheck={false}
          aria-invalid={badAddress} onChange={(e) => change({ to: e.target.value })} onBlur={keep} className={field} />
        <label htmlFor={`${ids}subject`} className="text-xs text-fg-secondary">Subject</label>
        <input id={`${ids}subject`} value={mine.subject} maxLength={CHAT_LIMITS.subject} onChange={(e) => change({ subject: e.target.value })} onBlur={keep} className={field} />
      </div>
      {/* The box is as tall as its text at any width: a hidden copy of the text sizes the cell they share. */}
      <div className="mx-3 mt-2.5 grid *:col-start-1 *:row-start-1 *:text-[14px] *:leading-6">
        <div aria-hidden className="invisible max-h-[432px] min-h-24 overflow-hidden border border-transparent px-2.5 py-2 break-words whitespace-pre-wrap">{`${mine.body}\n`}</div>
        <textarea aria-label="Mail" rows={1} maxLength={CHAT_LIMITS.body} value={mine.body} onChange={(e) => change({ body: e.target.value })} onBlur={keep}
          className={`${FIELD} block h-full w-full resize-none px-2.5! py-2 text-[14px]!`} />
      </div>
      <div className="flex flex-wrap items-center gap-2 px-3 pt-2.5 pb-3">
        <Button onClick={() => openIn("gmail")} disabled={badAddress || !fits.gmail} title={fits.gmail ? "Opens Gmail with this draft filled in" : "Too long for a link"}><ExternalLink size={13} aria-hidden />Open in Gmail</Button>
        <Button onClick={() => openIn("mail")} disabled={badAddress || !fits.mail} title={fits.mail ? "Opens your mail app with this draft filled in" : "Too long for a link"}><ExternalLink size={13} aria-hidden />Open in Mail</Button>
        <Button variant="plain" onClick={copy}>{copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}{copied ? "Copied" : "Copy"}</Button>
        <p role="status" className={`min-w-0 text-xs ${badAddress ? "text-danger" : "text-fg-tertiary"}`}>{hint}</p>
      </div>
    </section>
  );
}

/** Work on the project's code: what will be asked and where, then the request itself and how it is going. */
function RequestCard({ bot, message }: { bot: LocalBot; message: BotMessage }) {
  const [state, store] = useStore();
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<BotAgentChoice | null>(null);
  const items = state.localBots.messages[bot.id]?.items ?? [];
  const asked = items.find((m) => m.id === message.reply);
  const started = state.localBots.started[bot.id]?.find((s) => s.suggestion === requestKey(message.id));
  const request = started && state.requests[started.request];
  const project = state.projects.find((p) => p.id === bot.project?.id);
  const work = message.request!;
  useAgents(!started);
  const shell = `${OBJECT} mt-3 flex min-h-12 items-center gap-3 py-2 pr-2 pl-3.5`;
  if (request) {
    const summary = summariseRequest(request).state;
    return (
      <section aria-label="Request" className={shell}>
        <span className="flex size-4 shrink-0 items-center justify-center">{summary.tone === "running" ? <BusyRing className="size-3" /> : <StateGlyph kind={summary.tone} />}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px]" title={requestTitle(request)}>{requestTitle(request)}</span>
          <span role="status" className="block truncate text-xs text-fg-secondary">{summary.word} · {request.projectName}</span>
        </span>
        <Button size="sm" onClick={() => store.show({ kind: "thread", id: request.id })}>Open</Button>
      </section>
    );
  }
  if (started) {
    return <section aria-label="Request" className={`${shell} text-[13px] text-fg-secondary`}><CodeXml size={14} aria-hidden className="shrink-0 text-fg-tertiary" />A request was started from here. It isn’t in the app any more.</section>;
  }
  const words = asked?.kind === "say" ? asked.text : asked?.text ?? SUGGESTION_LEAD;
  // A suggestion's own title is the line above.
  const found = work.text.startsWith(words) ? work.text.slice(words.length).trim() : work.text;
  const by = choice ?? { agent: bot.agent, model: bot.model };
  const mode = newRequestMode({ project: project?.id ?? null, agent: by.agent, settings: state.runWithoutAsking });
  const blocked = state.agents ? agentState(by.agent, state.agents, mode) : null;
  const why = !project ? null
    : blocked && !blocked.usable ? blocked.note ?? `${blocked.name} can’t run here. Choose another agent.`
    : work.asked && !startsItself(work, mode) ? `It runs in ${project.name} without asking you, so start it yourself.`
    : `One agent works on it in ${project.name}. You review the change.`;
  const press = async () => {
    setBusy(true);
    await store.startBotWork(bot.id, message.id, { agent: by.agent, model: by.model || null });
    setBusy(false);
  };
  return (
    <section aria-label="Request" className={`${OBJECT} mt-3 px-3.5 py-3`}>
      <div className="flex items-start gap-3">
        <CodeXml size={14} aria-hidden className="mt-1 shrink-0 text-fg-tertiary" />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[13px] leading-5 break-words">{words}</p>
          {found && <p className="mt-1 line-clamp-4 text-xs leading-5 break-words whitespace-pre-wrap text-fg-secondary" title={found}>{found}</p>}
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2 pl-[26px]">
        {project ? <>
          <Button disabled={busy || !!blocked && !blocked.usable} onClick={() => void press()}>Start</Button>
          <AgentPicker compact value={by.agent} agents={state.agents} mode={mode} choose={(agent) => setChoice({ agent, model: agent === bot.agent ? bot.model : "" })} />
        </>
          : state.projects.length ? (
            <Select label="Choose its project" value="" options={[{ value: "", label: "Choose its project" }, ...state.projects.map((p) => ({ value: p.id, label: p.name }))]}
              disabled={!!state.localBots.pending[bot.id]} onChange={(id) => { if (id) void store.chooseBotProject(bot.id, id); }} />
          ) : null}
        <p className="min-w-0 flex-1 text-xs text-fg-tertiary">
          {why ?? (state.projects.length ? "This bot has no project yet." : "This bot has no project. Add one to Vix Code, then choose it in the bot’s Settings.")}
        </p>
      </div>
    </section>
  );
}

/** The message box. Another message can be written while the bot is on one: it waits its turn. */
export function ChatComposer({ bot }: { bot: LocalBot }) {
  const [, store] = useStore();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const ready = !sending && !!text.trim();
  const send = async () => {
    if (!ready) return;
    const words = text;
    setSending(true);
    setText("");
    // Refused: the words come back, above anything written since.
    if (!(await store.localBots.say(bot.id, words))) setText((since) => (since ? `${words}\n${since}` : words));
    setSending(false);
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };
  return (
    <div className="shrink-0 px-8 pt-2 pb-4">
      <div className={`${COMPOSER_BOX} mx-auto flex max-w-[720px] flex-col`}>
        <textarea aria-label={`Message ${bot.name}`} rows={2} maxLength={CHAT_LIMITS.say} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
          placeholder={`Message ${bot.name}…`}
          className="min-h-16 resize-none bg-transparent px-4 pt-3.5 text-[14px] leading-[22px] text-fg outline-none placeholder:text-fg-tertiary" />
        <div className="flex items-center justify-end px-2 pb-2">
          <button type="button" aria-label="Send" title="Send (Return)" disabled={!ready} onClick={() => void send()} className={sendClass(ready)}>
            <ArrowUp size={16} strokeWidth={2.25} aria-hidden />
          </button>
        </div>
      </div>
      <p className="mx-auto mt-2 max-w-[720px] px-1 text-xs text-fg-tertiary">It can read and write drafts. It can’t send, post or merge.</p>
    </div>
  );
}
