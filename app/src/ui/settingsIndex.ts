import { ACCOUNT_WORDS, TOOLKITS } from "../model/connectedAccounts.ts";
import { BUTTON_ASKS } from "../model/buttonAsks.ts";
import { THIS_HOST } from "../model/words.ts";
import type { SettingsPlace } from "./settingsNav.ts";

// The settings themselves, as the search lists them: each page's groups and rows by the names the pages show, with the
// other words a person may type for one. A page isn't rendered to be searched, so the names are written here once more;
// tests/settingsIndex.test.ts reads the pages' source and fails when one shows a name that isn't here, or this list
// has one no page shows. Pure.

/** A row's name, alone or with the other words that find it. */
export type SettingName = string | readonly [name: string, ...words: string[]];

export interface SettingsIndexGroup {
  /** The group's heading. The search finds it too, and opens it when a row in it isn't on the page right now. */
  group: SettingName;
  rows: readonly SettingName[];
}

export const nameOf = (setting: SettingName): string => (typeof setting === "string" ? setting : setting[0]);
export const wordsOf = (setting: SettingName): readonly string[] => (typeof setting === "string" ? [setting] : setting);

/** What a project's Set up holds, folded until it's opened. */
export const PROJECT_SETUP = ["Default preset", "Folders agents get", "Instruction files"] as const;

export const SETTINGS_INDEX: Partial<Record<SettingsPlace, readonly SettingsIndexGroup[]>> = {
  general: [
    { group: "Updates", rows: [] },
    { group: "Appearance", rows: [
      ["Theme", "Light", "Dark", "Paper", "Graphite", "Warm dark", "High contrast", "Match system"], ["Window zoom", "Text size", "Scale"],
      ["Code and terminal font", "Typeface", "Mono"], "Code and terminal size",
    ] },
    { group: "Sounds", rows: ["Play sounds", "An agent needs you", "Finished"] },
    { group: "Session search", rows: [["Search Claude Code and Codex sessions", "Transcripts", "History"], "Agents can search them", ["Index", "Delete the index"]] },
    { group: "App", rows: [["Launch at login", "Start at login"], "Show Getting started", "Notifications", "Engine", "Keyboard shortcuts", ["Export your data", "Backup", "Markdown"]] },
    { group: "App", rows: [["Launch at login", "Start at login"], ["Setup", "Onboarding"], "Show Getting started", "Notifications", "Engine", "Keyboard shortcuts", ["Export your data", "Backup", "Markdown"]] },
  ],
  agents: [
    { group: "New requests", rows: ["Default agent", ["Permissions", "Never ask", "Run without asking", "Auto"]] },
    { group: "New requests", rows: ["Default agent", ["Default model", "Effort"], ["Permissions", "Never ask", "Run without asking", "Auto"]] },
    { group: "Team requests", rows: [["Learn from finished requests", "Memory", "Claude limit"]] },
    { group: ["Agent presets", "New preset"], rows: [] },
    { group: ["What buttons ask for", "Prompts"], rows: ["Wording for the agent", ...BUTTON_ASKS.map((ask) => ask.label)] },
    { group: "Agent updates", rows: [["Keep agents up to date", "Automatic updates", "Auto-update", "Version", "Check now", "Newest"]] },
    { group: "Installed", rows: [["What a sandboxed agent can do", "Sandbox", "Asks first", "Internet"]] },
    { group: "Not installed", rows: [] },
    { group: "All agents", rows: [] },
    { group: ["Add an agent", "Agent Client Protocol"], rows: [] },
  ],
  accounts: [
    { group: ["Sign-ins", "OpenRouter", "Gateway", "Token", "Agents"], rows: [] },
    { group: ["Usage limits", "Weekly", "5-hour", "Reset"], rows: [] },
    { group: "Usage", rows: ["Usage by request"] },
  ],
  hosting: [
    { group: THIS_HOST.name, rows: [`Host ${THIS_HOST.inSentence}`, ["Keep awake with the lid closed", "Sleep"], "Offer to move running agents before sleep"] },
    { group: ["Team projects without a folder here", "Clone", "Repository moved"], rows: [] },
    { group: ["Your computers", "What each computer is good for", "has the iOS simulator", "always on"], rows: [] },
    { group: "Team settings", rows: ["Team", "Who may ask", "Teammates now"] },
    { group: "Rules", rows: ["Accept requests", ["Agent", "Model"], "Allowed modes", `Limit hours on ${THIS_HOST.inSentence}`, "Agents at once"] },
  ],
  connectors: [
    { group: [ACCOUNT_WORDS.heading, ACCOUNT_WORDS.disconnect, "Connect an app", "Bots", "Composio"], rows: TOOLKITS.map((app) => app.name) },
  ],
  slack: [
    // A team's own group has the team's name.
    { group: "You", rows: ["Your Slack account", "Slack app", "Work updates"] },
    { group: ["How requests start and report", "Pilot"], rows: [["Which project", "Playbook"], ["Where results go", "Channel", "Thread"], "What Slack may do"] },
  ],
  profile: [
    { group: "You", rows: [["Picture", "Avatar", "Photo", "Profile picture"], ["Name", "Display name"]] },
    { group: "Password", rows: [["Change password", "New password"]] },
    { group: "Vixentio account", rows: [["Signed in", "Sign out", "Email"], ["Delete account", "Close account"], ["Not signed in", "Sign in"]] },
  ],
  account: [
    { group: ["Invitations", "Join", "Decline"], rows: [] },
    { group: "Your teams", rows: [] },
    { group: ["Members", "Role", "Editor", "Commenter", "Viewer", "Seats", "Remove"], rows: [] },
    { group: ["Pending invites", "Revoke"], rows: [] },
    { group: "Invite", rows: [] },
    { group: ["What agents did", "Audit"], rows: [] },
  ],
  projects: [
    { group: ["Project folders", "New project", "Add project folder", "Clone", "Remove", "New requests", "New group"], rows: ["Default preset", ["Folders agents get", "Big repository"], ["Instruction files", "Instructions", "CLAUDE.md", "AGENTS.md", "GEMINI.md"]] },
    { group: ["Removed projects", "Permanently Remove Project Data", "Delete data"], rows: [] },
    { group: ["What happened to agents’ results", "Best agent", "Kept", "Sent back"], rows: [] },
    { group: ["Your variables", "Environment variables", ".env", "1Password", "AWS Secrets Manager"], rows: ["Agents can read them", ["From your login shell", "direnv"]] },
    { group: ["Lessons", "Corrections"], rows: [] },
  ],
  workspaces: [
    { group: ["Archived requests", "Restore", "Free disk now", "Show patch"], rows: [] },
    { group: ["Disk", "Clean up"], rows: [] },
    { group: "Teardown", rows: [] },
    { group: "Archive", rows: ["Keep archived copies", "Archive after merge"] },
    { group: ["Shared dependencies", "Share node_modules"], rows: [] },
  ],
  team: [
    { group: "Standing instructions", rows: [] },
    { group: "Prompts", rows: [] },
    { group: ["Open proposals", "Propose", "Accept", "Decline", "Withdraw"], rows: [] },
    { group: ["Environment variables", "Team variables", "NODE_ENV", "Dev server"], rows: [] },
    { group: ["Secrets", "Team secrets"], rows: [] },
    { group: ["Cloud environment", "Template", "Reset to default"], rows: ["Install steps", "Expected variable names", "Services", "Idle sleep"] },
  ],
  about: [
    { group: "Vix Code", rows: ["Version", ["Licence", "AGPL"], "Open-source licences"] },
    { group: "Support", rows: [["Send feedback", "GitHub"], ["Export diagnostics", "Report"]] },
  ],
};
