// What a new terminal tab can run (gaps 2.4 and 8.4): the shell, an agent's own terminal program, or a command the
// person writes. Pure. The core owns the programs: the webview names an agent by its id (terminal_launch.rs maps it
// to a fixed program) and sends a command as the words the person wrote, never a string a shell would read.

import { agentName, type AgentInfo } from "../model/agents.ts";
import type { Launch } from "./sessions.ts";
import { DEFAULT_PROFILE, profileName, type AgentProfiles } from "../model/laneOptions.ts";

/** The agents terminal_launch.rs can start, in its order (tests/terminal.test.ts checks the two lists match). */
export const TERMINAL_AGENTS: readonly string[] = [
  "claudeCode", "codex", "gemini", "opencode", "qwenCode", "aider", "goose", "amp", "copilot", "kiro", "crush",
  "cursor", "hermes", "kimiCode", "devin", "pi", "kilo", "cline", "droid", "grokBuild", "mistralVibe", "junie",
  "auggie", "antigravity", "openHands", "miniMaxCode", "gitlabDuo", "qoder", "poolside", "museCode", "codeBuddy",
  "dirac", "openClaw",
];

export interface TerminalPreset {
  id: string;
  label: string;
  launch: Launch;
  /** The agent's id, for its mark; null for the shell. */
  agent: string | null;
}

/** The shell, then each agent the engine reports installed that has a terminal program, in the engine's order. */
export function terminalPresets(agents: readonly AgentInfo[] | null): TerminalPreset[] {
  const shell: TerminalPreset = { id: "shell", label: "Shell", launch: { kind: "shell" }, agent: null };
  const installed = (agents ?? []).filter((agent) => agent.installed && TERMINAL_AGENTS.includes(agent.kind));
  return [shell, ...installed.map((agent) => ({
    id: `agent:${agent.kind}`, label: agentName(agent.kind, agents), launch: { kind: "agent", agent: agent.kind } as const, agent: agent.kind,
  }))];
}

/** An agent whose one sign-in here holds several, one for each provider: signing in to it again adds the next. */
const HOLDS_SEVERAL = "opencode";

/** Whether the core can open this agent's own sign-in in another folder: one it knows how, or one the person added. */
export function signsInHere(kind: string, agents: readonly AgentInfo[] | null): boolean {
  const info = agents?.find((agent) => agent.kind === kind && agent.installed);
  return !!info && (SIGN_IN_AGENTS.includes(kind) || !!info.command);
}

/** The person's sign-ins that aren't signed in yet, for an installed agent: each opens the agent's own sign-in in the
 *  engine's folder for it (terminal_launch.rs `SIGN_INS`); the core makes the command, never the webview. A company's
 *  cloud has none: the person signs in with their own `aws` or `gcloud`. */
export function signInPresets(profiles: readonly AgentProfiles[] | null, agents: readonly AgentInfo[] | null): TerminalPreset[] {
  return (profiles ?? []).flatMap((entry) => {
    if (!signsInHere(entry.agent, agents)) return [];
    return entry.profiles.filter((profile) => profile.id !== DEFAULT_PROFILE && (!profile.signedIn || entry.agent === HOLDS_SEVERAL) && !profile.provider).map((profile) => ({
      id: `signIn:${entry.agent}:${profile.id}`, label: `Sign in to ${agentName(entry.agent, agents)} · ${profileName(profile)}`,
      launch: { kind: "signIn", agent: entry.agent, profile: profile.id } as const, agent: entry.agent,
    }));
  });
}

/** The person's own sign-out of one they added: Claude Code keeps it in the Keychain, so removing the sign-in from Vix
 *  Code leaves it there. Never their usual one. */
export function signOutPresets(profiles: readonly AgentProfiles[] | null, agents: readonly AgentInfo[] | null): TerminalPreset[] {
  return (profiles ?? []).flatMap((entry) => {
    if (!SIGN_OUT_AGENTS.includes(entry.agent) || !agents?.some((agent) => agent.kind === entry.agent && agent.installed)) return [];
    return entry.profiles.filter((profile) => profile.id !== DEFAULT_PROFILE && profile.signedIn && !profile.provider).map((profile) => ({
      id: `signOut:${entry.agent}:${profile.id}`, label: `Sign out of ${agentName(entry.agent, agents)} · ${profileName(profile)}`,
      launch: { kind: "signOut", agent: entry.agent, profile: profile.id } as const, agent: entry.agent,
    }));
  });
}

/** The agents terminal_launch.rs can sign in to another folder (its `SIGN_INS`), besides the ones the person added. */
export const SIGN_IN_AGENTS: readonly string[] = [
  "claudeCode", "codex", "gemini", "opencode", "qwenCode", "kimiCode", "pi", "hermes", "glm", "dirac", "cline", "miniMaxCode",
  "devin", "cursor", "copilot", "goose", "amp", "kiro", "droid", "auggie", "mistralVibe", "junie", "grokBuild",
  "gitlabDuo", "antigravity", "qoder", "poolside", "openHands", "museCode", "codeBuddy", "autohand", "bob",
  "cortexCode", "corust", "crow", "dimCode", "fastAgent", "harn", "kimchi", "minionCode", "nova", "sigit", "stakpak",
  "vtCode", "kilo",
];
/** The agents it can sign out of a folder (its `SIGN_OUTS`). */
export const SIGN_OUT_AGENTS: readonly string[] = ["claudeCode"];

/** A custom command's bounds, as the core checks them. */
export const MAX_WORDS = 32;
export const MAX_WORD = 1024;
export const MAX_COMMAND = 4096;

/** Words a shell would treat as pipes, lists or redirects: here they'd reach the program as plain words. */
const OPERATORS = new Set(["|", "||", "&", "&&", ";", ">", ">>", "<", "<<", "2>", "2>&1", "&>"]);

/**
 * The words of a command as the person wrote it: split at spaces, with '…' and "…" keeping spaces in a word and a
 * backslash keeping the next character. Nothing is expanded. A pipe, a redirect or a list is refused with a sentence
 * rather than passed on as a word.
 */
export function splitCommand(text: string): { argv: string[] } | { error: string } {
  if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(text)) return { error: "A command is one line of plain text." };
  const argv: string[] = [];
  let word = "";
  let inWord = false;
  let plain = true;
  let quote: "'" | '"' | null = null;
  const finish = () => {
    if (!inWord) return null;
    if (plain && OPERATORS.has(word)) return "Pipes, redirects and lists run in a shell tab.";
    argv.push(word);
    word = "";
    inWord = false;
    plain = true;
    return null;
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && (text[index + 1] === '"' || text[index + 1] === "\\")) word += text[++index];
      else word += char;
      continue;
    }
    if (char === " " || char === "\t") {
      const problem = finish();
      if (problem) return { error: problem };
      continue;
    }
    inWord = true;
    if (char === "'" || char === '"') {
      quote = char;
      plain = false;
    } else if (char === "\\" && index + 1 < text.length) {
      word += text[++index];
      plain = false;
    } else {
      word += char;
    }
  }
  if (quote) return { error: "A quote isn't closed." };
  const problem = finish();
  if (problem) return { error: problem };
  if (!argv.length || !argv[0]!.trim()) return { error: "Write the command to run." };
  if (argv[0]!.startsWith("-")) return { error: "Start with the program to run." };
  if (argv.length > MAX_WORDS || argv.some((item) => item.length > MAX_WORD) || argv.join("").length > MAX_COMMAND) {
    return { error: "That command is too long." };
  }
  return { argv };
}
