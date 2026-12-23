// Accounts connected through Vixentio (`TOOLKITS`: 34 apps, from Gmail to Figma). Vixentio's server makes
// every Composio call with its own Composio account; Rust (src-tauri/src/connectors.rs) lists the person's accounts,
// opens Composio's hosted connect page, disconnects one, and reads one for a bot's run. Vix Code holds no key and
// never calls Composio. Pure: Rust's answers in, the Connectors tab's rows, words and what a template can use out.
// Every name, label and count shown comes from those answers; nothing here is invented.

import type { Tone } from "@vixentio/ui";

import { brandNamed, type BrandKind } from "../../../packages/ui/src/brands/brandFor.ts";
import type { BotFile } from "./figmaFiles.ts";
import { fullLine, type PlanLimits } from "./planLimits.ts";

export type ToolkitID =
  | "gmail" | "googlecalendar" | "outlook" | "slack" | "notion" | "linear" | "sentry"
  | "github" | "googledrive" | "googledocs" | "googlesheets" | "googletasks" | "supabase"
  | "stripe" | "todoist" | "asana" | "trello" | "clickup" | "monday"
  | "hubspot" | "salesforce" | "intercom" | "zendesk" | "google_analytics" | "google_search_console"
  | "microsoft_teams" | "one_drive" | "confluence" | "airtable" | "calendly" | "gitlab"
  | "pagerduty" | "quickbooks" | "figma";

/** The apps, with the names people call them by. The tab shows them by what they're for (`APP_GROUPS`). */
export const TOOLKITS: readonly { id: ToolkitID; name: string }[] = [
  { id: "gmail", name: "Gmail" },
  { id: "googlecalendar", name: "Google Calendar" },
  { id: "outlook", name: "Outlook" },
  { id: "slack", name: "Slack" },
  { id: "notion", name: "Notion" },
  { id: "linear", name: "Linear" },
  { id: "sentry", name: "Sentry" },
  { id: "github", name: "GitHub" },
  { id: "googledrive", name: "Google Drive" },
  { id: "googledocs", name: "Google Docs" },
  { id: "googlesheets", name: "Google Sheets" },
  { id: "googletasks", name: "Google Tasks" },
  { id: "supabase", name: "Supabase" },
  { id: "stripe", name: "Stripe" },
  { id: "todoist", name: "Todoist" },
  { id: "asana", name: "Asana" },
  { id: "trello", name: "Trello" },
  { id: "clickup", name: "ClickUp" },
  { id: "monday", name: "monday.com" },
  { id: "hubspot", name: "HubSpot" },
  { id: "salesforce", name: "Salesforce" },
  { id: "intercom", name: "Intercom" },
  { id: "zendesk", name: "Zendesk" },
  { id: "google_analytics", name: "Google Analytics" },
  { id: "google_search_console", name: "Google Search Console" },
  { id: "microsoft_teams", name: "Microsoft Teams" },
  { id: "one_drive", name: "OneDrive" },
  { id: "confluence", name: "Confluence" },
  { id: "airtable", name: "Airtable" },
  { id: "calendly", name: "Calendly" },
  { id: "gitlab", name: "GitLab" },
  { id: "pagerduty", name: "PagerDuty" },
  { id: "quickbooks", name: "QuickBooks" },
  { id: "figma", name: "Figma" },
];

/** What a server that doesn't say (`toolkits`) offers: the apps it had before it could. */
export const FIRST_TOOLKITS: readonly ToolkitID[] = ["gmail", "googlecalendar", "outlook", "slack", "notion", "linear"];

export const isToolkit = (word: unknown): word is ToolkitID => TOOLKITS.some((t) => t.id === word);
export const toolkitName = (id: ToolkitID) => TOOLKITS.find((t) => t.id === id)?.name ?? id;
/** An app's own mark, by its product name (`brandNamed`). Slack, GitLab and six others have none, because their owners
 *  don't allow it (packages/ui/src/brands/SOURCES.md): they get a line picture of what they're for (`TOOLKIT_ICONS`). */
export const toolkitBrand = (id: ToolkitID): BrandKind | null => brandNamed(toolkitName(id));

/** What each app's account gives a bot before its run (Rust's fixed reads, the server's allowlist). */
export const TOOLKIT_READS: Record<ToolkitID, string> = {
  gmail: "The last two days of your inbox: senders, subjects and the start of each mail. Attachments are never read.",
  googlecalendar: "Your events today and tomorrow: times, titles, places and descriptions.",
  outlook: "The last two days of your inbox and your events today and tomorrow. Attachments are never read.",
  slack: "Messages from the last two days that mention you, with their channel and link.",
  notion: "The titles and links of the pages edited most recently. Page contents aren’t read.",
  linear: "The issues assigned to you: titles, states and links.",
  sentry: "Open errors seen in the last day: titles, projects, counts and links. Stack traces and your users’ data aren’t read.",
  github: "Open pull requests and issues that involve you, changed in the last two days. Code isn’t read.",
  googledrive: "Names and links of files changed in the last two days, and who changed them. File contents aren’t read.",
  googledocs: "The five documents edited most recently: titles, links and the start of each text.",
  googlesheets: "The three spreadsheets edited most recently: titles, links and the first rows of the first tab.",
  googletasks: "Your open tasks: titles, notes and due dates.",
  supabase: "Your projects’ names, their health and security warnings. Tables, rows and keys are never read.",
  stripe: "Disputes and failed payments of the last two days: amounts, reasons and links. Card details and your customers’ names aren’t read.",
  todoist: "Your tasks due today or overdue: titles, dates and links.",
  asana: "Your open tasks: titles, due dates and links.",
  trello: "Open cards you’re on: titles, due dates and links.",
  clickup: "Your open tasks: titles, states, due dates and links.",
  monday: "Items on the three boards used last: names, boards and groups.",
  hubspot: "Deals changed in the last two days: names, stages and amounts. Contacts aren’t read.",
  salesforce: "Open opportunities changed in the last two days: names, stages, amounts and close dates. Contacts aren’t read.",
  intercom: "Open conversations of the last two days: subject and the start of the first message.",
  zendesk: "Tickets seen or assigned last: subjects, states and the start of each. Customers’ addresses aren’t read.",
  google_analytics: "Visitors, sessions and top pages of up to three sites, last week against the week before.",
  google_search_console: "Clicks, impressions and top searches of up to three sites, last week against the week before.",
  microsoft_teams: "Messages from the last two days that mention you, with their link.",
  one_drive: "Names and links of the files used most recently. File contents aren’t read.",
  confluence: "Pages changed in the last two days: titles, spaces and links. Page contents aren’t read.",
  airtable: "The first table of up to three bases: the newest ten records’ first fields.",
  calendly: "Meetings booked for today and tomorrow: names, times and places. Guests’ addresses aren’t read.",
  gitlab: "Your open to-dos: merge requests, issues and mentions, with links. Code isn’t read.",
  pagerduty: "Open incidents: titles, services, urgency and links.",
  quickbooks: "Overdue invoices: numbers, amounts and due dates. Customers’ addresses aren’t read.",
  figma: "Open comments of the last two days in up to three files you choose: the file’s name, who wrote each comment, and its text. The design isn’t read.",
};

/** A connected account is 1 to 64 letters, digits, `_` or `-` (Rust and the engine check it again). */
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Every app, with the sign-ins that were left unfinished (Rust's bound). */
export const MOST_ACCOUNTS = 100;
/** Connected accounts one bot may read (the engine's and Rust's bound). */
export const MOST_BOT_ACCOUNTS = 4;
const LABEL = 80;

export interface ConnectedAccount {
  /** Composio's id for the account (`ca_…`): sent back to Rust, never shown. */
  id: string;
  toolkit: ToolkitID;
  /** The account's email address, when the server's label is one; null otherwise (see `personLabel`). */
  label: string | null;
  /** `needsAttention`: Composio says it must be connected again (expired, revoked, failed). */
  state: "active" | "needsAttention";
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const oneLine = (text: string) => !/[\u0000-\u001f\u007f\u2028\u2029]/.test(text);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/**
 * The label a person may see. The server's label is Composio's alias, else its `word_id` (`gmail_quiet-harbor`); Vixentio
 * sets no alias, so today it is an internal name. Only an email address is the person's own words for the account; any
 * other label is dropped here, so no view can show it.
 */
export function personLabel(label: unknown): string | null {
  if (typeof label !== "string") return null;
  const text = label.trim();
  return text.length <= LABEL && oneLine(text) && EMAIL.test(text) ? text : null;
}

/** Rust's `connectors_list` answer, bounded again: valid ids, known apps, an email label or none, each once, at most a hundred. */
export function parseAccounts(answer: unknown): ConnectedAccount[] | null {
  if (!isRow(answer) || !Array.isArray(answer.accounts)) return null;
  const accounts: ConnectedAccount[] = [];
  for (const row of answer.accounts) {
    if (!isRow(row) || typeof row.id !== "string" || !ACCOUNT_ID.test(row.id) || !isToolkit(row.toolkit)) continue;
    if (row.state !== "active" && row.state !== "needsAttention") continue;
    if (accounts.some((a) => a.id === row.id)) continue;
    accounts.push({ id: row.id, toolkit: row.toolkit, label: personLabel(row.label), state: row.state });
    if (accounts.length === MOST_ACCOUNTS) break;
  }
  return accounts;
}

/** The apps the server offers: its own word (`toolkits`), else the first six. */
export function parseOffered(answer: unknown): readonly ToolkitID[] {
  if (!isRow(answer) || !Array.isArray(answer.toolkits)) return FIRST_TOOLKITS;
  const words: unknown[] = answer.toolkits;
  return TOOLKITS.map((t) => t.id).filter((id) => words.includes(id));
}

// ---- The store's entry ---------------------------------------------------------------------------------------------

const COMPLETION_FAILURES = {
  someone_elses_connection: "This sign-in belongs to someone else's connection.",
  expired: "This link expired. Start again from Vix Code.",
  connectors_unavailable: "Connected accounts aren't available right now.",
  composio_refused: "Composio couldn't finish this sign-in. Try again.",
  rate_limited: "Too many requests. Wait a moment, then try again.",
  unauthorized: "Sign in to Vixentio again to connect this account.",
  plan_limit: "Your plan’s connected apps are all in use, so this one wasn’t added.",
  busy: "Vixentio is busy right now. Try again in a moment.",
};

type Completion = { state: "connected"; toolkit: ToolkitID } | { state: keyof typeof COMPLETION_FAILURES; toolkit?: never };

/** Keep just the fixed outcome and, for a successful sign-in, the app that connected. */
export function parseCompletion(value: unknown): Completion | null {
  if (!isRow(value)) return null;
  const { state, toolkit } = value;
  if (state === "connected" && isToolkit(toolkit)) return { state, toolkit };
  return typeof state === "string" && Object.hasOwn(COMPLETION_FAILURES, state)
    ? { state: state as keyof typeof COMPLETION_FAILURES } : null;
}

export interface AccountsEntry {
  loading: boolean;
  /** null until Rust answered once. */
  list: ConnectedAccount[] | null;
  /** The apps the server offers (`parseOffered`). */
  offered: readonly ToolkitID[];
  error: { reason: string; words: string } | null;
  /** What the plan holds, from the last answer that said; null before one did. */
  limits: PlanLimits | null;
  /** The app being connected or the account being disconnected, while Rust works on it. */
  busy: string | null;
  /** The native outcome, or the polling state while waiting for an older server. */
  connecting: Completion | { toolkit: ToolkitID; state: "waiting" | "notSeen"; portBusy?: boolean } | null;
}
export const emptyAccounts: AccountsEntry = { loading: false, list: null, offered: FIRST_TOOLKITS, error: null, limits: null, busy: null, connecting: null };

/** How long a connect is watched for, and the waits between reads (the last repeats). */
export const CONNECT_WATCH_MS = 120_000;
export const CONNECT_WATCH_DELAYS: readonly number[] = [2_000, 3_000, 5_000, 8_000, 12_000, 15_000];

/**
 * Whether the account a connect waits for is in the list: an active account of that app that wasn't active before the
 * connect (a new one, or one that needed attention and works again).
 */
export function connectArrived(list: readonly ConnectedAccount[] | null, toolkit: ToolkitID, before: ReadonlyMap<string, ConnectedAccount["state"]>): boolean {
  return (list ?? []).some((a) => a.toolkit === toolkit && a.state === "active" && before.get(a.id) !== "active");
}

/** Where the tab's accounts group is: what the person sees and may do. */
export type AccountsPhase = "olderEngine" | "signedOut" | "loading" | "failed" | "none" | "listed";

export function accountsPhase(entry: AccountsEntry, signedIn: boolean, available: boolean): AccountsPhase {
  if (!available) return "olderEngine";
  if (!signedIn || entry.error?.reason === "notSignedIn") return "signedOut";
  if (!entry.list) return entry.error ? "failed" : "loading";
  return entry.list.length ? "listed" : "none";
}

// ---- A bot's sources -----------------------------------------------------------------------------------------------

/** The part of a bot's source this file needs (localBots.ts's `BotSource`). */
export interface AccountSource { kind: string; toolkit?: ToolkitID; account?: string; files?: readonly BotFile[] }

export const readsAccount = (sources: readonly AccountSource[], id: string) => sources.some((s) => s.kind === "account" && s.account === id);
export const accountSources = <S extends AccountSource>(sources: readonly S[]) => sources.filter((s) => s.kind === "account");

/** Whether one more account fits: four a bot, eight sources in all. */
export function accountFits(sources: readonly AccountSource[], mostSources: number): boolean {
  return accountSources(sources).length < MOST_BOT_ACCOUNTS && sources.length < mostSources;
}

// ---- One card per app ----------------------------------------------------------------------------------------------

/**
 * One card per app, in the tab's order. Composio keeps every sign-in that got past its start (failed, expired, revoked),
 * and the server lists them newest first, so the list can hold several of one app: the working account and the
 * leftovers of earlier attempts. A person has one Gmail, not one per attempt. The card stands for the newest working
 * account of the app, else the newest of any (which then needs reconnecting); the others are kept only so Disconnect
 * removes them too and a bot that still names one shows correctly.
 */
export interface AppCard {
  toolkit: ToolkitID;
  /** The account the card stands for; null when none of this app is listed. */
  account: ConnectedAccount | null;
  /** `none`: nothing listed; `active`: a working account; `needsAttention`: only accounts that must be connected again. */
  state: "none" | "active" | "needsAttention";
  /** Every listed account of this app, the card's own first: what Disconnect removes. Never shown. */
  accounts: readonly string[];
}

/** One card per app the server offers, and per app that still has an account listed. */
export function appCards(list: readonly ConnectedAccount[] | null, offered: readonly ToolkitID[] = FIRST_TOOLKITS): AppCard[] {
  return TOOLKITS.filter(({ id }) => offered.includes(id) || (list ?? []).some((a) => a.toolkit === id)).map(({ id }) => {
    const mine = (list ?? []).filter((a) => a.toolkit === id);
    const account = mine.find((a) => a.state === "active") ?? mine[0] ?? null;
    return {
      toolkit: id, account, state: account?.state ?? "none",
      accounts: account ? [account.id, ...mine.filter((a) => a !== account).map((a) => a.id)] : [],
    };
  });
}

/** Why no other app can be connected, in one line; null while there is room. An app counts once, and one the person
 *  already has (also one to sign in to again) always connects: the server's own rule. */
export const appsFull = (list: readonly ConnectedAccount[] | null, limits: PlanLimits | null): string | null =>
  fullLine(new Set((list ?? []).map((a) => a.toolkit)).size, limits?.apps ?? null, "apps");

/** What the apps are for, in the order the tab shows them; every app in one group. */
export const APP_GROUPS: readonly { title: string; apps: readonly ToolkitID[] }[] = [
  { title: "Mail, calendar and chat", apps: ["gmail", "googlecalendar", "outlook", "calendly", "slack", "microsoft_teams"] },
  { title: "Tasks", apps: ["linear", "todoist", "asana", "trello", "clickup", "monday", "googletasks"] },
  { title: "Docs and files", apps: ["notion", "googledrive", "googledocs", "googlesheets", "one_drive", "confluence", "airtable", "figma"] },
  { title: "Code and errors", apps: ["github", "gitlab", "sentry", "supabase", "pagerduty"] },
  { title: "Customers and sales", apps: ["hubspot", "salesforce", "intercom", "zendesk"] },
  { title: "Money", apps: ["stripe", "quickbooks"] },
  { title: "Traffic", apps: ["google_analytics", "google_search_console"] },
];

/** How many apps still fit one plain grid; with more, they get a search field and their groups' headings. */
export const PLAIN_APPS = 9;

/** The cards that hold something: a listed account, or one a bot still names. Those that need the person first. */
export function yourCards(cards: readonly AppCard[], uses: ReadonlyMap<ToolkitID, CardUse | null>): AppCard[] {
  const asks = (card: AppCard) => card.state === "needsAttention" || !!uses.get(card.toolkit)?.gone;
  const yours = cards.filter((card) => card.state !== "none" || asks(card));
  return [...yours.filter(asks), ...yours.filter((card) => !asks(card))];
}

/** The apps left to connect that match every word of a search (an app's name, what it gives or its group), by group. */
export function appGroups(cards: readonly AppCard[], query = ""): { title: string; cards: AppCard[] }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return APP_GROUPS.map(({ title, apps }) => ({
    title,
    cards: apps.flatMap((id) => cards.filter((card) => card.toolkit === id)).filter((card) => {
      const text = `${toolkitName(card.toolkit)} ${TOOLKIT_GIST[card.toolkit]} ${title}`.toLowerCase();
      return words.every((word) => text.includes(word));
    }),
  })).filter((group) => group.cards.length > 0);
}

/** What one bot does with an app's card. */
export interface CardUse {
  /** The bot reads an account of this app, listed or not: its switch is on. */
  on: boolean;
  /** It reads none that works while the card's account does: an earlier sign-in that failed, expired or went. */
  stale: boolean;
  /** It reads an account of this app and none of this app is listed any more. */
  gone: boolean;
}

/** The app of an account source: its own, else the list's for its id. */
const sourceApp = (source: AccountSource, list: readonly ConnectedAccount[] | null) =>
  source.toolkit ?? (list ?? []).find((a) => a.id === source.account)?.toolkit;

export function cardUse(card: AppCard, list: readonly ConnectedAccount[] | null, sources: readonly AccountSource[]): CardUse {
  const reads = accountSources(sources).filter((s) => s.account && sourceApp(s, list) === card.toolkit);
  const on = reads.length > 0;
  const working = reads.some((s) => (list ?? []).some((a) => a.id === s.account && a.state === "active"));
  return { on, stale: on && !working && card.state === "active", gone: on && card.state === "none" };
}

/**
 * A bot's sources with an app switched on or off. On reads the card's working account, in place of any earlier sign-in
 * of that app the bot still names; off drops every account of that app. Null when it can't be switched on: the card has
 * no working account, or the bot already reads four accounts or eight sources.
 */
export function withApp<S extends AccountSource>(sources: readonly S[], card: AppCard, on: boolean, mostSources: number,
  list: readonly ConnectedAccount[] | null = null): (S | AccountSource)[] | null {
  const without = sources.filter((s) => !(s.kind === "account" && sourceApp(s, list) === card.toolkit));
  if (!on) return without;
  if (card.state !== "active" || !card.account || !accountFits(without, mostSources)) return null;
  // The files the person chose stay when the account behind them changes.
  const files = sources.find((s) => s.kind === "account" && sourceApp(s, list) === card.toolkit)?.files;
  return [...without, { kind: "account", toolkit: card.toolkit, account: card.account.id, ...(files && { files }) }];
}

/** The names of the bots that read an app (any of its accounts, listed or not), each once. */
export function botsReading(toolkit: ToolkitID, list: readonly ConnectedAccount[] | null, bots: readonly { name: string; sources: readonly AccountSource[] }[]) {
  return bots.filter((bot) => accountSources(bot.sources).some((s) => s.account && sourceApp(s, list) === toolkit)).map((bot) => bot.name);
}

/**
 * What a card says on its face: a state word (none where the card shows Connect or Reconnect instead) and one line
 * under the app's name. In a bot's tab the line says whether this bot reads it; in Settings, the account's email or
 * what the app gives a bot.
 */
export function cardFace(card: AppCard, use: CardUse | null): { status: { word: string; tone: Tone } | null; line: string } {
  if (use?.gone) return { status: { word: CARD_WORDS.gone, tone: "waiting" }, line: CARD_WORDS.goneLine };
  if (card.state === "none") return { status: null, line: TOOLKIT_GIST[card.toolkit] };
  if (card.state === "needsAttention") return { status: null, line: CARD_WORDS.needsAttention };
  const line = !use ? card.account?.label ?? TOOLKIT_GIST[card.toolkit] : use.stale ? CARD_WORDS.staleLine : use.on ? CARD_WORDS.on : CARD_WORDS.off;
  return { status: { word: CARD_WORDS.connected, tone: "review" }, line };
}

/** Settings' line in an open card: which bots read the app. */
export function usedByWords(names: readonly string[]): string {
  return names.length ? `Used by ${names.join(", ")}` : CARD_WORDS.unused;
}

export const CARD_WORDS = {
  connected: "Connected",
  connect: "Connect",
  reconnect: "Reconnect",
  needsAttention: "Sign in again",
  gone: "Not connected",
  goneLine: "This bot still reads it",
  on: "On for this bot",
  off: "Off for this bot",
  reads: "This bot reads it",
  staleLine: "Reads an earlier sign-in",
  stale: "This bot still reads an earlier sign-in that stopped working.",
  staleFix: "Use this account",
  unused: "No bots use it",
} as const;

/** An account's second line: its email, else what the app gives a bot. */
export const accountLine = (row: Pick<ConnectedAccount, "toolkit" | "label">) => row.label ?? TOOLKIT_READS[row.toolkit];

/** An account's name on screen and in its controls' labels: the app, and its email when there is one ("Gmail · ada@acme.dev"). */
export const accountTitle = (row: Pick<ConnectedAccount, "toolkit" | "label">) => (row.label ? `${toolkitName(row.toolkit)} · ${row.label}` : toolkitName(row.toolkit));

/** Every word an account's controls carry, for screen readers too: names and emails only, never an id. */
export function accountControlWords(row: Pick<ConnectedAccount, "toolkit" | "label">) {
  const title = accountTitle(row);
  return {
    title,
    line: accountLine(row),
    /** The line as a row shows it: the email, else the gist of what the app gives a bot (`line` in full for readers). */
    short: row.label ?? TOOLKIT_GIST[row.toolkit],
    read: `Read ${title}`,
    reconnect: `Reconnect ${title}`,
    disconnect: `${ACCOUNT_WORDS.disconnect} ${title}`,
  };
}

/** The words of a card's controls: its app, and the account's email when there is one; never an id or word_id. */
export const cardControlWords = (card: AppCard) => accountControlWords({ toolkit: card.toolkit, label: card.account?.label ?? null });

// ---- Templates that need an account --------------------------------------------------------------------------------

/** One need: any of these apps (a mail template takes Gmail or Outlook). */
export type AccountNeed = readonly ToolkitID[];

/** The first active account for each need, in the list's order; null when one need has none. */
export function accountsFor(needs: readonly AccountNeed[], list: readonly ConnectedAccount[] | null): ConnectedAccount[] | null {
  const chosen: ConnectedAccount[] = [];
  for (const need of needs) {
    const found = (list ?? []).find((a) => a.state === "active" && need.includes(a.toolkit) && !chosen.includes(a));
    if (!found) return null;
    chosen.push(found);
  }
  return chosen;
}

/** "Gmail or Outlook": a need in words. */
export function needWords(need: AccountNeed): string {
  const names = need.map(toolkitName);
  return names.length <= 1 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

// ---- Words ---------------------------------------------------------------------------------------------------------

export const ACCOUNT_WORDS = {
  heading: "Connected accounts",
  /** Said once on the tab, where accounts are connected and chosen. */
  privacy: "What’s read passes through Vixentio’s server and Composio to this Mac and your agent’s model. Vixentio doesn’t store it.",
  signedOut: "Sign in to Vixentio to connect Gmail, Slack, Notion, Linear and more.",
  olderEngine: "Update the engine to read connected accounts.",
  loading: "Asking Vixentio…",
  none: "Nothing connected yet.",
  connectHeading: "Connect an app",
  connectNote: "Opens its sign-in page in your browser.",
  planFull: "Your plan has no room for another app.",
  search: "Search apps",
  noMatch: "No app matches.",
  disconnect: "Disconnect",
  disconnectNote: "Disconnecting removes the account from Vixentio, for every bot that reads it.",
  full: "This bot already reads four connected accounts or eight sources.",
  gone: "This account isn’t connected any more. Switch it off, or connect it again.",
  again: "Check again",
  readOnly: "Bots only read: nothing is sent, changed or deleted.",
} as const;

export const connectWord = (id: ToolkitID) => `Connect ${toolkitName(id)}`;

/** One short line per app for its tile: the gist of TOOLKIT_READS. */
export const TOOLKIT_GIST: Record<ToolkitID, string> = {
  gmail: "Recent mail, never attachments",
  googlecalendar: "Today’s and tomorrow’s events",
  outlook: "Recent mail and events",
  slack: "Messages that mention you",
  notion: "Recently edited pages",
  linear: "Issues assigned to you",
  sentry: "Open errors from the last day",
  github: "Pull requests and issues that involve you",
  googledrive: "Files changed in the last two days",
  googledocs: "The documents you edited last",
  googlesheets: "The spreadsheets you edited last",
  googletasks: "Your open tasks",
  supabase: "Health and security warnings",
  stripe: "Disputes and failed payments",
  todoist: "Tasks due today or overdue",
  asana: "Tasks assigned to you",
  trello: "Cards you are on",
  clickup: "Tasks assigned to you",
  monday: "Items on the boards you used last",
  hubspot: "Deals that changed",
  salesforce: "Opportunities that changed",
  intercom: "Open conversations",
  zendesk: "Recent tickets",
  google_analytics: "Visits, week against week",
  google_search_console: "Clicks from Google, week against week",
  microsoft_teams: "Messages that mention you",
  one_drive: "Files used most recently",
  confluence: "Pages that changed",
  airtable: "Newest records",
  calendly: "Meetings today and tomorrow",
  gitlab: "Your open to-dos",
  pagerduty: "Open incidents",
  quickbooks: "Overdue invoices",
  figma: "Open comments in files you choose",
};

/** An app connected with a key the person makes there and pastes on Composio's page: what to do before that page opens.
 *  Vix Code has no field for the key and never sees it. */
export interface KeyGuide { words: string; open: string; opens: string; go: string }
export const KEY_GUIDES: Partial<Record<ToolkitID, KeyGuide>> = {
  stripe: {
    words: "Stripe connects with a restricted key. In Stripe, open Developers > API keys > Create restricted key, set Charges and Disputes to Read and leave everything else on None. Paste it on the next page. Never use your secret key.",
    open: "Open Stripe’s API keys",
    opens: "Opens dashboard.stripe.com in your browser",
    go: "Continue",
  },
};

/** What the person reads while a connect is watched, and after. */
export function connectingWords(connecting: NonNullable<AccountsEntry["connecting"]>): string {
  if (!connecting.toolkit) return COMPLETION_FAILURES[connecting.state];
  if (connecting.state === "waiting" && connecting.portBusy) return "Couldn't listen for the end of sign-in; port 28479 is in use";
  const name = toolkitName(connecting.toolkit);
  if (connecting.state === "connected") return `${name} is connected.`;
  const pastes = !!KEY_GUIDES[connecting.toolkit];
  if (connecting.state === "notSeen") return pastes ? `${name} isn’t connected yet. If you pasted the key, check again.` : `${name} isn’t connected yet. If you finished signing in, check again.`;
  if (pastes) return `Paste the key on the page in your browser, not here. Vix Code checks on its own.`;
  return `Finish signing in to ${name} in your browser. Vix Code checks on its own.`;
}

/** A refusal is already under the cards. Keep its sentence when a failed refresh hides the cards. */
export function accountProblem(entry: AccountsEntry, phase: AccountsPhase): string | null {
  if (entry.connecting && !entry.connecting.toolkit) {
    return phase === "failed" || phase === "signedOut" ? connectingWords(entry.connecting) : null;
  }
  return phase === "signedOut" ? null : entry.error?.words ?? null;
}

/** The refusal's words: Rust's own sentence (a fixed one, never the server's text). */
export function accountsFailureWords(error: unknown): { reason: string; words: string } {
  const reason = isRow(error) && typeof error.reason === "string" ? error.reason : "internal";
  const message = isRow(error) && typeof error.message === "string" && error.message.length <= 200 && oneLine(error.message) ? error.message : null;
  return { reason, words: message ?? "Vixentio couldn’t answer right now. Try again in a moment." };
}
