// Bots on this computer (engine `botsV1`, through src-tauri/src/bots.rs): their list, each one's conversation and
// sources, and the person's controls (Run now, Stop, a message, Useful / Not useful, New bot, Settings, Delete). Nothing
// here talks to the server. A run is read-only in the engine, one that answers the person too; work on code becomes an
// ordinary request (store.ts `startBotWork`).

import type { Tone } from "@vixentio/ui";

import { agentName, DEFAULT_AGENT, type AgentInfo } from "./model/agents.ts";
import { emptyMemory, memoryLineProblem, parseMemory, type BotMemory } from "./model/botMemory.ts";
import { withMessage, type MailDraft, type MailPlace } from "./model/botChat.ts";
import {
  draftOf, emptyConnectors, formFromTemplate, formOf, formProblem, localBotRefusalTone, localBotWords, NEWER_BOT, withoutRemovedProject, parseBotMessage, parseBotMessages, parseConnectors, runOf,
  parseLocalBots, parseSourceStates, templateOf, toggleConnector, LIMITS, type BotForm, type BotTexts, type BotSource, type ConnectorsEntry, type BotMessage, type BotRun, type LocalBot, type RunOutcome, type SourceState,
  type TemplateID,
} from "./model/localBots.ts";
import {
  accountsFailureWords, accountsFor, appCards, connectArrived, CONNECT_WATCH_DELAYS, CONNECT_WATCH_MS, emptyAccounts, parseAccounts, parseCompletion, parseOffered, appsFull, withApp,
  type AccountsEntry, type ConnectedAccount, type ToolkitID,
} from "./model/connectedAccounts.ts";
import { FILE_WORDS, type BotFile } from "./model/figmaFiles.ts";
import { FREE_LIMITS, fullLine, LIMITS_KEY, parseLimits, readLimits, storedLimits, type PlanLimits } from "./model/planLimits.ts";

/** What Rust offers (ipc.ts `bots`). */
export interface BotsPort {
  list(): Promise<unknown>;
  save(bot: Record<string, unknown>): Promise<unknown>;
  remove(bot: string): Promise<unknown>;
  run(bot: string): Promise<unknown>;
  stop(bot: string): Promise<unknown>;
  messages(bot: string, before?: string): Promise<unknown>;
  note(bot: string, text: string): Promise<unknown>;
  rate(bot: string, message: string, useful: boolean | null): Promise<unknown>;
  read(bot: string): Promise<unknown>;
  memory(bot: string): Promise<unknown>;
  memoryAdd(bot: string, text: string): Promise<unknown>;
  memoryRemove(bot: string, line: string): Promise<unknown>;
  memoryClear(bot: string): Promise<unknown>;
  /** Talking with a bot (engine `botChatV1`). */
  say?(bot: string, text: string): Promise<unknown>;
  act?(bot: string, message: string, suggestion: number): Promise<unknown>;
  again?(bot: string, message: string): Promise<unknown>;
  sayStop?(bot: string, message: string): Promise<unknown>;
  draft?(bot: string, message: string, draft: MailDraft): Promise<unknown>;
  openDraft?(draft: MailDraft, place: MailPlace): Promise<void>;
  sources(of: { bot?: string; project?: string }): Promise<unknown>;
  /** The agent's connectors by name; `refresh` asks the CLI again instead of the engine's ten-minute answer. */
  connectors?(refresh: boolean): Promise<unknown>;
}

/** Accounts connected through Vixentio (ipc.ts `connectedAccounts`): Rust talks to the server; the window never does. */
export interface ConnectedAccountsPort {
  list(): Promise<unknown>;
  connect(toolkit: string): Promise<unknown>;
  disconnect(account: string): Promise<unknown>;
}

export interface Conversation { loading: boolean; items: BotMessage[]; more: boolean; error: string | null }
export interface Sources { loading: boolean; items: SourceState[]; error: string | null }

/** The New bot sheet: a starting point chosen, then the record being written. */
export interface NewBotSheet { template: TemplateID | null; form: BotForm | null; saving: boolean; problem: string | null }

/** A request started from one of a bot's suggestions: which suggestion (`message:index`) and the request's id. */
export interface StartedSuggestion { suggestion: string; request: string }

export interface LocalBots {
  loading: boolean;
  loadedAt: number | null;
  list: LocalBot[];
  failure: string | null;
  messages: Record<string, Conversation>;
  /** By bot id, or `project:<id>` / `none` for the New bot sheet. */
  sources: Record<string, Sources>;
  /** Each bot's own notes, once its Memory tab asked. */
  memory: Record<string, BotMemory>;
  /** The control working on a bot, by bot id. */
  pending: Record<string, string>;
  /** The last control's answer, on the bot it was for. */
  said: Record<string, { word: string; tone: Tone }>;
  /** Words typed in a bot's Settings and not saved yet, by bot id: kept while another tab or bot is on screen. */
  drafts: Record<string, BotTexts>;
  /** Runs the window saw end this session (the engine keeps only the last), newest first. */
  observed: Record<string, BotRun[]>;
  /** Requests started from each bot's suggestions (ids only, kept in the preferences). */
  started: Record<string, StartedSuggestion[]>;
  sheet: NewBotSheet | null;
  /** The agent's connectors, once the person asked for them this session. */
  connectors: ConnectorsEntry;
  /** The person's accounts connected through Vixentio, once a Connectors tab or the New bot sheet asked. */
  accounts: AccountsEntry;
}

export const emptyLocalBots: LocalBots = {
  loading: false, loadedAt: null, list: [], failure: null, messages: {}, sources: {}, memory: {}, pending: {}, said: {}, drafts: {}, observed: {}, started: {}, sheet: null,
  connectors: emptyConnectors,
  accounts: emptyAccounts,
};

const STARTED_KEY = "botSuggestionsStarted";
const UNLINKED_KEY = "vix.unlinkedBots";
const RUN_OUTCOMES: readonly string[] = ["message", "quiet", "failed", "stopped", "timedOut"];

export interface LocalBotContext {
  localBots: LocalBots;
  /** The engine says `botsV1`. */
  available: boolean;
  /** The bot whose home the focused window shows, if any. */
  viewing: string | null;
  projects: readonly { id: string }[];
  /** Signed in to Vixentio (connected accounts are the account's). Absent: no. */
  signedIn?: boolean;
  /** Whose account it is; undefined until Vix Code knows whether someone is signed in. */
  user?: string | null;
  /** The engine says `connectorReadsV1`: a bot can read a connected account. Absent: no. */
  accountsAvailable?: boolean;
  /** The engine says `botMemoryV1`. Absent: no. */
  memoryAvailable?: boolean;
  /** The engine says `botChatV1`. Absent: no. */
  chatAvailable?: boolean;
  /** This computer's agents, once the engine has listed them. */
  agents?: readonly AgentInfo[] | null;
}

export function readStarted(stored: string | null): Record<string, StartedSuggestion[]> {
  try {
    const value = JSON.parse(stored ?? "{}") as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Record<string, StartedSuggestion[]> = {};
    for (const [bot, list] of Object.entries(value as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const kept = list.filter((item): item is StartedSuggestion => !!item && typeof item === "object"
        && typeof (item as StartedSuggestion).suggestion === "string" && typeof (item as StartedSuggestion).request === "string");
      if (kept.length) out[bot] = kept.slice(-20);
    }
    return out;
  } catch {
    return {};
  }
}

export function createLocalBots(
  ports: {
    bots?: BotsPort; connectedAccounts?: ConnectedAccountsPort; newID(): string; now(): number; preferences?: Pick<Storage, "getItem" | "setItem">;
    /** For the connect watch; the window's own timers when absent. */
    timers?: { set(run: () => void, ms: number): unknown; clear(handle: unknown): void };
  },
  get: () => LocalBotContext,
  patch: (change: Partial<LocalBots>) => void,
  /** An answer that names work on code has just arrived (never one read back later). */
  work?: (bot: string, answer: BotMessage) => void,
) {
  let reading = 0;
  const bots = () => get().localBots;
  /** A refusal in words that name the bot's own agent. */
  const wordsFor = (bot: string, error: unknown) =>
    localBotWords(error, agentName(bots().list.find((b) => b.id === bot)?.agent ?? DEFAULT_AGENT, get().agents));

  function say(bot: string, word: string, tone: Tone) {
    patch({ said: { ...bots().said, [bot]: { word, tone } } });
  }

  function setPending(bot: string, word: string | null) {
    const pending = { ...bots().pending };
    if (word) pending[bot] = word;
    else delete pending[bot];
    patch({ pending });
  }

  /** Reads the list; a run that ended since the last read is kept as one the window saw. */
  async function load() {
    const port = ports.bots;
    if (!port || !get().available) return;
    const attempt = ++reading;
    patch({ loading: true });
    try {
      const list = parseLocalBots(await port.list());
      if (attempt !== reading) return;
      const before = new Map(bots().list.map((bot) => [bot.id, bot]));
      const observed = { ...bots().observed };
      for (const bot of list) {
        const old = before.get(bot.id);
        if (old && bot.lastRunAt !== null && bot.lastRunAt !== old.lastRunAt && bot.lastOutcome && RUN_OUTCOMES.includes(bot.lastOutcome)) {
          observed[bot.id] = [runOf(bot, bot.lastOutcome as RunOutcome), ...(observed[bot.id] ?? [])].slice(0, 20);
        }
      }
      patch({ loading: false, loadedAt: ports.now(), list, failure: null, observed });
    } catch (error) {
      if (attempt === reading) patch({ loading: false, failure: localBotWords(error) });
    }
  }

  /** What was said while a bot's page was being read, so an older page never takes it back. */
  const arrived = new Map<string, BotMessage[]>();

  /** Puts a message where it belongs in the bot's conversation, when that is here. */
  function put(bot: string, message: BotMessage, answer = false) {
    const conversation = bots().messages[bot];
    if (conversation) patch({ messages: { ...bots().messages, [bot]: { ...conversation, items: withMessage(conversation.items, message, answer) } } });
  }

  async function messages(bot: string, older = false) {
    const port = ports.bots;
    const current = bots().messages[bot];
    if (!port || current?.loading) return;
    const before = older ? current?.items[0]?.id : undefined;
    if (older && !before) return;
    patch({ messages: { ...bots().messages, [bot]: { loading: true, items: current?.items ?? [], more: current?.more ?? false, error: null } } });
    arrived.set(bot, []);
    let next: Conversation;
    try {
      const page = parseBotMessages(await port.messages(bot, before));
      const read = older ? [...page.messages, ...(current?.items ?? [])] : page.messages;
      const items = (arrived.get(bot) ?? []).reduce((all, message) => withMessage(all, message), read);
      next = { loading: false, items, more: page.more, error: null };
    } catch (error) {
      next = { loading: false, items: bots().messages[bot]?.items ?? [], more: current?.more ?? false, error: localBotWords(error) };
    }
    arrived.delete(bot);
    patch({ messages: { ...bots().messages, [bot]: next } });
  }

  async function sources(of: { bot?: string; project?: string | null }) {
    const port = ports.bots;
    if (!port || !get().available) return;
    const key = of.bot ?? (of.project ? `project:${of.project}` : "none");
    const before = bots().sources[key];
    patch({ sources: { ...bots().sources, [key]: { loading: true, items: before?.items ?? [], error: null } } });
    let next: Sources;
    try {
      next = { loading: false, items: parseSourceStates(await port.sources(of.bot ? { bot: of.bot } : of.project ? { project: of.project } : {})), error: null };
    } catch (error) {
      next = { loading: false, items: before?.items ?? [], error: localBotWords(error) };
    }
    patch({ sources: { ...bots().sources, [key]: next } });
  }

  /** Asks for the connectors only when the person does: listing runs the agent's own `claude mcp list`. */
  async function connectors(refresh = false) {
    const port = ports.bots;
    if (!port?.connectors || !get().available || bots().connectors.loading) return;
    patch({ connectors: { ...bots().connectors, loading: true, error: null } });
    let next: ConnectorsEntry;
    try {
      const list = parseConnectors(await port.connectors(refresh));
      next = list ? { loading: false, list, error: null }
        : { loading: false, list: bots().connectors.list, error: { reason: "engineError", words: "The list of connectors wasn’t readable." } };
    } catch (error) {
      const reason = error && typeof error === "object" && typeof (error as { reason?: unknown }).reason === "string" ? (error as { reason: string }).reason : "failed";
      next = { loading: false, list: bots().connectors.list, error: { reason, words: localBotWords(error) } };
    }
    patch({ connectors: next });
  }

  const setAccounts = (change: Partial<AccountsEntry>) => patch({ accounts: { ...bots().accounts, ...change } });

  let accountRead = 0;
  /** The person's connected accounts, from Rust; signed out or with an older engine nothing is asked. */
  async function accounts(afterCompletion = false) {
    const port = ports.connectedAccounts;
    const { signedIn, accountsAvailable } = get();
    if (!port || !signedIn || !accountsAvailable || (bots().accounts.loading && !afterCompletion)) return;
    // Completion supersedes a focus or timer read that started before the server recorded the account.
    const read = ++accountRead;
    const refusal = bots().accounts.connecting;
    setAccounts({ loading: true, error: null, ...(!afterCompletion && refusal && !refusal.toolkit && { connecting: null }) });
    let answer: unknown;
    try {
      answer = await port.list();
    } catch (error) {
      if (read === accountRead && get().signedIn) setAccounts({ loading: false, error: accountsFailureWords(error) });
      return;
    }
    // Signed out while Rust answered: the accounts left with the account (store.ts emptied them).
    if (read !== accountRead || !get().signedIn) return;
    const list = parseAccounts(answer);
    const said = parseLimits(answer);
    const user = get().user;
    if (said && user) {
      try {
        ports.preferences?.setItem(LIMITS_KEY, storedLimits(user, said));
      } catch {
        // Known for this session.
      }
    }
    setAccounts(list ? { loading: false, list, offered: parseOffered(answer), ...(said && { limits: said }) } : { loading: false, error: { reason: "server", words: "Vixentio’s list of accounts wasn’t readable." } });
    const { connecting } = bots().accounts;
    if (list && unseen && connecting?.state === "notSeen" && connecting.toolkit === unseen.toolkit && connectArrived(list, unseen.toolkit, unseen.before)) {
      setAccounts({ connecting: { toolkit: unseen.toolkit, state: "connected" } });
    }
  }

  /** Disconnects these accounts one after another; the list drops each that went and is read again after, unless one
   *  was refused, which stops there and keeps the refusal's words on screen. */
  async function disconnect(ids: readonly string[]): Promise<boolean> {
    const port = ports.connectedAccounts;
    if (!port || bots().accounts.busy || ids.length === 0) return false;
    const { connecting } = bots().accounts;
    setAccounts({ busy: ids[0]!, error: null, connecting: connecting?.state === "waiting" ? connecting : null });
    for (const account of ids) {
      try {
        await port.disconnect(account);
      } catch (error) {
        setAccounts({ busy: null, error: accountsFailureWords(error) });
        return false;
      }
      setAccounts({ list: (bots().accounts.list ?? []).filter((a) => a.id !== account) });
    }
    setAccounts({ busy: null });
    void accounts();
    return true;
  }

  // ---- After a connect: the list is read again on its own until the account shows up -----------------------------
  // Only `connectors_list`, the read the Check again button makes: when the window comes back (`accountsReturned`) and
  // on a backoff, for two minutes at most. It stops once the account is listed, when the person cancels, when the view
  // goes away (`cancelConnect`), or when they sign out.

  const timers = ports.timers ?? { set: (run: () => void, ms: number) => setTimeout(run, ms), clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  interface Watch { toolkit: ToolkitID; before: Map<string, ConnectedAccount["state"]>; until: number; reads: number; timer: unknown }
  let watch: Watch | null = null;
  /** The watch that ended without the account: a later read can still find it (making a key takes a while). */
  let unseen: Watch | null = null;

  function stopWatch(outcome: "connected" | "notSeen" | null) {
    const ended = watch;
    if (!ended) return;
    if (ended.timer !== undefined) timers.clear(ended.timer);
    watch = null;
    unseen = outcome === "notSeen" ? ended : null;
    if (bots().accounts.connecting?.toolkit === ended.toolkit) {
      // Told apart by the state, not the app: TypeScript doesn't match a union of this many apps member by member.
      setAccounts({ connecting: outcome === "connected" ? { toolkit: ended.toolkit, state: outcome } : outcome ? { toolkit: ended.toolkit, state: outcome } : null });
    }
  }

  function schedule(w: Watch) {
    if (w.timer !== undefined) timers.clear(w.timer);
    const delay = CONNECT_WATCH_DELAYS[Math.min(w.reads, CONNECT_WATCH_DELAYS.length - 1)]!;
    w.timer = timers.set(() => {
      w.timer = undefined;
      void check(w);
    }, Math.max(0, Math.min(delay, w.until - ports.now())));
  }

  async function check(w: Watch) {
    if (watch !== w) return;
    if (!get().signedIn) {
      stopWatch(null);
      return;
    }
    w.reads += 1;
    await accounts();
    if (watch !== w) return;
    if (connectArrived(bots().accounts.list, w.toolkit, w.before)) stopWatch("connected");
    else if (ports.now() >= w.until) stopWatch("notSeen");
    else schedule(w);
  }

  async function markRead(bot: string) {
    const port = ports.bots;
    const entry = bots().list.find((b) => b.id === bot);
    if (!port || !entry?.unread) return;
    patch({ list: bots().list.map((b) => (b.id === bot ? { ...b, unread: 0 } : b)) });
    try {
      await port.read(bot);
    } catch {
      // The engine's count comes back with the next list.
    }
  }

  const setMemory = (bot: string, change: Partial<BotMemory>) =>
    patch({ memory: { ...bots().memory, [bot]: { ...(bots().memory[bot] ?? emptyMemory), ...change } } });

  let memoryRead = 0;
  /** Reads a bot's notes, or changes them: every answer is the lines that are left. A read is dropped when a later one or
   *  a change was asked for meanwhile. */
  async function memory(bot: string, change?: (port: BotsPort) => Promise<unknown>): Promise<boolean> {
    const port = ports.bots;
    if (!port || !get().memoryAvailable || bots().memory[bot]?.busy) return false;
    const attempt = ++memoryRead;
    setMemory(bot, change ? { busy: true, loading: false, error: null } : { loading: true });
    const settled = { loading: false, ...(change && { busy: false }) };
    try {
      const lines = parseMemory(await (change ? change(port) : port.memory(bot)));
      if (!change && attempt !== memoryRead) return false;
      setMemory(bot, lines ? { ...settled, lines, error: null } : { ...settled, error: "Its notes weren’t readable." });
      return !!lines;
    } catch (error) {
      if (change || attempt === memoryRead) setMemory(bot, { ...settled, error: localBotWords(error) });
      return false;
    }
  }

  /** Says something to a bot: the engine answers with the person's message as it stands, and the rest arrives on its own.
   *  A refusal is said on the bot, and what the person wrote stays with them. */
  async function tell(bot: string, ask: (port: BotsPort) => Promise<unknown> | undefined): Promise<boolean> {
    const port = ports.bots;
    if (!port || !get().chatAvailable) return false;
    const said = { ...bots().said };
    delete said[bot];
    patch({ said });
    try {
      const message = parseBotMessage((await ask(port) as { message?: unknown } | null | undefined)?.message);
      if (message) put(bot, message, true);
      return true;
    } catch (error) {
      say(bot, wordsFor(bot, error), localBotRefusalTone(error));
      return false;
    }
  }

  /** One control at a time per bot; its answer in words on the bot. */
  async function control(bot: string, word: string, work: (port: BotsPort) => Promise<{ word: string; tone: Tone } | null>) {
    const port = ports.bots;
    if (!port || bots().pending[bot]) return;
    setPending(bot, word);
    const said = { ...bots().said };
    delete said[bot];
    patch({ said });
    try {
      const done = await work(port);
      if (done) say(bot, done.word, done.tone);
    } catch (error) {
      say(bot, wordsFor(bot, error), localBotRefusalTone(error));
    }
    // Still pending while the list is read again: a second change made right after "Saved." would otherwise be built
    // from the bot as it was before this one, and undo it.
    try {
      await load();
    } finally {
      setPending(bot, null);
    }
  }

  /** The words typed in a bot's Settings, until they're saved or discarded (null). */
  function draft(bot: string, texts: BotTexts | null) {
    const drafts = { ...bots().drafts };
    if (texts) drafts[bot] = texts;
    else delete drafts[bot];
    patch({ drafts });
  }

  async function save(form: BotForm): Promise<boolean> {
    const port = ports.bots;
    if (!port) return false;
    if (bots().list.find((b) => b.id === form.id)?.newer) {
      say(form.id, NEWER_BOT, "failed");
      return false;
    }
    const asked = form;
    form = withoutRemovedProject(form, bots().list.find((b) => b.id === form.id)?.project?.id ?? null, get().projects);
    const problem = formProblem(form, get().projects, get().agents);
    if (problem) {
      say(form.id, problem, "failed");
      return false;
    }
    let ok = false;
    await control(form.id, "Saving", async (p) => {
      await p.save(draftOf(form));
      ok = true;
      return { word: form === asked ? "Saved." : "Saved. Its project was removed from Vix Code, so it no longer reads it.", tone: "done" };
    });
    // The words it saved aren't a draft any more; ones typed since, or not part of this save, are.
    const typed = bots().drafts[form.id];
    if (ok && typed && typed.name === form.name && typed.purpose === form.purpose && typed.instructions === form.instructions) draft(form.id, null);
    return ok;
  }

  /** The bots that read a removed project's folder, by project, kept in this window's storage until it's back. */
  function unlinked(): Record<string, string[]> {
    try {
      const kept: unknown = JSON.parse(ports.preferences?.getItem(UNLINKED_KEY) ?? "{}");
      return Object.fromEntries(Object.entries(kept && typeof kept === "object" ? kept : {}).filter(([, ids]) => Array.isArray(ids) && ids.every((id) => typeof id === "string")));
    } catch {
      return {};
    }
  }
  function keepUnlinked(project: string, ids: string[]) {
    const { [project]: _before, ...others } = unlinked();
    if (!ids.length && !_before) return;
    try { ports.preferences?.setItem(UNLINKED_KEY, JSON.stringify(ids.length ? { ...others, [project]: ids } : others)); } catch { /* They stay without it. */ }
  }

  /** A bot that is being saved or run right now is waited for: `save` does nothing while a control is pending.
   *  (A run is at most two minutes of reading and five of writing; this waits a little longer.) */
  async function atRest(id: string) {
    for (let tries = 0; tries < 1800 && bots().pending[id]; tries += 1) await new Promise((done) => setTimeout(done, 250));
  }

  /** A project's folder is back: the bots that read it do again, unless the person gave them another meanwhile. */
  async function projectBack(project: string) {
    for (const id of unlinked()[project] ?? []) {
      await atRest(id);
      const bot = bots().list.find((b) => b.id === id);
      if (bot && !bot.project && get().projects.some((each) => each.id === project)) await save({ ...formOf(bot), project });
    }
    if (get().projects.some((each) => each.id === project)) keepUnlinked(project, []);
  }

  /** A project left Vix Code's list: its bots stop reading its folder (they keep their other sources and schedule), until
   *  it's back, or `forGood`. */
  async function forgetProject(project: string, forGood = false) {
    const mine = bots().list.filter((b) => b.project?.id === project);
    if (forGood || mine.length) keepUnlinked(project, forGood ? [] : mine.map(({ id }) => id));
    for (const { id } of mine) {
      // Read again after the wait: the bot would keep the folder.
      await atRest(id);
      if (bots().pending[id]) { say(id, "Its project was removed from Vix Code, but the bot was busy. Open its Settings and save it once.", "failed"); continue; }
      const bot = bots().list.find((b) => b.id === id);
      if (bot?.project?.id === project) await save(formOf(bot));
    }
  }

  /** What the person's plan holds: Free's while signed out; signed in, the server's last answer (kept, so it holds
   *  offline), and no limit while it never gave one. */
  function limits(): PlanLimits | null {
    const { user, signedIn } = get();
    if (user === undefined) return null;
    if (!signedIn) return FREE_LIMITS;
    if (bots().accounts.limits) return bots().accounts.limits;
    try {
      return readLimits(ports.preferences?.getItem(LIMITS_KEY) ?? null, user);
    } catch {
      return null;
    }
  }

  /** Why another bot can't be made, in one line; null while there is room. Bots that exist are never asked. */
  const botsFull = () => fullLine(bots().list.length, limits()?.bots ?? null, "bots");

  /** A template a bot can be made from now: an account template only once an active account of each need is connected. */
  const usable = (id: TemplateID | null) => {
    const template = templateOf(id);
    return template && (!template.accounts || accountsFor(template.accounts, bots().accounts.list)) ? template : undefined;
  };

  const patchSheet = (change: Partial<NewBotSheet>) => {
    const sheet = bots().sheet;
    if (sheet) patch({ sheet: { ...sheet, ...change } });
  };

  return {
    load,
    limits,
    botsFull,
    messages,
    sources,
    connectors,
    accounts,
    /**
     * Opens the app's own connect page in the browser (Rust checks the address), then watches the list for the account:
     * read again when the window comes back and on a backoff, for two minutes at most.
     */
    async connectAccount(toolkit: ToolkitID) {
      const port = ports.connectedAccounts;
      if (!port || bots().accounts.busy) return;
      stopWatch(null);
      setAccounts({ busy: toolkit, error: null, connecting: null });
      // What was listed before: only an account that wasn't active then ends the watch.
      const before = new Map((bots().accounts.list ?? []).map((a) => [a.id, a.state] as const));
      let result: unknown;
      try {
        result = await port.connect(toolkit);
      } catch (error) {
        const failure = accountsFailureWords(error);
        setAccounts({ busy: null, error: failure });
        if (failure.reason !== "planLimit") return;
        // The plan filled up since the list was read. Read again, it says so itself; if it can't, the refusal stays.
        await accounts();
        if (get().signedIn && !bots().accounts.error && !appsFull(bots().accounts.list, limits())) setAccounts({ error: failure });
        return;
      }
      if (!get().signedIn || bots().accounts.connecting) {
        setAccounts({ busy: null });
        return;
      }
      setAccounts({ busy: null, connecting: { toolkit, state: "waiting", ...(result === "port_busy" && { portBusy: true }) } });
      watch = { toolkit, before, until: ports.now() + CONNECT_WATCH_MS, reads: 0, timer: undefined };
      schedule(watch);
    },
    /** The native callback can arrive after the polling watch ended or the person left the cards. */
    async connectionCompleted(payload: unknown) {
      const connecting = parseCompletion(payload);
      if (!connecting || !get().signedIn) return;
      stopWatch(null);
      setAccounts({ connecting });
      await accounts(true);
    },
    /** The window came back (focus, or shown again) while a connect is watched: read the list now. */
    accountsReturned() {
      const w = watch;
      if (!w) {
        if (bots().accounts.connecting?.state === "notSeen") void accounts();
        return;
      }
      if (w.timer !== undefined) timers.clear(w.timer);
      w.timer = undefined;
      void check(w);
    },
    /** The person stopped waiting, the view showing the accounts went away, or they signed out: no more reads, and
     *  what the connect said goes. */
    cancelConnect() {
      stopWatch(null);
      if (bots().accounts.connecting) setAccounts({ connecting: null });
    },
    /** Removes the account from Vixentio, for every bot; the list is read again after. */
    disconnectAccount: (account: string) => disconnect([account]),
    /**
     * Removes an app from Vixentio: the card's account and any earlier sign-in of that app still listed, for every bot,
     * one after another (a refusal stops there and says so). The list is read again after.
     */
    disconnectApp(toolkit: ToolkitID) {
      const card = appCards(bots().accounts.list).find((c) => c.toolkit === toolkit);
      return card && card.accounts.length ? disconnect(card.accounts) : Promise.resolve(false);
    },
    /**
     * A bot reads an app or stops reading it, through `bots_save` like every other source: on reads the app's card
     * account (in place of an earlier sign-in the bot still names), off drops every account of that app.
     */
    setApp(bot: string, toolkit: ToolkitID, on: boolean) {
      const entry = bots().list.find((b) => b.id === bot);
      const list = bots().accounts.list;
      const card = appCards(list).find((c) => c.toolkit === toolkit);
      if (!entry || !card) return Promise.resolve(false);
      const next = withApp(entry.sources, card, on, LIMITS.sources, list);
      return next ? save({ ...formOf(entry), sources: next as BotSource[] }) : Promise.resolve(false);
    },
    /** The Figma files a bot reads comments from. */
    setFiles(bot: string, files: BotFile[]) {
      const entry = bots().list.find((b) => b.id === bot);
      if (!entry) return Promise.resolve(false);
      return save({ ...formOf(entry), sources: entry.sources.map((s) => (s.toolkit === "figma" ? { ...s, files } : s)) });
    },
    /** Names a connector on a bot or stops naming it, through `bots_save` like every other source. */
    setConnector(bot: string, name: string, on: boolean) {
      const entry = bots().list.find((b) => b.id === bot);
      if (!entry) return Promise.resolve(false);
      return save({ ...formOf(entry), sources: toggleConnector(entry.sources, name, on) });
    },
    /** A bot's home opened: its conversation, its sources, and its unread cleared. */
    async open(bot: string) {
      await Promise.all([messages(bot), sources({ bot }), markRead(bot)]);
    },
    older: (bot: string) => messages(bot, true),
    /** Activity's Mark as seen: the bot's unread cleared without opening its home. */
    read: markRead,
    notification(method: string, params: Record<string, unknown>) {
      if (method === "bots.changed") {
        void load();
        // A run that just ended may have changed the notes on screen.
        const { viewing } = get();
        if (viewing && bots().memory[viewing]) void memory(viewing);
        return;
      }
      if (method !== "bots.message" || typeof params.bot !== "string") return;
      const bot = params.bot.toLowerCase();
      const message = parseBotMessage(params.message);
      if (message) {
        // A card needs the conversation it belongs to, also when the bot isn't on screen; it's asked for before the
        // message is put in, so the page can't leave it out.
        const read = message.request && !bots().messages[bot] ? messages(bot) : null;
        arrived.get(bot)?.push(message);
        put(bot, message);
        if (message.request) void Promise.resolve(read).then(() => work?.(bot, message));
      }
      if (get().viewing === bot) void markRead(bot);
      void load();
    },
    run: (bot: string) => control(bot, "Starting", async (port) => {
      await port.run(bot);
      return null;
    }),
    stop: (bot: string) => control(bot, "Stopping", async (port) => {
      await port.stop(bot);
      return { word: "Stopped.", tone: "done" };
    }),
    remove: (bot: string) => control(bot, "Deleting", async (port) => {
      await port.remove(bot);
      const messages = { ...bots().messages };
      delete messages[bot];
      const memory = { ...bots().memory };
      delete memory[bot];
      patch({ messages, memory });
      draft(bot, null);
      return null;
    }),
    /** The person's words, kept as a preference the next run's brief quotes. The engine sends no notice for it. */
    async note(bot: string, text: string): Promise<boolean> {
      const port = ports.bots;
      const words = text.trim();
      if (!port || !words || bots().pending[bot]) return false;
      setPending(bot, "Saving");
      try {
        const answer = await port.note(bot, words);
        const message = parseBotMessage((answer as { message?: unknown } | null)?.message);
        const conversation = bots().messages[bot] ?? { loading: false, items: [], more: false, error: null };
        if (message) patch({ messages: { ...bots().messages, [bot]: { ...conversation, items: [...conversation.items, message] } } });
        setPending(bot, null);
        return true;
      } catch (error) {
        setPending(bot, null);
        say(bot, wordsFor(bot, error), "failed");
        return false;
      }
    },
    /** A message the bot answers in the thread; false when it wasn't taken (why is on the bot). */
    say: (bot: string, text: string) => tell(bot, (port) => port.say?.(bot, text.trim())),
    /** One of its own suggestions, for it to do. */
    act: (bot: string, message: string, suggestion: number) => tell(bot, (port) => port.act?.(bot, message, suggestion)),
    again: (bot: string, message: string) => tell(bot, (port) => port.again?.(bot, message)),
    async sayStop(bot: string, message: string) {
      try {
        await ports.bots?.sayStop?.(bot, message);
      } catch (error) {
        // It had finished: the answer is there or on its way.
        if ((error as { reason?: unknown } | null)?.reason !== "notRunning") say(bot, wordsFor(bot, error), "failed");
      }
    },
    /** The person's edits, kept so the bot goes on from the draft they see. */
    async editDraft(bot: string, message: string, draft: MailDraft) {
      const current = bots().messages[bot]?.items.find((m) => m.id === message);
      if (!current?.draft) return;
      put(bot, { ...current, draft });
      try {
        await ports.bots?.draft?.(bot, message, draft);
      } catch (error) {
        say(bot, wordsFor(bot, error), "failed");
      }
    },
    /** Opens a draft in the person's own mail. Nothing is sent. */
    async openDraft(bot: string, draft: MailDraft, place: MailPlace) {
      try {
        await ports.bots?.openDraft?.(draft, place);
      } catch (error) {
        say(bot, wordsFor(bot, error), localBotRefusalTone(error));
      }
    },
    memory: (bot: string) => memory(bot),
    /** The person's own line; false when it wasn't kept (why is on the memory). */
    remember(bot: string, text: string): Promise<boolean> {
      const problem = memoryLineProblem(text, bots().memory[bot]?.lines.length ?? 0);
      if (problem) {
        setMemory(bot, { error: problem });
        return Promise.resolve(false);
      }
      return memory(bot, (port) => port.memoryAdd(bot, text.trim()));
    },
    forget: (bot: string, line: string) => memory(bot, (port) => port.memoryRemove(bot, line)),
    forgetAll: (bot: string) => memory(bot, (port) => port.memoryClear(bot)),
    async rate(bot: string, message: string, useful: boolean | null) {
      const port = ports.bots;
      const conversation = bots().messages[bot];
      if (!port || !conversation) return;
      const swap = (value: boolean | null) => patch({ messages: { ...bots().messages, [bot]: {
        ...bots().messages[bot]!, items: bots().messages[bot]!.items.map((m) => (m.id === message ? { ...m, useful: value } : m)) } } });
      const before = conversation.items.find((m) => m.id === message)?.useful ?? null;
      swap(useful);
      try {
        await port.rate(bot, message, useful);
      } catch (error) {
        swap(before);
        say(bot, wordsFor(bot, error), "failed");
      }
    },
    save,
    draft,
    forgetProject,
    projectBack,
    setEnabled: (form: BotForm, enabled: boolean) => save({ ...form, enabled }),
    /** A request was started from a suggestion: remembered by id so Recent can list it while the app holds it. */
    started(bot: string, suggestion: string, request: string) {
      const list = [...(bots().started[bot] ?? []).filter((s) => s.suggestion !== suggestion), { suggestion, request }].slice(-20);
      const started = { ...bots().started, [bot]: list };
      patch({ started });
      try {
        ports.preferences?.setItem(STARTED_KEY, JSON.stringify(started));
      } catch {
        // Kept for this session.
      }
    },
    restoreStarted() {
      try {
        patch({ started: readStarted(ports.preferences?.getItem(STARTED_KEY) ?? null) });
      } catch {
        // Nothing kept.
      }
    },
    openSheet(template: TemplateID | null = null, project: string | null = null) {
      if (bots().sheet?.saving) return;
      const chosen = usable(template);
      patch({ sheet: { template, form: chosen ? formFromTemplate(chosen, ports.newID(), project, bots().accounts.list) : null, saving: false, problem: null } });
    },
    chooseTemplate(template: TemplateID, project: string | null) {
      const chosen = usable(template);
      if (!chosen || bots().sheet?.saving) return;
      patchSheet({ template, form: formFromTemplate(chosen, bots().sheet?.form?.id ?? ports.newID(), project, bots().accounts.list), problem: null });
    },
    editSheet(change: Partial<BotForm>) {
      const form = bots().sheet?.form;
      if (form) patchSheet({ form: { ...form, ...change }, problem: null });
    },
    closeSheet() {
      if (!bots().sheet?.saving) patch({ sheet: null });
    },
    /** Saves the sheet; the new bot's id on success. */
    async saveSheet(): Promise<string | null> {
      const port = ports.bots;
      const sheet = bots().sheet;
      if (!port || !sheet?.form || sheet.saving) return null;
      const waits = sheet.form.sources.some((s) => s.toolkit === "figma" && !s.files?.length) ? FILE_WORDS.none : null;
      const problem = botsFull() ?? formProblem(sheet.form, get().projects, get().agents) ?? waits;
      if (problem) {
        patchSheet({ problem });
        return null;
      }
      patchSheet({ saving: true, problem: null });
      try {
        await port.save(draftOf(sheet.form));
      } catch (error) {
        patchSheet({ saving: false, problem: localBotWords(error) });
        return null;
      }
      const id = sheet.form.id;
      patch({ sheet: null });
      await load();
      return id;
    },
  };
}

export type LocalBotControls = ReturnType<typeof createLocalBots>;
