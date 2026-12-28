// Settings › General › Export your data: everything Vix Code keeps on this computer that a person wrote or an agent said,
// as files anyone can read without Vix Code. Pure: the store reads each lane's older items and hands the texts to Rust,
// which picks the place and takes out what looks like a password or key (src-tauri/src/export_all.rs).

import type { SavedCommand } from "../terminal/savedCommands.ts";
import { agentVoice } from "./agents.ts";
import { routedBy, writerOf } from "./laneMessages.ts";
import type { Goal } from "./goals.ts";
import type { Lesson } from "./lessons.ts";
import type { LocalBot } from "./localBots.ts";
import type { AgentPreset } from "./presets.ts";
import { laneAgent, summariseRequest, wordsOf, type Request } from "./request.ts";
import type { ChatItem } from "./thread.ts";
import { siteOf } from "./pushOnly.ts";

export interface ExportFile { name: string; text: string }
/** Each lane's items by thread id, the ones only on disk included; null: they couldn't be read. */
export type LaneItems = Readonly<Record<string, readonly ChatItem[] | null>>;

const when = (at: number) => new Date(at).toISOString();
const line = (text: string) => text.replace(/\s+/gu, " ").trim();
/** `add-a-logout-button`, as Rust allows in a name; "request" when nothing plain is left. */
const slug = (text: string) =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").replace(/ı/gu, "i").toLowerCase().replace(/[^a-z0-9]+/gu, "-").slice(0, 48).replace(/^-+|-+$/gu, "") || "request";

export const requestFile = (request: Request, index: number) => `requests/${String(index + 1).padStart(4, "0")}-${slug(request.title)}.md`;

function itemText(item: ChatItem, voice: string): string | null {
  switch (item.kind) {
    case "you": return `**${item.from === "coordinator" ? "Coordinator" : item.from === "app" || routedBy(item.from) ? "Vix Code" : writerOf(item.from) ? `${writerOf(item.from)}, another agent` : "You"}:** ${item.text.trim()}`
      + (item.attachments?.length ? `\n\n(Attached: ${item.attachments.map((one) => one.name).join(", ")})` : "");
    case "agent": return `**${voice}:** ${item.text.trim()}`;
    case "tool": return `- ${line(item.summary)}${item.allowed === false ? " (not allowed)" : item.succeeded === false ? " (failed)" : ""}`;
    case "question": return `- Asked: ${line(item.summary)}`;
    case "notice": return `- ${item.tone === "failed" ? "Failed: " : ""}${line(item.text)}`;
    case "turn": return `*Turn ${item.number} ended.*`;
  }
}

/** Steps stay together as one list; everything else has a blank line around it. */
function conversation(items: readonly ChatItem[], voice: string): string {
  let out = "";
  let list = false;
  for (const item of items) {
    const text = itemText(item, voice);
    if (!text) continue;
    const step = text.startsWith("- ");
    out += (out ? (list && step ? "\n" : "\n\n") : "") + text;
    list = step;
  }
  return out;
}

export function requestText(request: Request, items: LaneItems): string {
  const pull = request.publication?.pullRequest, pushed = request.publication?.pushed;
  const parts = [
    `# ${line(request.title) || "Request"}`,
    [
      `- Project: ${line(request.projectName)}`,
      `- Started: ${when(request.createdAt)}`,
      `- Last change: ${when(request.updatedAt)}`,
      `- State: ${summariseRequest(request).state.word}`,
      ...(pull ? [`- Pull request: ${pull.url}`] : []),
      ...(pushed ? [`- Branch pushed to ${siteOf(pushed)}: ${pushed.branch}`] : []),
    ].join("\n"),
    `## What was asked\n\n${wordsOf(request).trim()}`,
    ...(request.notes?.trim() ? [`## Your notes\n\n${request.notes.trim()}`] : []),
  ];
  for (const lane of request.lanes) {
    const voice = agentVoice(laneAgent(lane));
    const read = items[lane.threadId];
    const kept = read === undefined ? lane.thread?.items ?? [] : read;
    const body = kept === null ? "The earlier messages couldn’t be read from this computer.\n\n" + conversation(lane.thread?.items ?? [], voice)
      : conversation(kept, voice) || "Nothing was said.";
    parts.push(`## ${line(lane.name) || voice} (${voice})\n\n${body.trim()}`);
  }
  return parts.join("\n\n") + "\n";
}

export interface ExportSource {
  at: number;
  requests: readonly Request[];
  goals: readonly Goal[];
  /** null: the engine didn't list them. */
  bots: readonly LocalBot[] | null;
  lessons: readonly Lesson[];
  commands: readonly SavedCommand[];
  presets: readonly AgentPreset[];
}

/** Everything but the requests' own files. */
export function exportIndex(source: ExportSource): ExportFile[] {
  const json = (value: unknown) => JSON.stringify(value);
  const files: ExportFile[] = [
    { name: "requests.json", text: json(source.requests.map((request, index) => ({
      file: requestFile(request, index), id: request.id, title: request.title, project: request.projectName, startedAt: when(request.createdAt),
      changedAt: when(request.updatedAt), state: summariseRequest(request).state.word, pullRequest: request.publication?.pullRequest?.url ?? null,
      agents: request.lanes.map((lane) => ({ name: lane.name, agent: laneAgent(lane) })),
    }))) },
    { name: "goals.json", text: json(source.goals) },
    { name: "bots.json", text: json((source.bots ?? []).map(({ id, name, purpose, instructions, project, sources, schedule, quiet, dailyCap, enabled }) =>
      ({ id, name, purpose, instructions, project: project?.name ?? null, sources: sources.map(({ kind, name: label, toolkit }) => ({ kind, name: label, toolkit })), schedule, quiet, dailyCap, enabled }))) },
    { name: "lessons.json", text: json(source.lessons.map(({ id, text, at, request }) => ({ id, text, keptAt: when(at), request }))) },
    { name: "commands.json", text: json(source.commands) },
    { name: "presets.json", text: json(source.presets) },
  ];
  files.push({ name: "readme.md", text: [
    "# Your Vix Code data",
    `Made on ${when(source.at)} from this computer.`,
    [
      `- \`requests/\`: ${source.requests.length} requests, each with what was asked, your notes and the whole conversation.`,
      "- `requests.json`: a list of them.",
      "- `goals.json`: your goals, with their tasks and notes.",
      source.bots ? "- `bots.json`: your bots and what they’re told to do." : "- `bots.json`: empty, because the engine wasn’t there to list your bots. Export again once it’s ready.",
      "- `lessons.json`: what you kept for your projects from finished requests.",
      "- `commands.json`: your saved terminal commands.",
      "- `presets.json`: your agent presets.",
    ].join("\n"),
    "What looked like a password or key was replaced with `[redacted]`. Read the files before you share them: they can hold code, file names and anything you or an agent wrote.",
    "Not here: your code (it’s in your projects and their branches), pictures and files you attached, what your bots wrote, terminals, browser data, sign-ins, variables and connected accounts, and what your team keeps on the web.",
  ].join("\n\n") + "\n" });
  return files;
}
