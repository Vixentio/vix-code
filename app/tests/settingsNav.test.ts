import assert from "node:assert/strict";
import { test } from "node:test";

import { monthWords } from "../src/ui/aiAccounts.ts";
import { leaveSettings, matchesQuery, searchSettings, SETTINGS_NAV, SETTINGS_PLACES, settingsLabel, settingsSection } from "../src/ui/settingsNav.ts";

test("Settings' column keeps its order: General, then Agents, Connections, Workspace and App", () => {
  assert.deepEqual(SETTINGS_NAV.map((group) => group.title), [null, "Agents", "Connections", "Workspace", "App"]);
  assert.deepEqual(SETTINGS_PLACES.map((item) => item.id), ["general", "profile", "shortcuts", "agents", "accounts", "hosting", "connectors", "slack", "account", "projects", "workspaces", "team", "usage", "licences", "about"]);
  // The person's own page, and their teams' page, which kept its old section name.
  assert.equal(settingsLabel("profile"), "Account");
  assert.equal(settingsLabel("account"), "Teams");
  // The team's prompts and variables are their own page, found by what it holds.
  assert.equal(settingsLabel("team"), "Team setup");
  assert.ok(searchSettings("standing instructions").includes("team") && searchSettings("environment variables").includes("team"));
});

test("every view of Settings names its page, the hosting view included", () => {
  assert.equal(settingsSection({ kind: "settings", section: "agents" }), "agents");
  assert.equal(settingsSection({ kind: "settings", section: "licences" }), "licences");
  assert.equal(settingsSection({ kind: "hosting" }), "hosting");
  assert.equal(settingsSection({ kind: "new" }), null);
});

test("the search is a plain substring, case-insensitive, over names, groups and each page's words", () => {
  assert.equal(matchesQuery("", "anything"), true);
  assert.equal(matchesQuery("  RUN with ", "Run without asking"), true);
  assert.equal(matchesQuery("runs", "Run without asking"), false);
  assert.deepEqual(searchSettings(""), SETTINGS_PLACES.map((item) => item.id), "nothing typed: every place");
  assert.deepEqual(searchSettings("without asking"), ["agents"], "a row's name finds its page");
  assert.deepEqual(searchSettings("connections"), ["hosting", "connectors", "slack", "account"], "a group's title finds its places");
  for (const term of ["Connected accounts", "Disconnect", "Connect an app", "Gmail", "Google Calendar", "Outlook", "Notion", "Linear"]) {
    assert.deepEqual(searchSettings(term), ["connectors"], term);
  }
  // The Slack app has its own page; a bot's Slack account stays on Connectors.
  assert.deepEqual(searchSettings("Slack"), ["connectors", "slack"]);
  assert.deepEqual(searchSettings("pilot"), ["slack"]);
  for (const term of ["sign out", "change password", "display name", "avatar", "delete account"]) assert.deepEqual(searchSettings(term), ["profile"], term);
  for (const term of ["Invite", "Pending invites", "Members", "Seats", "Commenter", "Revoke", "Your teams"]) {
    assert.deepEqual(searchSettings(term), ["account"], `Teams' people: ${term}`);
  }
  assert.deepEqual(searchSettings("licen"), ["licences", "about"], "the page, and About's own rows about the licence");
  assert.deepEqual(searchSettings("send feedback"), ["about"]);
  assert.deepEqual(searchSettings("export diagnostics"), ["about"]);
  assert.deepEqual(searchSettings("export your data"), ["general"]);
  assert.deepEqual(searchSettings("default agent"), ["agents"], "Agents' New requests group");
  assert.deepEqual(searchSettings("getting started"), ["general"]);
  for (const term of ["Theme", "Graphite", "High contrast", "Window zoom", "Code and terminal size", "Code and terminal font", "Play sounds",
    "An agent needs you", "Launch at login", "Notifications", "Engine", "Backup", "Markdown"]) {
    assert.ok(searchSettings(term).includes("general"), `a row of General: ${term}`);
  }
  assert.deepEqual(searchSettings("refresh"), ["agents"], "Agents' Installed list");
  assert.deepEqual(searchSettings("this month"), ["accounts"], "what each agent reported, on AI accounts");
  assert.deepEqual(searchSettings("nothing like this"), []);
});

test("the names a page lists today are found too: agents, projects, shortcuts", () => {
  assert.deepEqual(searchSettings("acme-web", { projects: ["acme-web", "acme-api"] }), ["projects"]);
  assert.deepEqual(searchSettings("codex", { agents: ["Claude Code", "Codex"] }), ["general", "agents"], "General has the search of its sessions");
  assert.deepEqual(searchSettings("gemini", { agents: ["Gemini CLI"], accounts: ["Gemini CLI"] }), ["agents", "accounts", "projects"], "AI accounts lists the agents too, and a project has its GEMINI.md");
  assert.deepEqual(searchSettings("palette", { shortcuts: ["Command palette"] }), ["shortcuts"]);
});

test("leaving Settings goes back to the view before it", () => {
  const requests = { r1: {} };
  assert.deepEqual(leaveSettings(null, requests), { kind: "new" });
  assert.deepEqual(leaveSettings({ kind: "thread", id: "r1", review: true }, requests), { kind: "thread", id: "r1" });
  assert.deepEqual(leaveSettings({ kind: "thread", id: "gone" }, requests), { kind: "new" }, "a removed request: New request");
  assert.deepEqual(leaveSettings({ kind: "usage" }, requests), { kind: "usage" });
  assert.deepEqual(leaveSettings({ kind: "bot", id: "b1" }, requests), { kind: "bot", id: "b1" });
  assert.deepEqual(leaveSettings({ kind: "settings", section: "agents" }, requests), { kind: "new" }, "never Settings itself");
  assert.deepEqual(leaveSettings({ kind: "hosting" }, requests), { kind: "new" });
});

test("an agent's month says only what it reported: its time and its cost, else nothing", () => {
  assert.equal(monthWords(undefined), null, "it didn't run here this month");
  assert.equal(monthWords({ activeMs: null, costUSD: null }), null, "it ran and reported nothing");
  assert.equal(monthWords({ activeMs: 41 * 60_000, costUSD: null }), "41 min");
  assert.equal(monthWords({ activeMs: 41 * 60_000, costUSD: 1.2 }), "41 min · $1.20 reported");
  assert.equal(monthWords({ activeMs: null, costUSD: 0.5 }), "$0.50 reported");
});
