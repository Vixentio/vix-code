import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { brandNamed } from "../../packages/ui/src/brands/brandFor.ts";
import { createLocalBots, emptyLocalBots, type BotsPort, type ConnectedAccountsPort, type LocalBots } from "../src/localBotStore.ts";
import {
  accountControlWords, accountFits, accountLine, accountProblem, accountTitle, accountsFailureWords, accountsFor, accountsPhase, ACCOUNT_WORDS, appCards, APP_GROUPS, appGroups, botsReading,
  CARD_WORDS, cardControlWords, cardFace, cardUse, connectingWords, KEY_GUIDES, parseCompletion, connectWord, emptyAccounts, FIRST_TOOLKITS, MOST_ACCOUNTS, needWords, parseAccounts, parseOffered, personLabel, PLAIN_APPS,
  toolkitBrand, TOOLKIT_GIST, TOOLKIT_READS, TOOLKITS, usedByWords, withApp, yourCards, type ConnectedAccount, type ToolkitID,
} from "../src/model/connectedAccounts.ts";
import {
  ACCOUNT_TEMPLATES, draftOf, formFromTemplate, formProblem, GITHUB_LEAVES_OUT, gitHubCameBackEmpty, type BotMessage, LIMITS, parseLocalBot, parseSourceState, readWords, sourceName, templateGroups, templateOf,
  TEMPLATES, WAITING_TEMPLATES, type BotSource,
} from "../src/model/localBots.ts";

const BOT = "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f";
const PROJECT = "11111111-2222-4333-8444-555555555555";
const gmail: ConnectedAccount = { id: "ca_gmail", toolkit: "gmail", label: "ada@acme.dev", state: "active" };
const slack: ConnectedAccount = { id: "ca_slack", toolkit: "slack", label: null, state: "active" };
const TOOLKIT_READS_GMAIL = "The last two days of your inbox: senders, subjects and the start of each mail. Attachments are never read.";
const staleCalendar: ConnectedAccount = { id: "ca_cal", toolkit: "googlecalendar", label: null, state: "needsAttention" };

test("Rust's account list is read again: valid ids, the known apps, email labels only, each once, at most a hundred", () => {
  assert.deepEqual(TOOLKITS.map((t) => t.name), [
    "Gmail", "Google Calendar", "Outlook", "Slack", "Notion", "Linear", "Sentry", "GitHub", "Google Drive", "Google Docs", "Google Sheets",
    "Google Tasks", "Supabase", "Stripe", "Todoist", "Asana", "Trello", "ClickUp", "monday.com", "HubSpot", "Salesforce", "Intercom",
    "Zendesk", "Google Analytics", "Google Search Console", "Microsoft Teams", "OneDrive", "Confluence", "Airtable", "Calendly", "GitLab",
    "PagerDuty", "QuickBooks", "Figma",
  ]);
  assert.deepEqual(parseAccounts({ accounts: [
    { id: "ca_1", toolkit: "gmail", label: " ada@acme.dev ", state: "active", token: "secret" },
    { id: "ca_2", toolkit: "slack", label: "two\nlines", state: "needsAttention" },
    { id: "ca_1", toolkit: "gmail", label: "again", state: "active" },
    { id: "ca 3", toolkit: "notion", state: "active" },
    { id: "ca_4", toolkit: "dropbox", state: "active" },
    { id: "ca_5", toolkit: "linear", state: "INITIATED" },
    { id: "ca_6", toolkit: "linear", label: "x".repeat(81), state: "active" },
  ] }), [
    { id: "ca_1", toolkit: "gmail", label: "ada@acme.dev", state: "active" },
    { id: "ca_2", toolkit: "slack", label: null, state: "needsAttention" },
    { id: "ca_6", toolkit: "linear", label: null, state: "active" },
  ]);
  const many = { accounts: Array.from({ length: 120 }, (_, i) => ({ id: `ca_${i}`, toolkit: "notion", state: "active" })) };
  assert.equal(parseAccounts(many)!.length, MOST_ACCOUNTS);
  assert.equal(parseAccounts({ accounts: "none" }), null);
  assert.equal(parseAccounts(null), null);
});

test("where the tab's accounts group is: update, sign in, asking, failed, none or listed", () => {
  assert.equal(accountsPhase(emptyAccounts, true, false), "olderEngine");
  assert.equal(accountsPhase(emptyAccounts, false, true), "signedOut");
  assert.equal(accountsPhase({ ...emptyAccounts, error: { reason: "notSignedIn", words: "x" } }, true, true), "signedOut");
  assert.equal(accountsPhase(emptyAccounts, true, true), "loading");
  assert.equal(accountsPhase({ ...emptyAccounts, error: { reason: "server", words: "x" } }, true, true), "failed");
  assert.equal(accountsPhase({ ...emptyAccounts, list: [] }, true, true), "none");
  assert.equal(accountsPhase({ ...emptyAccounts, list: [gmail] }, true, true), "listed");
});

/** As the server answers today after a few unfinished sign-ins: newest first, the leftovers marked needsAttention. */
const twiceTried: ConnectedAccount[] = [
  { id: "ca_cal_new", toolkit: "googlecalendar", label: null, state: "active" },
  { id: "ca_gmail_failed", toolkit: "gmail", label: null, state: "needsAttention" },
  { id: "ca_cal_old", toolkit: "googlecalendar", label: null, state: "needsAttention" },
  { id: "ca_gmail_ok", toolkit: "gmail", label: "ada@acme.dev", state: "active" },
  { id: "ca_gmail_expired", toolkit: "gmail", label: null, state: "needsAttention" },
  { id: "ca_notion_newer", toolkit: "notion", label: null, state: "needsAttention" },
  { id: "ca_notion_older", toolkit: "notion", label: null, state: "needsAttention" },
];

test("one card per app: a working account wins over newer leftovers, else the newest needs reconnecting", () => {
  const cards = appCards(twiceTried);
  assert.deepEqual(cards.map((c) => c.toolkit), FIRST_TOOLKITS, "every app once, in the tab's order");
  assert.deepEqual(cards.map((c) => [c.toolkit, c.account?.id ?? null, c.state, c.accounts]), [
    ["gmail", "ca_gmail_ok", "active", ["ca_gmail_ok", "ca_gmail_failed", "ca_gmail_expired"]],
    ["googlecalendar", "ca_cal_new", "active", ["ca_cal_new", "ca_cal_old"]],
    ["outlook", null, "none", []],
    ["slack", null, "none", []],
    ["notion", "ca_notion_newer", "needsAttention", ["ca_notion_newer", "ca_notion_older"]],
    ["linear", null, "none", []],
  ]);
  // Sentry shows once the server offers it, or while an account of it is still listed.
  assert.deepEqual(parseOffered({ accounts: [] }), FIRST_TOOLKITS);
  assert.deepEqual(parseOffered({ accounts: [], toolkits: ["stripe", "sentry", "gmail", "dropbox", 4] }), ["gmail", "sentry", "stripe"]);
  assert.deepEqual(appCards([], ["gmail", "sentry"]).map((c) => c.toolkit), ["gmail", "sentry"]);
  assert.ok(appCards([{ id: "ca_s", toolkit: "sentry", label: null, state: "active" }]).some((c) => c.toolkit === "sentry"));
  // Before the list is read, every card is still one card, and nothing is said about any account.
  assert.ok(appCards(null).every((c) => c.state === "none" && c.account === null));
});

test("a bot that names a leftover sign-in still shows on its app's card, and switching on reads the working one instead", () => {
  const [gmail, calendar, outlook, , notion] = appCards(twiceTried);
  const sources: BotSource[] = [
    { kind: "git" },
    { kind: "account", toolkit: "gmail", account: "ca_gmail_ok" },
    { kind: "account", toolkit: "googlecalendar", account: "ca_cal_old" },
    { kind: "account", toolkit: "outlook", account: "ca_outlook_gone" },
    { kind: "account", toolkit: "notion", account: "ca_notion_older" },
  ];
  assert.deepEqual(cardUse(gmail!, twiceTried, sources), { on: true, stale: false, gone: false });
  assert.deepEqual(cardUse(calendar!, twiceTried, sources), { on: true, stale: true, gone: false });
  assert.deepEqual(cardUse(outlook!, twiceTried, sources), { on: true, stale: false, gone: true });
  assert.deepEqual(cardUse(notion!, twiceTried, sources), { on: true, stale: false, gone: false });
  assert.deepEqual(cardUse(gmail!, twiceTried, [{ kind: "git" }]), { on: false, stale: false, gone: false });
  // A source without its app is matched by the list's id.
  assert.deepEqual(cardUse(gmail!, twiceTried, [{ kind: "account", account: "ca_gmail_expired" }]), { on: true, stale: true, gone: false });

  // On: the card's working account, in place of the leftover; off: no account of that app at all.
  assert.deepEqual(withApp(sources, calendar!, true, LIMITS.sources), [
    sources[0], sources[1], sources[3], sources[4], { kind: "account", toolkit: "googlecalendar", account: "ca_cal_new" },
  ]);
  assert.deepEqual(withApp(sources, gmail!, false, LIMITS.sources), [sources[0], sources[2], sources[3], sources[4]]);
  assert.deepEqual(withApp(sources, outlook!, false, LIMITS.sources), [sources[0], sources[1], sources[2], sources[4]]);
  // A card without a working account can't be switched on, and neither can a fifth account.
  assert.equal(withApp([], notion!, true, LIMITS.sources), null);
  assert.equal(withApp([], outlook!, true, LIMITS.sources), null);
  const four: BotSource[] = ["slack", "notion", "linear", "outlook"].map((toolkit, i) => ({ kind: "account", toolkit: toolkit as "slack", account: `ca_${i}` }));
  assert.equal(withApp(four, gmail!, true, LIMITS.sources), null);
  assert.deepEqual(withApp([...four.slice(0, 3), { kind: "account", toolkit: "gmail", account: "ca_gmail_failed" }], gmail!, true, LIMITS.sources)!.at(-1),
    { kind: "account", toolkit: "gmail", account: "ca_gmail_ok" }, "replacing a leftover still fits");
});

test("a card's face: Connected with this bot's switch in words, Reconnect where it needs it, Connect otherwise", () => {
  const [gmail, calendar, outlook, slack, notion] = appCards(twiceTried);
  const off = { on: false, stale: false, gone: false };
  assert.deepEqual(cardFace(gmail!, { on: true, stale: false, gone: false }), { status: { word: "Connected", tone: "review" }, line: CARD_WORDS.on });
  assert.deepEqual(cardFace(gmail!, off), { status: { word: "Connected", tone: "review" }, line: CARD_WORDS.off });
  assert.deepEqual(cardFace(calendar!, { on: true, stale: true, gone: false }).line, CARD_WORDS.staleLine);
  assert.deepEqual(cardFace(notion!, off), { status: null, line: CARD_WORDS.needsAttention });
  assert.deepEqual(cardFace(slack!, off), { status: null, line: "Messages that mention you" });
  assert.deepEqual(cardFace(outlook!, { on: true, stale: false, gone: true }), { status: { word: CARD_WORDS.gone, tone: "waiting" }, line: CARD_WORDS.goneLine });
  // Settings (no bot): the account's email, else what the app gives a bot.
  assert.equal(cardFace(gmail!, null).line, "ada@acme.dev");
  assert.equal(cardFace(calendar!, null).line, "Today’s and tomorrow’s events");
  assert.equal(connectWord("googlecalendar"), "Connect Google Calendar");
});

test("Settings names every bot that reads an app, whichever of its sign-ins it names", () => {
  const bots: { name: string; sources: BotSource[] }[] = [
    { name: "Morning brief", sources: [{ kind: "account", toolkit: "gmail", account: "ca_gmail_ok" }, { kind: "account", toolkit: "gmail", account: "ca_gmail_ok" }, { kind: "git" }] },
    { name: "Replies", sources: [{ kind: "account", toolkit: "gmail", account: "ca_gmail_failed" }, { kind: "account", toolkit: "googlecalendar", account: "ca_cal_new" }] },
    { name: "Old bot", sources: [{ kind: "account", toolkit: "slack", account: "ca_gone" }] },
  ];
  assert.deepEqual(botsReading("gmail", twiceTried, bots), ["Morning brief", "Replies"]);
  assert.deepEqual(botsReading("googlecalendar", twiceTried, bots), ["Replies"]);
  assert.deepEqual(botsReading("linear", twiceTried, bots), []);
  assert.equal(usedByWords(["Morning brief", "Replies"]), "Used by Morning brief, Replies");
  assert.equal(usedByWords([]), "No bots use it");
});

test("a bot reads at most four connected accounts, within its eight sources", () => {
  const four: BotSource[] = Array.from({ length: 4 }, (_, i) => ({ kind: "account", toolkit: "notion", account: `ca_${i}` }));
  assert.equal(accountFits(four.slice(0, 3), LIMITS.sources), true);
  assert.equal(accountFits(four, LIMITS.sources), false);
  const seven: BotSource[] = [...four.slice(0, 1), { kind: "git" }, { kind: "github" }, { kind: "vercel" }, { kind: "vixentio" }, { kind: "connector", name: "a" }, { kind: "connector", name: "b" }, { kind: "connector", name: "c" }];
  assert.equal(accountFits(seven, LIMITS.sources), false);
  const form = formFromTemplate(TEMPLATES[0]!, BOT, PROJECT);
  assert.equal(formProblem({ ...form, sources: [...four, { kind: "account", toolkit: "slack", account: "ca_9" }] }, [{ id: PROJECT }]), "Choose up to four connected accounts.");
  assert.equal(formProblem({ ...form, sources: four }, [{ id: PROJECT }]), null);
});

test("an account source travels as its app and id; a state carries them and a run's read detail", () => {
  const bot = parseLocalBot({
    id: BOT, name: "Mail", sources: [{ kind: "account", toolkit: "gmail", account: "ca_gmail", token: "x" }, { kind: "account", toolkit: "dropbox", account: "ca_1" },
      { kind: "account", toolkit: "slack", account: "bad id" }, { kind: "account", toolkit: "slack" }],
    schedule: { cadence: "manual" }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true, face: { seed: BOT }, state: "idle", unread: 0, runsToday: 0,
  })!;
  assert.deepEqual(bot.sources, [{ kind: "account", toolkit: "gmail", account: "ca_gmail" }]);
  assert.deepEqual((draftOf({ ...formFromTemplate(TEMPLATES[0]!, BOT, null), sources: bot.sources }).sources as unknown[]),
    [{ kind: "account", toolkit: "gmail", account: "ca_gmail" }]);
  assert.equal(sourceName(bot.sources[0]!), "Gmail");
  const read = [
    parseSourceState({ kind: "github", state: "ready" })!,
    parseSourceState({ kind: "account", name: "Gmail", toolkit: "gmail", account: "ca_gmail", state: "ready", detail: "23 mails" })!,
    parseSourceState({ kind: "account", name: "Slack", toolkit: "slack", account: "ca_slack", state: "unavailable", detail: "Composio refused the read." })!,
  ];
  assert.deepEqual(read[1], { kind: "account", name: "Gmail", toolkit: "gmail", account: "ca_gmail", state: "ready", detail: "23 mails" });
  assert.deepEqual(readWords(read), { read: "Read: GitHub · Gmail: 23 mails", missed: ["Slack: couldn’t be read"] });
  // GitHub that found nothing says what it may have left out, in the message and in its card.
  const found = (detail: string) => parseSourceState({ kind: "account", name: "GitHub", toolkit: "github", account: "ca_hub", state: "ready", detail })!;
  assert.deepEqual(readWords([found("Nothing new")]), { read: "Read: GitHub: Nothing new", missed: [GITHUB_LEAVES_OUT] });
  assert.deepEqual(readWords([found("6 items")]).missed, []);
  const message = (at: number, detail: string) => ({ id: String(at), at, from: "bot", kind: "digest", text: "", read: [found(detail)], suggestions: [], useful: null, run: null }) as unknown as BotMessage;
  assert.equal(gitHubCameBackEmpty([message(1, "6 items"), message(2, "Nothing new")]), true);
  assert.equal(gitHubCameBackEmpty([message(1, "Nothing new"), message(2, "6 items")]), false);
  assert.equal(gitHubCameBackEmpty([]), false);
});

test("templates that need an account: offered once one is connected, waiting until then, made with the first active one", () => {
  assert.deepEqual(ACCOUNT_TEMPLATES.map((t) => t.title), [
    "Mail that needs you", "Mail that needs a reply", "Today’s meetings and what to prepare", "Release scope", "Specs and code", "Channel catch-up",
    "Slack threads that mention you", "Errors to look at", "Disputes and failed payments", "Support inbox", "Week in traffic", "Tasks due today",
    "Deals to follow up", "Supabase security warnings", "Incidents and recent commits", "Overdue invoices", "What changed in your docs", "GitLab to-dos", "Design feedback",
    "Teams messages that mention you",
  ]);
  assert.deepEqual(WAITING_TEMPLATES.map((t) => t.id), ACCOUNT_TEMPLATES.map((t) => t.id));
  // Nothing connected: every one waits in its group.
  const none = templateGroups("");
  assert.deepEqual(none.flatMap((g) => g.waiting.map((t) => t.id)).sort(), ACCOUNT_TEMPLATES.slice(0, 7).map((t) => t.id).sort(), "an older server: the templates of the first six apps");
  // One whose app this server doesn't offer isn't listed at all; it waits once the server does.
  assert.ok(templateGroups("", "all", null, ["sentry"]).some((g) => g.waiting.some((t) => t.id === "errors" && t.needs.join() === "Sentry")));
  assert.ok(none.every((g) => g.templates.every((t) => !t.accounts)));
  // A need of several apps names the ones that can be connected.
  const needsOf = (id: string, offered: ToolkitID[]) => templateGroups("", "all", null, offered).flatMap((g) => g.waiting).find((t) => t.id === id)?.needs;
  assert.deepEqual(needsOf("due", ["todoist", "trello"]), ["Todoist or Trello"]);
  assert.deepEqual(needsOf("support", ["zendesk"]), ["Zendesk"]);
  assert.equal(needsOf("support", ["gmail"]), undefined);
  // Gmail and Slack connected (a calendar that needs attention doesn't count): their templates are templates now.
  const some = templateGroups("", "all", [gmail, slack, staleCalendar]);
  assert.deepEqual(some.flatMap((g) => g.templates.filter((t) => t.accounts).map((t) => t.id)), ["mail", "reply", "channels", "mentions"]);
  assert.deepEqual(some.flatMap((g) => g.waiting.map((t) => [t.id, t.needs])), [["meetings", ["Google Calendar or Outlook"]], ["scope", ["Linear"]], ["specs", ["Notion"]]]);
  // Found by the app it reads.
  assert.deepEqual(templateGroups("gmail", "all", [gmail]).flatMap((g) => g.templates.map((t) => t.id)), ["mail", "reply"]);
  // Made with the first active account of each need; without one, it reads no account.
  const form = formFromTemplate(templateOf("reply")!, BOT, null, [staleCalendar, gmail]);
  assert.deepEqual(form.sources, [{ kind: "account", toolkit: "gmail", account: "ca_gmail" }]);
  assert.equal(formProblem(form, []), null);
  assert.deepEqual(formFromTemplate(templateOf("scope")!, BOT, PROJECT, [gmail]).sources, [{ kind: "git" }]);
  assert.deepEqual(accountsFor([["gmail", "outlook"]], [slack]), null);
  assert.equal(needWords(["gmail", "outlook"]), "Gmail or Outlook");
});

test("each account template is a valid bot that promises only what its reads hold", () => {
  for (const template of ACCOUNT_TEMPLATES) {
    const id = template.id;
    assert.ok(template.accounts && template.accounts.length > 0 && template.category, id);
    assert.ok(template.title.length <= 40 && template.summary.length <= 74 && template.firstRun.length <= 260 && template.example.length <= 240, id);
    assert.ok(template.name.length <= LIMITS.name && template.purpose.length <= LIMITS.purpose && template.instructions.length <= LIMITS.instructions, id);
    if (template.schedule.hour !== null) assert.ok(template.schedule.hour >= 8 && template.schedule.hour < 22, id);
    for (const words of [template.title, template.summary, template.firstRun, template.purpose, template.instructions, template.example]) {
      assert.doesNotMatch(words, /[—–!]|Orchestrator/, id);
    }
    // Bots only read: nothing asks to answer, send, post, archive or delete in the app.
    assert.doesNotMatch(template.instructions, /\b(reply to|send|post|archive|delete|mark as read|forward)\b/i, id);
    // Never attachments, never a Notion page's contents, never the sent mail it can't see.
    assert.doesNotMatch(`${template.firstRun} ${template.instructions}`, /attachment/i, id);
    // Git is read only where the words use it.
    if (template.sources.includes("git")) assert.match(template.instructions, /\bgit\b/, id);
  }
  assert.match(templateOf("specs")!.instructions, /never their contents/);
  assert.match(templateOf("reply")!.instructions, /don't say whether I already answered/);
});

test("refusals keep Rust's fixed sentence; anything odd reads as a plain fallback", () => {
  assert.deepEqual(accountsFailureWords({ reason: "notSignedIn", message: "Sign in to Vixentio to connect your accounts." }),
    { reason: "notSignedIn", words: "Sign in to Vixentio to connect your accounts." });
  assert.deepEqual(accountsFailureWords("boom"), { reason: "internal", words: "Vixentio couldn’t answer right now. Try again in a moment." });
  assert.equal(accountsFailureWords({ reason: "server", message: "x".repeat(300) }).words, "Vixentio couldn’t answer right now. Try again in a moment.");
  assert.match(ACCOUNT_WORDS.privacy, /passes through Vixentio’s server and Composio to this Mac and your agent’s model\. Vixentio doesn’t store it\./);
});

// ---- The store ------------------------------------------------------------------------------------------------------

const entry = (sources: unknown[]) => ({
  id: BOT, name: "Mail", sources, schedule: { cadence: "manual" }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true,
  face: { seed: BOT }, state: "idle", unread: 0, runsToday: 0,
});

function setup(context: { signedIn?: boolean; accountsAvailable?: boolean } = {}, answers: Partial<Record<keyof ConnectedAccountsPort, (...args: unknown[]) => unknown>> = {}) {
  let state: LocalBots = emptyLocalBots;
  const calls: [string, unknown[]][] = [];
  const port = (table: Record<string, (...args: unknown[]) => unknown>) => new Proxy({}, {
    get: (_, name: string) => async (...args: unknown[]) => {
      calls.push([name, args]);
      const answer = table[name];
      if (!answer) throw { reason: "server", message: "Vixentio couldn’t answer right now. Try again in a moment." };
      return answer(...args);
    },
  });
  const controls = createLocalBots(
    {
      bots: port({ list: () => ({ bots: [entry([{ kind: "git" }])] }), save: () => ({}) }) as BotsPort,
      connectedAccounts: port(answers as Record<string, (...args: unknown[]) => unknown>) as ConnectedAccountsPort,
      newID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", now: () => 1000,
      // The connect watch's reads are checked below with a clock of their own; here they never fall due.
      timers: { set: () => 0, clear: () => undefined },
    },
    () => ({ localBots: state, available: true, viewing: null, projects: [{ id: PROJECT }], signedIn: context.signedIn ?? true, accountsAvailable: context.accountsAvailable ?? true }),
    (change) => { state = { ...state, ...change }; },
  );
  return { controls, calls, get: () => state };
}

test("signed out or with an older engine, nothing is asked", async () => {
  for (const context of [{ signedIn: false }, { accountsAvailable: false }]) {
    const { controls, calls } = setup(context, { list: () => ({ accounts: [] }) });
    await controls.accounts();
    assert.deepEqual(calls, [], JSON.stringify(context));
  }
});

test("the list is read, connect opens the app's page through Rust, disconnect reads the list again", async () => {
  let list = { accounts: [{ id: "ca_gmail", toolkit: "gmail", label: "work", state: "active" }, { id: "ca_slack", toolkit: "slack", state: "active" }] };
  const { controls, calls, get } = setup({}, {
    list: () => list,
    connect: () => undefined,
    disconnect: () => { list = { accounts: [list.accounts[0]!] }; return { ok: true }; },
  });
  await controls.accounts();
  assert.deepEqual(get().accounts.list!.map((a) => a.id), ["ca_gmail", "ca_slack"]);
  await controls.connectAccount("notion");
  assert.deepEqual(calls.find(([name]) => name === "connect"), ["connect", ["notion"]]);
  assert.equal(get().accounts.busy, null);
  assert.equal(await controls.disconnectAccount("ca_slack"), true);
  assert.deepEqual(calls.find(([name]) => name === "disconnect"), ["disconnect", ["ca_slack"]]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(get().accounts.list!.map((a) => a.id), ["ca_gmail"]);
});

test("a refusal keeps the list and says Rust's sentence", async () => {
  const { controls, get } = setup({}, { list: () => ({ accounts: [{ id: "ca_gmail", toolkit: "gmail", state: "active" }] }) });
  await controls.accounts();
  await controls.connectAccount("linear");
  assert.equal(get().accounts.list!.length, 1);
  assert.deepEqual(get().accounts.error, { reason: "server", words: "Vixentio couldn’t answer right now. Try again in a moment." });
});

test("switching an app on a bot saves its account's app and id like any other source; an account template waits for its account", async () => {
  const { controls, calls, get } = setup({}, { list: () => ({ accounts: [{ id: "ca_slack", toolkit: "slack", state: "active" }] }) });
  await controls.load();
  // Nothing read yet: no card has an account to switch on, and the template makes no form.
  assert.equal(await controls.setApp(BOT, "slack", true), false);
  controls.openSheet("mentions", PROJECT);
  assert.equal(get().sheet!.form, null);
  await controls.accounts();
  assert.equal(await controls.setApp(BOT, "slack", true), true);
  const saved = calls.filter(([name]) => name === "save").at(-1)![1][0] as { sources: unknown[] };
  assert.deepEqual(saved.sources, [{ kind: "git" }, { kind: "account", toolkit: "slack", account: "ca_slack" }]);
  controls.openSheet("mentions", PROJECT);
  assert.deepEqual(get().sheet!.form!.sources, [{ kind: "account", toolkit: "slack", account: "ca_slack" }]);
  controls.chooseTemplate("reply", PROJECT);
  assert.equal(get().sheet!.template, "mentions", "Gmail isn't connected: the sheet stays on the template it had");
});

test("Disconnect on a card removes the app's account and every leftover sign-in of it, then reads the list again", async () => {
  let list = [
    { id: "ca_gmail_ok", toolkit: "gmail", state: "active" },
    { id: "ca_slack", toolkit: "slack", state: "active" },
    { id: "ca_gmail_failed", toolkit: "gmail", state: "needsAttention" },
  ];
  const { controls, calls, get } = setup({}, {
    list: () => ({ accounts: list }),
    disconnect: (id) => { list = list.filter((a) => a.id !== id); return { ok: true }; },
  });
  await controls.accounts();
  assert.equal(await controls.disconnectApp("gmail"), true);
  assert.deepEqual(calls.filter(([name]) => name === "disconnect").map(([, args]) => args[0]), ["ca_gmail_ok", "ca_gmail_failed"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(get().accounts.list!.map((a) => a.id), ["ca_slack"]);
  assert.equal(get().accounts.busy, null);
  assert.equal(await controls.disconnectApp("linear"), false, "nothing of that app is listed");
});

test("a refused disconnect stops there and says Rust's sentence", async () => {
  const list = [{ id: "ca_gmail_ok", toolkit: "gmail", state: "active" }, { id: "ca_gmail_failed", toolkit: "gmail", state: "needsAttention" }];
  const { controls, calls, get } = setup({}, { list: () => ({ accounts: list }) });
  await controls.accounts();
  assert.equal(await controls.disconnectApp("gmail"), false);
  assert.equal(calls.filter(([name]) => name === "disconnect").length, 1);
  assert.equal(get().accounts.busy, null);
  assert.deepEqual(get().accounts.error, { reason: "server", words: "Vixentio couldn’t answer right now. Try again in a moment." });
});

test("a connected app shows its own mark where one is drawn, found by its name; every app has a generic picture for when none is", () => {
  assert.equal(toolkitBrand("googlecalendar"), "googleCalendar");
  assert.equal(toolkitBrand("one_drive"), "oneDrive");
  for (const { id, name } of TOOLKITS) assert.equal(toolkitBrand(id), brandNamed(name), id);
  // Their owners don't allow their marks here (SOURCES.md).
  assert.deepEqual(TOOLKITS.filter((t) => !toolkitBrand(t.id)).map((t) => t.name).sort(),
    ["ClickUp", "GitLab", "HubSpot", "PagerDuty", "QuickBooks", "Salesforce", "Slack", "Zendesk"]);
  const icons = readFileSync(new URL("../src/ui/templateIcons.ts", import.meta.url), "utf8");
  for (const { id } of TOOLKITS) assert.match(icons, new RegExp(`\\b${id}: [A-Z]`), id);
});

test("every app is in one group, says in a sentence what is read and in a few words what it gives", () => {
  const grouped = APP_GROUPS.flatMap((group) => group.apps);
  assert.deepEqual([...grouped].sort(), TOOLKITS.map((t) => t.id).sort());
  for (const { id, name } of TOOLKITS) {
    assert.match(TOOLKIT_READS[id], /^[A-Z].*\.$/, id);
    assert.ok(TOOLKIT_READS[id].length <= 150 && TOOLKIT_GIST[id].length <= 45 && !TOOLKIT_GIST[id].endsWith("."), id);
    assert.doesNotMatch(`${name} ${TOOLKIT_READS[id]} ${TOOLKIT_GIST[id]}`, /[—–!']/, id);
  }
});

test("the tab: what is the person's on top, what needs them first; the rest by group, found by name, use or group", () => {
  const all = TOOLKITS.map((t) => t.id);
  const cards = appCards(twiceTried, all);
  const uses = new Map(cards.map((card) => [card.toolkit, cardUse(card, twiceTried, [{ kind: "account", toolkit: "stripe", account: "ca_gone" }])]));
  // Stripe was disconnected but this bot still names it; Notion must be connected again.
  assert.deepEqual(yourCards(cards, uses).map((c) => c.toolkit), ["notion", "stripe", "gmail", "googlecalendar"]);
  assert.deepEqual(yourCards(cards, new Map()).map((c) => c.toolkit), ["notion", "gmail", "googlecalendar"]);
  assert.deepEqual(yourCards(appCards([], all), new Map()), []);
  const find = (query: string) => appGroups(cards, query).map((g) => [g.title, g.cards.map((c) => c.toolkit)]);
  assert.deepEqual(find("").map(([title]) => title), APP_GROUPS.map((g) => g.title));
  assert.deepEqual(find(" GitH "), [["Code and errors", ["github"]]]);
  assert.deepEqual(find("money"), [["Money", ["stripe", "quickbooks"]]]);
  assert.deepEqual(find("deals"), [["Customers and sales", ["hubspot"]]]);
  assert.deepEqual(find("google sheets"), [["Docs and files", ["googlesheets"]]]);
  assert.deepEqual(find("dropbox"), []);
  // An older server's six fit one plain grid, without a search or headings; this one's don't.
  assert.ok(appCards(null).length <= PLAIN_APPS && cards.length > PLAIN_APPS);
});

test("a label is shown only when it is an email: Composio's word_id and every id stay off the screen", () => {
  assert.equal(personLabel("ada@acme.dev"), "ada@acme.dev");
  for (const label of ["gmail_quiet-harbor", "ca_8Kd2x", "ac_92jd", "vx-1f2e", "work", "Ada Lovelace", "a@b", "two\nlines@x.io", "x".repeat(76) + "@a.io", 7, null]) {
    assert.equal(personLabel(label), null, String(label));
  }
  // As the server answers today: every label a word_id, every id Composio's.
  const answer = { accounts: [
    { id: "ca_gmail_work", toolkit: "gmail", label: "gmail_quiet-harbor", state: "active" },
    { id: "ca_cal", toolkit: "googlecalendar", label: "googlecalendar_amber-field", state: "active" },
    { id: "ca_slack", toolkit: "slack", label: "slack_red-castle", state: "needsAttention" },
    { id: "ac_notion", toolkit: "notion", label: "vx-3c1d", state: "active" },
    { id: "vx-linear", toolkit: "linear", label: "ca_linear", state: "active" },
  ] };
  const list = parseAccounts(answer)!;
  const cards = appCards(list);
  const bots: { name: string; sources: BotSource[] }[] = [
    { name: "Morning brief", sources: [{ kind: "account", toolkit: "gmail", account: "ca_gmail_work" }, { kind: "account", toolkit: "outlook", account: "ca_gone" }] },
  ];
  const shown = cards.flatMap((card) => {
    const use = cardUse(card, list, bots[0]!.sources);
    return [
      ...Object.values(cardControlWords(card)), cardFace(card, use).line, cardFace(card, use).status?.word ?? "", cardFace(card, null).line,
      usedByWords(botsReading(card.toolkit, list, bots)),
    ];
  });
  for (const words of [...shown, ...Object.values(CARD_WORDS)]) assert.doesNotMatch(words, /\bca_|ac_|vx-|_[a-z]+-[a-z]+/, words);
  assert.deepEqual(cardControlWords(cards[0]!), {
    title: "Gmail", line: TOOLKIT_READS_GMAIL, short: "Recent mail, never attachments", read: "Read Gmail", reconnect: "Reconnect Gmail", disconnect: "Disconnect Gmail",
  });
  assert.deepEqual(accountControlWords({ toolkit: "gmail", label: null }), cardControlWords(cards[0]!));
  assert.equal(accountTitle({ toolkit: "gmail", label: "ada@acme.dev" }), "Gmail · ada@acme.dev");
});

test("the account views never print a label or an id themselves: their words come from the model", () => {
  for (const file of ["BotConnectors.tsx", "ConnectorSettings.tsx", "AccountControls.tsx"]) {
    const source = readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\.label\b/, file);
    // A view never holds an account's id: the store is asked by app (connect, setApp, disconnectApp) and finds the ids.
    assert.doesNotMatch(source, /\baccounts?\??\.(id|accounts)\b|\.account\??\.id\b|\bcard\.accounts\b/, file);
  }
});

// ---- After a connect: the list is read again on its own -------------------------------------------------------------

/** A store with a clock and timers the test moves by hand; `list` answers what Rust would. */
function watched(initial: unknown[], context = { signedIn: true }, connectResult?: unknown) {
  let state: LocalBots = emptyLocalBots;
  let clock = 0;
  let accounts = initial;
  const timers: { at: number; run: () => void; handle: number }[] = [];
  let handles = 0;
  const reads: number[] = [];
  const controls = createLocalBots(
    {
      connectedAccounts: {
        list: async () => { reads.push(clock); return { accounts }; },
        connect: async () => connectResult,
        disconnect: async () => ({ ok: true }),
      },
      newID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", now: () => clock,
      timers: {
        set: (run, ms) => { const handle = ++handles; timers.push({ at: clock + ms, run, handle }); return handle; },
        clear: (handle) => { const i = timers.findIndex((t) => t.handle === handle); if (i >= 0) timers.splice(i, 1); },
      },
    },
    () => ({ localBots: state, available: true, viewing: null, projects: [], signedIn: context.signedIn, accountsAvailable: true }),
    (change) => { state = { ...state, ...change }; },
  );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** Moves the clock to `to`, running each timer that falls due on the way (and what it awaits). */
  async function advance(to: number) {
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > to) break;
      timers.shift();
      clock = next.at;
      next.run();
      await settle();
      await settle();
    }
    clock = to;
  }
  return {
    controls, reads, timers, advance, settle, get: () => state,
    setAccounts: (next: unknown[]) => { accounts = next; },
    signOut: () => { context.signedIn = false; },
  };
}

const GMAIL_ROW = { id: "ca_gmail", toolkit: "gmail", label: null, state: "active" };

test("completion accepts fixed words and never shows event text", () => {
  for (const [state, words] of [
    ["someone_elses_connection", "This sign-in belongs to someone else's connection."],
    ["expired", "This link expired. Start again from Vix Code."],
    ["connectors_unavailable", "Connected accounts aren't available right now."],
    ["composio_refused", "Composio couldn't finish this sign-in. Try again."],
    ["rate_limited", "Too many requests. Wait a moment, then try again."],
    ["unauthorized", "Sign in to Vixentio again to connect this account."],
  ]) {
    const result = parseCompletion({ state, message: "outside text", toolkit: "outside text" });
    assert.ok(result);
    assert.equal(connectingWords(result), words);
    assert.doesNotMatch(JSON.stringify(result), /outside text/);
  }
  for (const bad of [null, "expired", { state: "constructor" }, { state: "connected" }, { state: "connected", toolkit: "other" }]) {
    assert.equal(parseCompletion(bad), null);
  }
});

test("a callback during browser launch cannot be overwritten by the fallback watch", async () => {
  const w = watched([GMAIL_ROW]);
  const opening = w.controls.connectAccount("gmail");
  await w.controls.connectionCompleted({ state: "connected", toolkit: "gmail" });
  await opening;
  assert.equal(w.get().accounts.busy, null);
  assert.equal(w.get().accounts.connecting?.state, "connected");
  assert.equal(w.timers.length, 0);
  assert.equal(w.reads.length, 1);
});

test("completion beats an older list read and stops the fallback watch", async () => {
  const w = watched([]);
  await w.controls.connectAccount("gmail");
  const stale = w.controls.accounts();
  w.setAccounts([GMAIL_ROW]);
  await w.controls.connectionCompleted({ state: "connected", toolkit: "gmail" });
  await stale;
  assert.equal(w.reads.length, 2);
  assert.equal(w.get().accounts.list?.length, 1);
  assert.equal(connectingWords(w.get().accounts.connecting!), "Gmail is connected.");
  assert.equal(w.timers.length, 0);
});

test("a late refusal refreshes the cards, even after the watch ended, unless signed out", async () => {
  const w = watched([]);
  await w.controls.connectAccount("gmail");
  await w.controls.connectionCompleted({ state: "unknown" });
  assert.equal(w.timers.length, 1);
  w.controls.cancelConnect();
  await w.controls.connectionCompleted({ state: "expired" });
  assert.equal(w.reads.length, 1);
  assert.equal(connectingWords(w.get().accounts.connecting!), "This link expired. Start again from Vix Code.");
  w.signOut();
  await w.controls.connectionCompleted({ state: "connected", toolkit: "gmail" });
  assert.equal(w.reads.length, 1);
});

test("a failed refresh preserves the refusal even when the cards are hidden, without repeating it", () => {
  const connecting = parseCompletion({ state: "unauthorized" });
  const entry = { ...emptyAccounts, connecting, error: { reason: "notSignedIn", words: "Sign in." } };
  assert.equal(accountProblem(entry, "signedOut"), "Sign in to Vixentio again to connect this account.");
  assert.equal(accountProblem(entry, "failed"), "Sign in to Vixentio again to connect this account.");
  assert.equal(accountProblem(entry, "listed"), null);
  assert.equal(accountProblem({ ...entry, connecting: null }, "failed"), "Sign in.");
  assert.equal(accountProblem(emptyAccounts, "none"), null);
});

test("a busy port warns while the older server watch still works", async () => {
  const w = watched([], { signedIn: true }, "port_busy");
  await w.controls.connectAccount("gmail");
  assert.equal(connectingWords(w.get().accounts.connecting!), "Couldn't listen for the end of sign-in; port 28479 is in use");
  w.setAccounts([GMAIL_ROW]);
  await w.advance(2000);
  assert.equal(w.get().accounts.connecting?.state, "connected");
});

test("after Connect the list is read again on its own, with a backoff, and stops once the account is listed", async () => {
  const w = watched([]);
  await w.controls.accounts();
  await w.controls.connectAccount("gmail");
  assert.deepEqual(w.get().accounts.connecting, { toolkit: "gmail", state: "waiting" });
  assert.equal(w.get().accounts.busy, null);
  await w.advance(11_000);
  // Reads at 2 s, then 3 s and 5 s later: a backoff, not a steady poll.
  assert.deepEqual(w.reads, [0, 2_000, 5_000, 10_000]);
  w.setAccounts([GMAIL_ROW]);
  await w.advance(18_000);
  assert.deepEqual(w.reads.at(-1), 18_000);
  assert.deepEqual(w.get().accounts.list!.map((a) => a.id), ["ca_gmail"]);
  assert.deepEqual(w.get().accounts.connecting, { toolkit: "gmail", state: "connected" });
  assert.equal(w.timers.length, 0, "no more reads once it is listed");
  await w.advance(200_000);
  assert.equal(w.reads.length, 5);
});

test("coming back to the window reads the list at once", async () => {
  const w = watched([]);
  await w.controls.accounts();
  await w.controls.connectAccount("slack");
  w.setAccounts([{ id: "ca_slack", toolkit: "slack", state: "active" }]);
  w.controls.accountsReturned();
  await w.settle();
  await w.settle();
  assert.deepEqual(w.reads, [0, 0]);
  assert.deepEqual(w.get().accounts.connecting, { toolkit: "slack", state: "connected" });
  assert.equal(w.timers.length, 0);
  // Nothing watched: coming back reads nothing.
  w.controls.accountsReturned();
  await w.settle();
  assert.equal(w.reads.length, 2);
});

test("the watch ends after two minutes without the account, and says so", async () => {
  const w = watched([GMAIL_ROW]);
  await w.controls.accounts();
  // Another Gmail account already connected doesn't count: only a new or newly working one does.
  await w.controls.connectAccount("gmail");
  await w.advance(130_000);
  assert.deepEqual(w.get().accounts.connecting, { toolkit: "gmail", state: "notSeen" });
  assert.equal(w.timers.length, 0);
  assert.ok(w.reads.at(-1)! <= 120_000);
  assert.ok(w.reads.length <= 14, `${w.reads.length} reads in two minutes`);
});

test("an account that comes after the watch ended is seen when the person is back or checks again", async () => {
  for (const again of ["accountsReturned", "accounts"] as const) {
    const w = watched([]);
    await w.controls.accounts();
    await w.controls.connectAccount("stripe");
    assert.equal(connectingWords(w.get().accounts.connecting!), "Paste the key on the page in your browser, not here. Vix Code checks on its own.");
    await w.advance(130_000);
    assert.equal(connectingWords(w.get().accounts.connecting!), "Stripe isn’t connected yet. If you pasted the key, check again.");
    const before = w.reads.length;
    void w.controls[again]();
    await w.settle();
    await w.settle();
    assert.equal(w.reads.length, before + 1);
    assert.equal(w.get().accounts.connecting!.state, "notSeen", "still not listed: it goes on saying so");
    w.setAccounts([{ id: "ca_stripe", toolkit: "stripe", label: null, state: "active" }]);
    void w.controls[again]();
    await w.settle();
    await w.settle();
    assert.deepEqual(w.get().accounts.connecting, { toolkit: "stripe", state: "connected" });
    assert.equal(w.timers.length, 0);
  }
});

test("Stripe alone says how to make a restricted key before its page opens, and the app has no field for one", () => {
  assert.deepEqual(Object.keys(KEY_GUIDES), ["stripe"]);
  assert.equal(KEY_GUIDES.stripe!.words, "Stripe connects with a restricted key. In Stripe, open Developers > API keys > Create restricted key, set Charges and Disputes to Read and leave everything else on None. Paste it on the next page. Never use your secret key.");
  const source = readFileSync(new URL("../src/ui/AccountControls.tsx", import.meta.url), "utf8");
  // Its search field is the only one, and every way to connect a guided app goes past the words.
  assert.deepEqual([...source.matchAll(/<(input|textarea)\b[^>]*type="(\w+)"/g)].map((match) => match[2]), ["search"]);
  assert.match(source, /onClick=\{guide \? onToggle : connect\}/);
});

test("a reconnected account that needed attention ends the watch once it works again", async () => {
  const w = watched([{ ...GMAIL_ROW, state: "needsAttention" }]);
  await w.controls.accounts();
  await w.controls.connectAccount("gmail");
  await w.advance(2_000);
  assert.equal(w.get().accounts.connecting!.state, "waiting");
  w.setAccounts([GMAIL_ROW]);
  await w.advance(5_000);
  assert.equal(w.get().accounts.connecting!.state, "connected");
});

test("cancelling, leaving the view or signing out stops the reads", async () => {
  const cancelled = watched([]);
  await cancelled.controls.accounts();
  await cancelled.controls.connectAccount("notion");
  cancelled.controls.cancelConnect();
  assert.equal(cancelled.get().accounts.connecting, null);
  assert.equal(cancelled.timers.length, 0);
  await cancelled.advance(200_000);
  assert.deepEqual(cancelled.reads, [0]);

  const signedOut = watched([]);
  await signedOut.controls.accounts();
  await signedOut.controls.connectAccount("linear");
  signedOut.signOut();
  await signedOut.advance(200_000);
  assert.deepEqual(signedOut.reads, [0], "the next tick sees the sign-out and reads nothing");
  assert.equal(signedOut.timers.length, 0);

  // A second connect replaces the first watch rather than adding one.
  const twice = watched([]);
  await twice.controls.accounts();
  await twice.controls.connectAccount("gmail");
  await twice.controls.connectAccount("slack");
  assert.equal(twice.timers.length, 1);
  assert.equal(twice.get().accounts.connecting!.toolkit, "slack");
});

test("an answer that arrives after sign-out is dropped", async () => {
  let release!: (value: unknown) => void;
  let state: LocalBots = emptyLocalBots;
  let signedIn = true;
  const controls = createLocalBots(
    { connectedAccounts: { list: () => new Promise((resolve) => { release = resolve; }), connect: async () => undefined, disconnect: async () => ({}) }, newID: () => "x", now: () => 0 },
    () => ({ localBots: state, available: true, viewing: null, projects: [], signedIn, accountsAvailable: true }),
    (change) => { state = { ...state, ...change }; },
  );
  const reading = controls.accounts();
  signedIn = false;
  state = { ...state, accounts: emptyAccounts };
  release({ accounts: [GMAIL_ROW] });
  await reading;
  assert.equal(state.accounts.list, null);
});
