// Development only: bots on this computer in the preview (`?preview=localbots`), answered in the shapes the engine's
// `botsV1` encodes (BotRuns.swift's BotListEntry, BotMessage, BotSourceState) after Rust's checks. Five bots in
// different states and a second team with its own routines and agent.
//   &open=<n>        opens the nth bot's home (1 is Morning brief); &tab=sources|chats|memory|settings picks the panel's tab
//                    (sources is the Connectors tab); &reads=none makes that bot read nothing (the tab's empty state)
//   &sheet=new       opens New bot's templates; &sheet=<template id> (brief, ci, reviews, ready, quiet, deploys,
//                    branches, blank) opens its form from that template; &sheet=new&use=<id> the form over the list;
//                    &face=open opens the picture picker under the form's picture (or, with &tab=settings, the bot's)
//   &sheet=new&measure=1   times opening the templates on <html data-paint-ms>, as for Automations
//   &localbots=old   an engine before 1.11: no botsV1, so the group shows team bots only and New bot says why
//   &team=1          opens a Northwind routine's home (the Bots page with it chosen)
//   &recent=1        starts a request from Morning brief's first suggestion, so Home lists it under Recent
//   &connectors=listed|none|missing|older   lists the agent's connectors at once (listed: Morning brief names two);
//                    unlisted (or none given) leaves the Connectors tab's Claude Code group waiting for List my connectors
//   &accounts=listed|stale|none|older|all|six   accounts connected through Vixentio, as the server lists them after a few
//                    unfinished sign-ins (stand-ins: Gmail, Google Calendar and Slack working, beside two Gmail and one
//                    Calendar leftover that need connecting again, and a Notion with only a leftover; one card per app
//                    either way). listed: Morning brief reads Gmail and Slack; stale: it also still names the Calendar
//                    leftover and an Outlook account that is gone; none: no account yet; older: an engine without
//                    connectorReadsV1; all: all 34 apps working; six: an older server, which offers the first six apps only. &apps=<words>
//                    unfolds the apps left to connect and searches them. &signedout=1 shows the window signed out;
//                    &at=accounts scrolls the Connectors tab to its connected accounts; &connect=never: a connect's
//                    sign-in never finishes (the card waits, then the window says it didn't see the account);
//                    &card=<app> (its id: gmail, github, google_analytics…) opens that app's card, and
//                    &disconnect=ask also presses its Disconnect (Settings › Connectors too)
//   &plan=full|over|paid|refused   what the plan holds, as the server says it: full: three apps and three bots of Free's
//                    three; over: more of both than Free holds; paid: no limit; refused: the list doesn't say and a Connect
//                    is refused. Without it the server says nothing (an older one). With &signedout=1, full has three bots
//   &github=empty    GitHub connected, and Morning brief (&open=1&tab=sources&card=github) found nothing with it
//   &figma=files|none   Figma connected, and Morning brief (&open=1&tab=sources&card=figma) reads two files or none yet;
//                    &sheet=design opens the Design feedback form
//   &completion=connected|expired|someone_elses_connection|plan_limit|busy|composio_refused|rate_limited|unauthorized|connectors_unavailable|port_busy
//                    previews a Notion reconnect here or in Settings › Connectors.
//   &memory=none|full|unreadable|off|older   the open bot's notes: none yet, all thirty, a file that can't be read, memory
//                    switched off with its notes kept, or an engine without botMemoryV1. Release notes (5) is a bot made
//                    before memory. &skipped=<n> leaves out n of the open bot's scheduled runs
//   &chat=digest|working|reading|waiting|answered|edited|long|kept|failed|stopped|ask|request|done|noproject|suggested|older
//                    talking with a bot: a mail bot's thread (made-up mail) with its digest; a message being worked on; two
//                    more waiting; a drafted reply; a follow-up that folds the earlier draft; a draft too long for a link;
//                    a wish kept; no answer (&problem=<word>, usageLimited otherwise); stopped. Then CI watch's thread:
//                    a request card that waits for Start, one started, one finished, one of a bot without a project, and
//                    a card from a suggestion. `older` is an engine without botChatV1. Send, a suggestion, Stop and Try
//                    again work in every one of them
//   &botagent=<kind>[,<model>]   the open bot (or the sheet's form) runs on that agent and wrote its messages with it;
//                    &agentmenu=open opens its agent list, &agentmenu=all with More agents unfolded; &botagents=older is
//                    an engine without botAgentsV1; &runproblem=<word>: why Deploy check's last run (&open=4) failed
//   &nine=1          four more bots (nine in all), so the sidebar shows four of them and Show all
//   &botsfold=1      the sidebar's Bots section starts folded (otherwise open, whatever an earlier visit left)

import { emit } from "@tauri-apps/api/event";

import { FIRST_TOOLKITS, TOOLKITS } from "../model/connectedAccounts.ts";
import { rememberBotsSection, templateOf, type TemplateID } from "../model/localBots.ts";
import { LIMITS_KEY } from "../model/planLimits.ts";
import type { Store } from "../store.ts";
import { measurePaint } from "./pages.ts";

export const SHARE_NORTH = "44444444-4444-4444-8444-444444444444";
const PROJ_NORTH = "55555555-5555-4555-8555-555555555555";
const B = (n: number) => `b0b00000-b0b0-4b0b-8b0b-00000000000${n}`;
const R = (n: number) => `c1c10000-c1c1-4c1c-8c1c-00000000000${n}`;

const search = () => new URLSearchParams(location.search);
export const localBotsOld = () => search().get("localbots") === "old";

function today(h: number, m = 0, days = 0): number {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

const web = { id: "p-web", name: "acme-web", root: "/Users/ada/code/acme-web" };
const ready = (kind: string) => ({ kind, state: "ready" });

let bots: Record<string, unknown>[] = [
  { id: B(1), name: new URLSearchParams(globalThis.location?.search ?? "").get("long") === "1" ? "Daily brief for billing, VAT and refunds" : "Morning brief", purpose: "What waits on me and what changed since yesterday", instructions: "Each weekday morning, tell me what needs me today.",
    project: web, sources: [{ kind: "git" }, { kind: "github" }, { kind: "vercel" }, { kind: "vixentio" }],
    schedule: { cadence: "weekdays", hour: 9, minute: 0 }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true,
    face: { seed: "avatar:chick" }, createdAt: today(8, 0, -6), state: "idle", lastRunAt: today(12, 30), nextRunAt: today(9, 0, 1), lastOutcome: "quiet",
    unread: 1, runsToday: 2, lastLine: "3 pull requests wait on you" },
  { id: B(2), name: "CI watch", purpose: "Failed checks on my open pull requests", instructions: "Tell me about each new failure once.",
    project: web, sources: [{ kind: "github" }], schedule: { cadence: "hourly", minute: 0 }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 6,
    enabled: true, face: { seed: "avatar:lamp-robot" }, createdAt: today(8, 0, -3), state: "running", lastRunAt: today(11, 0),
    nextRunAt: today(14, 0), lastOutcome: "message", unread: 0, runsToday: 3, lastLine: "test-e2e failed on #409" },
  // No project: GitHub reads what waits on the person across every repository.
  { id: B(3), name: "Review reminders", purpose: "Reviews waiting on me", instructions: "List the pull requests where my review is asked.",
    sources: [{ kind: "github" }], schedule: { cadence: "daily", hour: 14, minute: 0 }, quiet: { from: "22:00", to: "08:00" },
    dailyCap: 2, enabled: true, face: { seed: "avatar:fox" }, createdAt: today(8, 0, -1), state: "idle", lastRunAt: today(14, 1, -1), nextRunAt: today(14, 0),
    lastOutcome: "message", unread: 0, runsToday: 0, lastLine: "2 reviews wait on you" },
  { id: B(4), name: "Deploy check", purpose: "Production deployments", instructions: "Tell me when a production deployment fails.",
    project: web, sources: [{ kind: "vercel" }], schedule: { cadence: "hourly", minute: 30 }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 4,
    enabled: true, face: { seed: B(4), palette: "clay" }, createdAt: today(8, 0, -2), state: "idle", lastRunAt: today(10, 30),
    nextRunAt: today(13, 30), lastOutcome: "failed", unread: 0, runsToday: 2, lastLine: "Production deploy failed at the build step" },
  { id: B(5), name: "Release notes", purpose: "A draft of what changed this week", instructions: "Summarise merged pull requests.",
    sources: [{ kind: "git" }], schedule: { cadence: "manual" }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: false,
    face: { seed: B(5), shape: "round" }, createdAt: today(8, 0, -9), state: "idle", unread: 0, runsToday: 0 },
];

// &nine=1: nine bots, as a person who has made a few has; one of the four more wrote to them.
if (search().get("nine") === "1") bots.push(
  { id: B(6), name: "Dependency updates", purpose: "New versions of what the project uses", instructions: "List updates worth taking.",
    project: web, sources: [{ kind: "git" }], schedule: { cadence: "daily", hour: 8, minute: 0 }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2,
    enabled: true, face: { seed: "avatar:owl" }, createdAt: today(8, 0, -8), state: "idle", lastRunAt: today(8, 0, -1), nextRunAt: today(8, 0, 1),
    lastOutcome: "quiet", unread: 0, runsToday: 0 },
  { id: B(7), name: "Stale branches", purpose: "Branches nobody has touched for a month", instructions: "List branches with no commits for 30 days.",
    project: web, sources: [{ kind: "git" }, { kind: "github" }], schedule: { cadence: "weekdays", hour: 17, minute: 0 }, quiet: { from: "22:00", to: "08:00" },
    dailyCap: 2, enabled: true, face: { seed: "avatar:raccoon" }, createdAt: today(8, 0, -7), state: "idle", lastRunAt: today(17, 0, -2),
    nextRunAt: today(17, 0), lastOutcome: "message", unread: 0, runsToday: 0, lastLine: "4 branches have had no commits for a month" },
  { id: B(8), name: "Docs drift", purpose: "Docs that no longer match the code", instructions: "Compare the README with the code.",
    project: web, sources: [{ kind: "git" }], schedule: { cadence: "manual" }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true,
    face: { seed: "avatar:turtle" }, createdAt: today(8, 0, -3), state: "idle", unread: 0, runsToday: 0 },
  { id: B(9), name: "Flaky tests", purpose: "Tests that fail and pass again", instructions: "Name tests that failed twice this week.",
    project: web, sources: [{ kind: "github" }], schedule: { cadence: "hourly", minute: 15 }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 6,
    enabled: true, face: { seed: "avatar:ladybug" }, createdAt: today(8, 0, -4), state: "idle", lastRunAt: today(9, 15), nextRunAt: today(10, 15),
    lastOutcome: "message", unread: 2, runsToday: 1, lastLine: "2 tests failed twice this week" },
);
// &chat: a mail bot whose thread shows a conversation, and CI watch idle for the request cards.
const chat = () => search().get("chat");
const MAIL = "b0b00000-b0b0-4b0b-8b0b-0000000000a0";
const CODE_CHATS = ["ask", "request", "done", "noproject", "suggested"];
const chatBot = () => (CODE_CHATS.includes(chat() ?? "") ? B(2) : MAIL);
if (chat()) {
  bots = bots.map((b) => (b.id !== B(2) ? b : { ...b, state: "idle", ...(chat() === "noproject" && { project: undefined }) }));
  bots.push({ id: MAIL, name: "Mail that needs a reply", purpose: "Mail waiting for an answer from me", instructions: "Tell me which mail needs an answer.",
    sources: [{ kind: "account", toolkit: "gmail", account: "ca_gmail_work" }], schedule: { cadence: "weekdays", hour: 9, minute: 0 }, quiet: { from: "22:00", to: "08:00" },
    dailyCap: 2, enabled: true, face: { seed: "avatar:owl" }, createdAt: today(8, 0, -4), state: "idle", lastRunAt: today(9, 0), nextRunAt: today(9, 0, 1),
    lastOutcome: "message", unread: 0, runsToday: 1, lastLine: "2 mails wait for an answer" });
}
// The bots made since bots had a memory have both switches on; the last of the five is older (neither is in its record).
bots = bots.map((b) => (b.id === B(5) ? b : { ...b, memory: true, skipUnchanged: true }));
const memoryMode = () => search().get("memory");
{
  const open = B(Number(search().get("open") ?? 0));
  const skipped = Number(search().get("skipped") ?? 0);
  if (skipped > 0) bots = bots.map((b) => (b.id === open ? { ...b, state: "idle", lastOutcome: "message", lastRunAt: today(9), skippedRuns: skipped, unchangedSince: today(9) } : b));
  if (memoryMode() === "off") bots = bots.map((b) => (b.id === open ? { ...b, memory: false } : b));
}
const line = (n: number, text: string, at: number, from: "bot" | "person" = "bot") =>
  ({ id: `e0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, text, at, from, ...(from === "bot" && { run: "f0000000-0000-4000-8000-000000000001" }) });
const NOTES = [
  line(1, "Mira reviews payments pull requests; Bob reviews the API.", today(9, 1, -4)),
  line(2, "I’m away on Fridays. Leave anything that can wait for Monday.", today(16, 20, -3), "person"),
  line(3, "test-e2e on acme-web has timed out three times this week, each time in checkout.spec.ts.", today(9, 2, -1)),
  line(4, "#398 waits on the design decision about refund wording, not on a review.", today(9, 1)),
];
const notes: Record<string, ReturnType<typeof line>[]> = { [B(1)]: NOTES, [B(2)]: [NOTES[2]!] };
if (memoryMode() === "none") notes[B(1)] = [];
if (memoryMode() === "full") notes[B(1)] = Array.from({ length: 30 }, (_, i) => line(i + 1, NOTES[i % 4]!.text, today(9, 0, -30 + i), NOTES[i % 4]!.from));
let unreadableNotes = memoryMode() === "unreadable";
const agentOf = () => {
  const [agent, model] = (search().get("botagent") ?? "").split(",");
  return agent ? { agent, ...(model && { model }) } : null;
};
if (agentOf()) bots = bots.map((b) => (b.id === B(Number(search().get("open") ?? 0)) || b.id === (chat() ? chatBot() : "") ? { ...b, ...agentOf() } : b));
if (search().get("runproblem")) bots = bots.map((b) => (b.id === B(4) ? { ...b, problem: search().get("runproblem") } : b));
/** Who wrote the made-up messages: the bot's chosen agent, else Claude Code as it is now. */
const wrote = (message: Record<string, unknown>) => (message.from === "bot" ? { ...(agentOf() ?? { agent: "claudeCode", model: "claude-opus-5-6" }), ...message } : message);
// The sidebar's Bots section opens as the address says, whatever an earlier visit to the preview folded.
rememberBotsSection(globalThis.localStorage, search().get("botsfold") !== "1");

const BRIEF_TEXT = [
  "**3 pull requests wait on you**",
  "",
  "- #412 Partial refunds for EU orders: Mira asked for your review two days ago.",
  "- #409 Retry webhooks with backoff: two new comments since your last change.",
  "- #405 Bump the payments SDK: checks passed.",
  "",
  "**1 check failed** on #409: `test-e2e` timed out in `checkout.spec.ts`.",
  "",
  "Your agents here finished *Filter tests for the reports page*. It waits for your review.",
].join("\n");

const connectorsMode = () => search().get("connectors");
/** The engine's sentence for a named connector (BotConnectors.notConnectedDetail). */
const NOT_CONNECTED = "Listed from Claude Code. Bots can't read through a connector yet: it needs its tools marked as read-only, so a bot can never post, send or change anything through it.";
const notConnected = (name: string) => ({ kind: "connector", name, state: "notConnected", detail: NOT_CONNECTED });
const NAMED = ["Slack", "Google Calendar"];
if (connectorsMode() === "listed") {
  bots = bots.map((b) => (b.id === B(1) ? { ...b, sources: [...(b.sources as unknown[]), ...NAMED.map((name) => ({ kind: "connector", name }))] } : b));
}
if (search().get("reads") === "none") {
  const open = B(Number(search().get("open") ?? 0));
  bots = bots.map((b) => (b.id === open ? { ...b, sources: [] } : b));
}
const CONNECTORS = [
  { name: "claude.ai Gmail", agent: "claudeCode", kind: "mail" },
  { name: "Google Calendar", agent: "claudeCode", kind: "calendar" },
  { name: "internal-docs", agent: "claudeCode", kind: "other" },
  { name: "Linear", agent: "claudeCode", kind: "linear" },
  { name: "Notion", agent: "claudeCode", kind: "notion" },
  { name: "Slack", agent: "claudeCode", kind: "slack" },
];

const accountsMode = () => search().get("accounts");
const briefAccounts = accountsMode() === "listed" || accountsMode() === "stale" ? [
  { kind: "account", toolkit: "gmail", account: "ca_gmail_work" },
  { kind: "account", toolkit: "slack", account: "ca_slack_acme" },
  ...(accountsMode() === "stale" ? [
    { kind: "account", toolkit: "googlecalendar", account: "ca_calendar_retry" },
    { kind: "account", toolkit: "outlook", account: "ca_outlook_gone" },
  ] : []),
] : [];

const messages: Record<string, Record<string, unknown>[]> = {
  [B(1)]: [
    { id: "d0000000-0000-4000-8000-000000000001", at: today(9, 2, -1), from: "bot", kind: "digest", run: "r1",
      text: "**Nothing failed overnight.**\n\nTwo pull requests wait on your review: #412 and #398.", read: [ready("git"), ready("github"), ready("vixentio")], useful: true },
    { id: "d0000000-0000-4000-8000-000000000002", at: today(10, 15, -1), from: "person", kind: "note", text: "Less about dependency updates, please.", read: [] },
    { id: "d0000000-0000-4000-8000-000000000003", at: today(9, 1), from: "bot", kind: "digest", run: "r2", text: BRIEF_TEXT,
      read: [ready("git"), ready("github"), ready("vixentio"), { kind: "vercel", state: "notSignedIn" },
        ...briefAccounts.map((source) => ({ ...source, state: "ready" })),
        ...(connectorsMode() === "listed" ? NAMED.map(notConnected) : [])],
      suggestions: [
        { title: "Fix the test-e2e timeout in checkout.spec.ts", text: "The test-e2e check on pull request #409 timed out in checkout.spec.ts. Find why the checkout flow test waits so long and make it reliable without raising the timeout." },
        { title: "Answer the two comments on #409", text: "Read the two new review comments on pull request #409 (Retry webhooks with backoff) and make the changes they ask for." },
      ] },
  ],
  [B(2)]: [
    { id: "d0000000-0000-4000-8000-000000000011", at: today(11, 1), from: "bot", kind: "digest", run: "r3",
      text: "`test-e2e` failed on **#409 Retry webhooks with backoff**: `checkout.spec.ts` timed out after 30 s.", read: [ready("github")] },
  ],
  [B(3)]: [
    { id: "d0000000-0000-4000-8000-000000000021", at: today(14, 1, -1), from: "bot", kind: "digest", run: "r4",
      text: "**2 reviews wait on you**\n\n- acme/api #41 Add rate limits: Bob asked yesterday.\n- acme/web #412 Partial refunds for EU orders: asked two days ago.",
      read: [{ kind: "github", state: "ready", scope: "you" }] },
  ],
  [B(4)]: [],
};

const sources: Record<string, unknown>[] = [
  ready("git"), ready("github"),
  { kind: "vercel", state: "notSignedIn", detail: "Vercel’s CLI is installed. Vix Code can’t check its sign-in without asking you, so a run tries it and says if it couldn’t." },
  ready("vixentio"),
];

/**
 * Stand-ins for the accounts connected through Vixentio, as Rust narrows the server's answer: newest first, with the
 * leftovers of sign-ins that never finished (Composio keeps them as failed or expired; the server lists them as
 * needsAttention). Each label is what the server sends today: Composio's `word_id` (Vixentio sets no alias), an internal
 * name the window never shows.
 */
let accounts: Record<string, unknown>[] = [
  { id: "ca_calendar_retry", toolkit: "googlecalendar", label: "googlecalendar_still-dawn", state: "needsAttention" },
  { id: "ca_calendar", toolkit: "googlecalendar", label: "googlecalendar_amber-field", state: "active" },
  { id: "ca_gmail_retry2", toolkit: "gmail", label: "gmail_late-ember", state: "needsAttention" },
  { id: "ca_gmail_retry1", toolkit: "gmail", label: "gmail_pale-shore", state: "needsAttention" },
  { id: "ca_gmail_work", toolkit: "gmail", label: "gmail_quiet-harbor", state: "active" },
  { id: "ca_slack_acme", toolkit: "slack", label: "slack_red-castle", state: "active" },
  { id: "ca_notion", toolkit: "notion", label: "notion_silver-brook", state: "needsAttention" },
];
let sessionEnded = false;
const connectorSettings = search().get("preview") === "settings" && search().get("section") === "connectors";
if (connectorSettings || accountsMode() === "all") {
  accounts.push({ id: "ca_github", toolkit: "github", label: null, state: "active" },
    { id: "ca_linear", toolkit: "linear", label: "linear_bright-lake", state: "active" },
    { id: "ca_stripe", toolkit: "stripe", label: null, state: "active" });
  if (accountsMode() === "all") {
    accounts = accounts.map((account) => ({ ...account, state: "active" }));
    for (const { id } of TOOLKITS) if (!accounts.some((a) => a.toolkit === id)) accounts.push({ id: `ca_${id}`, toolkit: id, label: null, state: "active" });
  }
}
if (accountsMode() === "none") accounts = [];
const plan = () => search().get("plan");
// What an earlier look at `&plan=` was told isn't this one's last answer.
globalThis.localStorage?.removeItem(LIMITS_KEY);
if (plan() === "full") {
  accounts = accounts.filter((a) => ["gmail", "googlecalendar", "slack"].includes(String(a.toolkit)));
  bots = bots.slice(0, 3);
}
if (search().get("github") === "empty") {
  accounts = [{ id: "ca_github", toolkit: "github", label: null, state: "active" }, ...accounts.filter((a) => a.toolkit !== "github")];
  const source = { kind: "account", toolkit: "github", account: "ca_github" };
  bots = bots.map((b) => (b.id === B(1) ? { ...b, sources: [...(b.sources as unknown[]), source] } : b));
  (messages[B(1)]![2]!.read as unknown[]).push({ ...source, name: "GitHub", state: "ready", detail: "Nothing new" });
}
const figmaMode = () => search().get("figma");
if (figmaMode() || search().get("sheet") === "design") {
  accounts = [{ id: "ca_figma", toolkit: "figma", label: null, state: "active" }, ...accounts];
  const files = figmaMode() === "files" ? [{ key: "AbCdEf0123456789XyZw", name: "Checkout v3" }, { key: "ZyXwVu9876543210AbCd", name: "Design system, icons and empty states" }] : undefined;
  if (figmaMode()) bots = bots.map((b) => (b.id === B(1) ? { ...b, sources: [...(b.sources as unknown[]), { kind: "account", toolkit: "figma", account: "ca_figma", ...(files && { files }) }] } : b));
}
if (connectorSettings && accounts.length) {
  bots = bots.map((bot) => {
    const sources = [...(bot.sources as unknown[])];
    if (bot.id === B(1)) sources.push({ kind: "account", toolkit: "gmail", account: "ca_gmail_work" });
    // Review reminders still names an earlier Gmail sign-in: it is counted on Gmail's card all the same.
    if (bot.id === B(3)) sources.push({ kind: "account", toolkit: "gmail", account: "ca_gmail_retry1" });
    if (bot.id === B(1)) sources.push({ kind: "account", toolkit: "googlecalendar", account: "ca_calendar" });
    if (bot.id === B(2)) sources.push({ kind: "account", toolkit: "slack", account: "ca_slack_acme" });
    return { ...bot, sources };
  });
}

// ---- Talking with a bot (`&chat=`): invented mail, and answers a moment after they're asked for ------------------------

const M = (n: number) => `d1000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const gmail = { kind: "account", name: "Gmail", toolkit: "gmail", account: "ca_gmail_work", state: "ready", detail: "14 mails" };
const DRAFT = { to: "ada@example.test", subject: "Re: The registration form",
  body: "Hi Ada,\n\nThanks for the reminder. I finished the registration form on [date], and you should have the confirmation by now.\n\nIf anything is missing on your side, tell me and I’ll send it again.\n\nBest,\n[your name]" };
const mine = (n: number, text: string, state: string, more: Record<string, unknown> = {}) =>
  ({ id: M(n), at: today(9, 20 + n), from: "person", kind: "say", text, read: [], state, ...more });
const answer = (n: number, reply: number, text: string, more: Record<string, unknown> = {}) =>
  ({ id: M(n), at: today(9, 20 + n), from: "bot", kind: "answer", text, read: [gmail], reply: M(reply), ...more });
const DRAFTED = answer(3, 2, "Here’s a reply to Ada. She asked twice, so it answers her directly.\n\nOn which day did you finish the form?", { draft: DRAFT });
const PRESSED = mine(2, "Reply to Ada about the registration form", "answered", { kind: "do", about: { message: M(1), suggestion: 0, kind: "reply" } });
const FOUND = "test-e2e fails in checkout.spec.ts: it waits 30 s for a button named “Pay now”, which #409 renamed to “Pay”.";
const failing = { id: M(1), at: today(9, 1), from: "bot", kind: "digest", run: "r7", text: "**1 check failed** on #409: `test-e2e` timed out in `checkout.spec.ts`.", read: [ready("github")],
  suggestions: [{ title: "Fix the test-e2e timeout", text: "checkout.spec.ts waits for a button that #409 renamed.", kind: "code" }] };
const asksFix = (state = "answered") => mine(2, "Fix the failing check", state);
const foundIt = answer(3, 2, "It’s the test, not the code: `checkout.spec.ts` still looks for the button’s old name.", { read: [ready("github")], request: { text: FOUND, asked: true } });

function chatMessages(): Record<string, unknown>[] {
  const digest = { id: M(1), at: today(9, 1), from: "bot", kind: "digest", run: "r6", read: [gmail],
    text: "**2 mails wait for an answer**\n\n- Ada Example asks whether the registration form is finished. She wrote on Monday and again today.\n- Jun Ortiz proposes Thursday at 15:00 for the review.",
    suggestions: [
      { title: "Reply to Ada about the registration form", text: "Say whether the form is finished.", kind: "reply", to: "ada@example.test" },
      { title: "Prepare notes for Thursday’s review", text: "What changed since the last one.", kind: "prepare" },
    ] };
  switch (chat()) {
    case "reading": case "working": return [digest, { ...PRESSED, state: chat() }];
    case "waiting": return [digest, { ...PRESSED, state: "working" }, mine(3, "Then tell Jun that Thursday works", "waiting"), mine(4, "Is there anything from the bank?", "waiting")];
    case "answered": return [digest, PRESSED, DRAFTED];
    case "edited": return [digest, PRESSED, DRAFTED, mine(4, "Make it shorter, and send it", "answered"),
      answer(5, 4, "Shorter now. I can’t send mail: open it in your mail and press Send there.", { draft: { ...DRAFT, body: "Hi Ada,\n\nIt’s done since Friday. You should have the confirmation.\n\nBest,\nSam" } })];
    case "long": return [digest, PRESSED, { ...DRAFTED, draft: { ...DRAFT, to: "", body: Array.from({ length: 40 }, () => DRAFT.body).join("\n\n").slice(0, 9_800) } }];
    case "kept": return [digest, mine(2, "From now on ignore receipts and newsletters", "answered", { kept: "memory" }), answer(3, 2, "I’ll leave receipts and newsletters out from now on.")];
    case "failed": return [digest, { ...PRESSED, state: "failed", problem: search().get("problem") ?? "usageLimited" }];
    case "stopped": return [digest, { ...PRESSED, state: "stopped" }];
    case "ask": case "request": case "done": case "noproject": return [failing, asksFix(), foundIt];
    case "suggested": return [failing, mine(2, "Fix the test-e2e timeout", "answered", { kind: "do", about: { message: M(1), suggestion: 0, kind: "code" } }),
      answer(3, 2, "This is a change to the project’s code, so a coding agent does it, in a request of its own. Here is what I would give it.",
        { read: [], request: { text: "Fix the test-e2e timeout\n\ncheckout.spec.ts waits for a button that #409 renamed.", asked: false } })];
    default: return [digest];
  }
}
if (chat()) {
  messages[chatBot()] = chatMessages();
  // A card's request is remembered by id; the one of an earlier look at these states is gone.
  localStorage.removeItem("botSuggestionsStarted");
}

const say = (bot: string, message: Record<string, unknown>, last = false) => {
  const rest = (messages[bot] ?? []).filter((m) => m.id !== message.id);
  messages[bot] = last || rest.length === (messages[bot] ?? []).length ? [...rest, message] : (messages[bot] ?? []).map((m) => (m.id === message.id ? message : m));
  void emit("engine://notification", { method: "bots.message", params: { bot, message } });
};
const busy = (bot: string) => (messages[bot] ?? []).some((m) => m.state === "reading" || m.state === "working");
function talk(bot: string) {
  const next = busy(bot) ? undefined : (messages[bot] ?? []).find((m) => m.state === "waiting");
  if (!next) return;
  const still = () => (messages[bot] ?? []).find((m) => m.id === next.id)?.state !== "stopped";
  say(bot, { ...next, state: "reading" }, true);
  setTimeout(() => still() && say(bot, { ...next, state: "working" }), 700);
  setTimeout(() => {
    if (!still()) return;
    const code = /fix|change|update/i.test(String(next.text));
    const draft = /draft|reply|shorter/i.test(String(next.text));
    say(bot, { ...next, state: "answered" });
    say(bot, { id: crypto.randomUUID(), at: Date.now(), from: "bot", kind: "answer", reply: next.id, read: [bot === MAIL ? gmail : ready("github")],
      text: code ? "It’s the test, not the code." : draft ? "Here’s a reply. On which day did you finish the form?" : "Nothing else waits for you.",
      ...(draft && { draft: DRAFT }), ...(code && { request: { text: FOUND, asked: next.kind === "say" } }) });
    talk(bot);
  }, 2200);
}
function askNow(bot: string, message: Record<string, unknown>) {
  messages[bot] = [...(messages[bot] ?? []).filter((m) => m.id !== message.id), message];
  setTimeout(() => talk(bot), 0);
  return { message };
}

/** Answers a `bots_*` or `connectors_*` command, or undefined for any other. */
export function previewLocalBots(command: string, args: Record<string, unknown>): unknown {
  if (command.startsWith("connectors_")) {
    if (command === "connectors_list") {
      if (sessionEnded) throw { reason: "notSignedIn", message: "Sign in to Vixentio to connect your accounts." };
      if (accountsMode() === "unavailable") throw { reason: "connectorsUnavailable", message: "Connected accounts aren't available right now." };
      if (accountsMode() === "loading") return new Promise(() => {});
      // `six`: a server from before it could say what it offers.
      return accountsMode() === "six" ? { accounts: accounts.filter((a) => FIRST_TOOLKITS.some((id) => id === a.toolkit)) } : { accounts, toolkits: TOOLKITS.map((t) => t.id), ...((plan() === "full" || plan() === "over") && { limits: { apps: 3, bots: 3 } }), ...(plan() === "paid" && { limits: { apps: null, bots: null } }) };
    }
    if (command === "connectors_connect") {
      if (plan() === "refused") throw { reason: "planLimit", message: "Your plan connects up to 3 apps." };
      const state = search().get("completion");
      if (state === "port_busy") return "port_busy";
      if (state) {
        const toolkit = args.toolkit;
        setTimeout(() => {
          sessionEnded = state === "unauthorized";
          if (state === "connected") accounts = [...accounts, { id: "ca_complete", toolkit, label: null, state: "active" }];
          void emit("connectors://complete", state === "connected" ? { state, toolkit } : { state });
        }, 150);
        return null;
      }
      // &connect=never: the sign-in is never finished, so the window keeps waiting, then says it didn't see it.
      if (search().get("connect") === "never") return { ok: true };
      // The next check finds the account without opening a browser or signing in.
      accounts = [...accounts, { id: `ca_${crypto.randomUUID().slice(0, 8)}`, toolkit: args.toolkit, label: `${String(args.toolkit)}_new-river`, state: "active" }];
      return { ok: true };
    }
    if (command === "connectors_disconnect") {
      accounts = accounts.filter((a) => a.id !== args.account);
      return { ok: true };
    }
    return undefined;
  }
  if (!command.startsWith("bots_")) return undefined;
  if (localBotsOld()) throw { reason: "protocolMismatch", message: "Update the engine to use bots on this computer." };
  const id = String(args.bot ?? "");
  const scenario = search().get("preview");
  switch (command) {
    case "bots_list":
      return { bots: connectorSettings || scenario === "localbots" || scenario === "demo" || search().get("bots") === "unread" || (scenario === "automations" && search().get("empty") !== "1") ? bots : [] };
    case "bots_save": {
      const bot = args.bot as Record<string, unknown>;
      const project = bot.project === web.id ? web : undefined;
      const existing = bots.find((b) => b.id === bot.id);
      const row = { ...(existing ?? { state: "idle", unread: 0, runsToday: 0, createdAt: Date.now() }), ...bot, project };
      bots = existing ? bots.map((b) => (b.id === bot.id ? row : b)) : [...bots, row];
      return { bot: row };
    }
    case "bots_remove":
      bots = bots.filter((b) => b.id !== id);
      return { ok: true };
    case "bots_run": {
      // `&refused=dailyCap|computerCap|projectChanged|engineUnavailable`: the engine's refusal, said under the header.
      const refused = search().get("refused");
      if (refused) throw { reason: refused, message: "Refused." };
      if (bots.find((b) => b.id === id)?.state === "running") throw { reason: "botBusy", message: "This bot is already running." };
      bots = bots.map((b) => (b.id === id ? { ...b, state: "running" } : b));
      return { run: "preview-run" };
    }
    case "bots_stop":
      bots = bots.map((b) => (b.id === id ? { ...b, state: "idle", lastOutcome: "stopped", lastRunAt: Date.now() } : b));
      return { ok: true };
    case "bots_messages":
      return { messages: (messages[id] ?? []).map(wrote), more: id === B(1) };
    case "bots_note": {
      const message = { id: crypto.randomUUID(), at: Date.now(), from: "person", kind: "note", text: String(args.text).trim(), read: [] };
      messages[id] = [...(messages[id] ?? []), message];
      return { message };
    }
    case "bots_rate":
      messages[id] = (messages[id] ?? []).map((m) => (m.id === args.message ? { ...m, useful: args.useful } : m));
      return { message: (messages[id] ?? []).find((m) => m.id === args.message) };
    case "bots_read":
      bots = bots.map((b) => (b.id === id ? { ...b, unread: 0 } : b));
      return { ok: true };
    case "bots_memory":
    case "bots_memory_add":
    case "bots_memory_remove":
    case "bots_memory_clear": {
      if (memoryMode() === "older") throw { reason: "protocolMismatch", message: "Update the engine to give a bot a memory." };
      if (command === "bots_memory_clear") {
        unreadableNotes = false;
        notes[id] = [];
      }
      if (unreadableNotes) throw { reason: "memoryUnreadable", message: "This bot's memory couldn't be read." };
      if (command === "bots_memory_add") notes[id] = [...(notes[id] ?? []), { id: crypto.randomUUID(), text: String(args.text).trim(), at: Date.now(), from: "person" }];
      if (command === "bots_memory_remove") notes[id] = (notes[id] ?? []).filter((l) => l.id !== args.line);
      return { lines: notes[id] ?? [] };
    }
    case "bots_say":
      return askNow(id, { id: crypto.randomUUID(), at: Date.now(), from: "person", kind: "say", text: String(args.text), read: [], state: "waiting",
        ...(/from now on|always|never/i.test(String(args.text)) && { kept: "memory" }) });
    case "bots_do": {
      const suggestion = ((messages[id] ?? []).find((m) => m.id === args.message)?.suggestions as { title: string; text: string; kind?: string }[])[Number(args.suggestion)]!;
      const done = { id: crypto.randomUUID(), at: Date.now(), from: "person", kind: "do", text: suggestion.title, read: [], state: "waiting",
        about: { message: args.message, suggestion: args.suggestion, ...(suggestion.kind && { kind: suggestion.kind }) } };
      return askNow(id, done);
    }
    case "bots_again": return askNow(id, { ...(messages[id] ?? []).find((m) => m.id === args.message)!, state: "waiting", at: Date.now() });
    case "bots_say_stop":
      say(id, { ...(messages[id] ?? []).find((m) => m.id === args.message)!, state: "stopped" });
      setTimeout(() => talk(id), 0);
      return {};
    case "bots_draft": return { message: { ...(messages[id] ?? []).find((m) => m.id === args.message)!, draft: args.draft } };
    case "bots_open_draft": return null;
    case "bots_connectors": {
      const mode = connectorsMode();
      if (mode === "older") throw { reason: "protocolMismatch", message: "Update the engine to list your connectors." };
      if (mode === "missing") {
        return { connectors: [], state: "agentNotInstalled", detail: "Claude Code isn't installed on this computer, so there are no connectors to list.", listedAt: Date.now() };
      }
      return { connectors: mode === "none" ? [] : CONNECTORS, state: "listed", listedAt: Date.now() };
    }
    case "bots_sources": {
      const bot = bots.find((b) => b.id === id);
      const noProject = bot && !bot.project;
      const own = (bot?.sources ?? []) as { kind: string; name?: string; toolkit?: string; account?: string }[];
      // Connected accounts read as ready (the engine can't see the list; the window does), named by their app.
      const names: Record<string, string> = { gmail: "Gmail", googlecalendar: "Google Calendar", outlook: "Outlook", slack: "Slack", notion: "Notion", linear: "Linear", sentry: "Sentry" };
      const named = [
        ...own.filter((s) => s.kind === "connector").map((s) => notConnected(String(s.name))),
        ...own.filter((s) => s.kind === "account").map((s) => ({ kind: "account", name: names[s.toolkit ?? ""], toolkit: s.toolkit, account: s.account, state: "ready" })),
      ];
      // Every tool's state, read or not, as the engine answers (`kinds: nil`). Without a project git can't be read;
      // GitHub still reads what waits on you.
      // `&git=program|submodules`: the engine's sentence for a project whose git it won't read.
      const gitWhy = { program: "This project's git settings run a program or point somewhere else when git reads files, so a bot doesn't read git here.",
        submodules: "This project has submodules, so a bot doesn't read git here." }[search().get("git") ?? ""];
      if (gitWhy) return { sources: [{ kind: "git", state: "unavailable", detail: gitWhy }, ...sources.slice(1), ...named] };
      return { sources: [...sources.map((s) => noProject && s.kind === "git"
        ? { kind: s.kind, state: "noProject", detail: "Choose a project to read its history." } : s), ...named] };
    }
    default:
      return undefined;
  }
}

/** The second team's routines and agent, for `?preview=localbots` and the demo; undefined for anything else. */
export function localBotsSharing(body: Record<string, unknown>): unknown {
  if (search().get("preview") !== "localbots" && search().get("preview") !== "demo") return undefined;
  const share = body.share;
  if (body.action === "triggerList" && body.project === PROJ_NORTH) {
    return { canEdit: true, canAutoStart: false, protocol: 1, events: [], triggers: [
      { id: R(1), kind: "schedule", enabled: true, owner: null, ownerName: "Jun Ortiz", autoStart: null, today: { made: 0, skipped: 0 },
        config: { cadence: "daily", hour: 7, title: "Nightly flaky test sweep" }, nextRunAt: null },
      { id: R(2), kind: "webhook", enabled: true, owner: null, ownerName: "Jun Ortiz", autoStart: null, today: { made: 0, skipped: 0 },
        config: { title: "Triage new issues" }, nextRunAt: null },
    ] };
  }
  if (body.action === "teamAgents" && share === SHARE_NORTH) {
    return { agents: [{ id: R(3), share: SHARE_NORTH, name: "Release captain", role: "Prepares release notes and the changelog.", ownerName: "Jun Ortiz",
      active: true, hasKey: true, grants: [{ kind: "project", access: "read" }] }] };
  }
  if (body.action === "budgetsRead" && share === SHARE_NORTH) return { budgets: { canPause: false, canResume: false, paused: null } };
  return undefined;
}

export const NORTH_PROJECT = { share: SHARE_NORTH, project: PROJ_NORTH, name: "northwind-app", teamTitle: "Northwind", role: "editor", owner: "u9", ownerName: "Jun Ortiz" };

/**
 * `&card=<app>`: opens that app's card once it has drawn, and with `&disconnect=ask` presses its Disconnect too, as a
 * person would (a click on the card, then on the button).
 */
export function openPreviewCard() {
  const params = search();
  if (params.has("completion")) {
    setTimeout(() => document.querySelector<HTMLButtonElement>("button[aria-label='Reconnect Notion']")?.click(), 500);
    return;
  }
  const find = params.get("apps");
  const app = TOOLKITS.find((t) => t.id === params.get("card"));
  const cardOf = () => document.querySelector<HTMLButtonElement>(`[data-app="${app?.id}"] button`);
  if (app || find) {
    // In a bot's tab the apps left to connect are folded.
    setTimeout(() => { if (find || !cardOf()) document.querySelector<HTMLButtonElement>("[data-add][aria-expanded=false]")?.click(); }, 400);
  }
  if (find) setTimeout(() => {
    const field = document.querySelector<HTMLInputElement>("input[aria-label='Search apps']");
    if (!field) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, find);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }, 500);
  if (!app) return;
  setTimeout(() => {
    const card = cardOf();
    if (!card) return;
    card.scrollIntoView({ block: "center" });
    card.click();
    if (params.get("disconnect") === "ask") {
      setTimeout(() => document.querySelector<HTMLButtonElement>(`button[aria-label^='Disconnect ${app.name}']`)?.click(), 250);
    }
  }, 500);
}

export async function seedLocalBots(store: Store) {
  const params = search();
  if (briefAccounts.length) {
    bots = bots.map((b) => (b.id === B(1) ? { ...b, sources: [...(b.sources as unknown[]), ...briefAccounts] } : b));
  }
  await store.loadTeams();
  await store.localBots.load();
  const open = Number(params.get("open") ?? 0);
  const tab = params.get("tab");
  if (open >= 1 && open <= bots.length) {
    store.show({ kind: "bot", id: B(open), tab: tab === "sources" || tab === "chats" || tab === "memory" || tab === "settings" ? tab : "home" });
    await store.localBots.open(B(open));
  }
  if (chat() && !open) {
    store.show({ kind: "bot", id: chatBot(), tab: "home" });
    await store.localBots.open(chatBot());
    if (chat() === "request" || chat() === "done") await store.startBotWork(chatBot(), M(3));
    const lane = Object.values(store.get().requests).find((r) => r.id === store.get().localBots.started[chatBot()]?.[0]?.request)?.lanes[0];
    if (chat() === "done" && lane) {
      setTimeout(() => store.notification("thread.task", { thread: lane.threadId, at: Date.now() + 5_000, task: "k-bot", title: "Fix the failing check", state: "readyForReview",
        status: "needsReview", attention: null, isDraft: false, files: 1, added: 2, removed: 2, agent: "claudeCode" }), 900);
    }
  }
  if (open >= 1 && open <= bots.length && params.get("refused")) await store.localBots.run(B(open));
  if (accountsMode()) await store.localBots.accounts();
  // &at=accounts: the Connectors tab scrolled to its connected accounts (after the panel has drawn).
  if (params.get("at") === "accounts") {
    setTimeout(() => {
      // Only the panel's own scroller moves, never the window.
      const section = document.querySelector<HTMLElement>("section[aria-label='Connected accounts']");
      let scroller = section?.parentElement ?? null;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /(auto|scroll)/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      if (section && scroller) scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
    }, 400);
  }
  openPreviewCard();
  const listing = connectorsMode();
  if (listing === "listed" || listing === "none" || listing === "missing" || listing === "older") await store.localBots.connectors(false);
  if (params.get("recent") === "1") {
    const message = messages[B(1)]![2]!;
    const suggestion = (message.suggestions as { title: string; text: string }[])[0]!;
    store.startFromSuggestion(B(1), String(message.id), 0, suggestion);
    const project = store.get().projects.find((p) => p.id === store.get().requestPrefill?.project) ?? store.get().projects[0]!;
    await store.startRequest(project, suggestion.text, "auto");
    store.show({ kind: "bot", id: B(1), tab: "home" });
  }
  if (params.get("team") === "1") store.show({ kind: "bots", select: `routine:${R(1)}` });
  const sheet = params.get("sheet");
  if (sheet === "new" && params.get("measure") === "1" && !params.has("use")) {
    measurePaint(() => store.localBots.openSheet());
    return;
  }
  if (sheet) {
    store.localBots.openSheet();
    const template = templateOf((sheet === "new" ? params.get("use") : sheet) as TemplateID);
    // &sheet=new&use=<id>: the form over the templates, as Use template leaves it (after the list has drawn).
    const choose = () => template && store.localBots.chooseTemplate(template.id, store.get().projects[0]?.id ?? null);
    if (sheet === "new") setTimeout(choose, 200);
    else choose();
  }
  const chosen = agentOf();
  if (sheet && chosen) setTimeout(() => store.localBots.editSheet({ agent: chosen.agent, model: chosen.model ?? "" }), 500);
  const menu = params.get("agentmenu");
  if (menu) setTimeout(() => {
    const list = [...document.querySelectorAll<HTMLDetailsElement>("[role=dialog] details, form[aria-label='Bot'] details")].find((d) => d.querySelector("summary")?.getAttribute("aria-label")?.startsWith("Agent:"));
    list?.scrollIntoView({ block: "center" });
    list?.querySelector("summary")?.click();
    if (menu === "all") setTimeout(() => [...(list?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.startsWith("More agents"))?.click(), 200);
  }, 1200);
  // &face=open: the picture picker open under the form's picture (New bot's, or with &tab=settings the bot's own).
  if (params.get("face") === "open") setTimeout(() => {
    const trigger = document.querySelector<HTMLElement>("[aria-label='Change its picture']");
    if (trigger?.tagName === "SUMMARY") trigger.parentElement?.setAttribute("open", "");
    else trigger?.click();
  }, 400);
}
