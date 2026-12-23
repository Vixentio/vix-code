// The Slack app (`@Vixentio` in a workspace), as Settings › Slack and a request that came from Slack show it. It isn't
// a bot's connected Slack account (connectedAccounts.ts). Rust reads and narrows every answer (src-tauri/src/slack.rs):
// no token, Slack person, channel, thread or message text reaches the window. Connecting and changing happen on
// vixentio.ai. Pure, for the tests.

import type { WorkItem } from "./work.ts";

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (value: unknown): string | null => (typeof value === "string" && ID.test(value) ? value.toLowerCase() : null);
const line = (value: unknown, limit: number): string | null =>
  (typeof value === "string" ? [...value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()].slice(0, limit).join("") : "") || null;
const rows = (value: unknown, limit: number): Row[] => (Array.isArray(value) ? value.slice(0, limit).filter(isRow) : []);
const workspaceId = (value: unknown): string | null => (typeof value === "string" && /^T[A-Z0-9]{2,20}$/.test(value) ? value : null);
const domainOf = (value: unknown): string | null => (typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value) ? value : null);

// MARK: - A team's connection

export interface SlackState {
  /** False when this Vixentio server has no Slack app, which it says; an older one says nothing. */
  configured: boolean;
  /** The person's own Slack account, once connected. */
  identity: { workspace: string | null; domain: string | null } | null;
  /** Their workspace, when the pilot has it: the team it's connected to, if any. */
  workspaces: { workspace: string; share: string | null; teamTitle: string | null; canMove: boolean }[];
  /** The workspaces connected to the team that was asked about. */
  connections: { workspace: string; status: string; domain: string | null; connectedByName: string | null }[];
}

/** `slack-app` › `state`, as Rust hands it on. */
export function parseSlackState(answer: unknown): SlackState {
  const slack = isRow(answer) && isRow(answer.slack) ? answer.slack : {};
  const identity = isRow(slack.identity) ? slack.identity : null;
  return {
    configured: slack.configured !== false,
    identity: identity && { workspace: workspaceId(identity.workspace), domain: domainOf(identity.domain) },
    workspaces: rows(slack.workspaces, 10).flatMap((row) => {
      const workspace = workspaceId(row.workspace);
      return workspace ? [{ workspace, share: idOf(row.share), teamTitle: line(row.teamTitle, 200), canMove: row.canMove === true }] : [];
    }),
    connections: rows(slack.connections, 10).flatMap((row) => {
      const workspace = workspaceId(row.workspace);
      return workspace ? [{ workspace, status: String(row.status), domain: domainOf(row.domain), connectedByName: line(row.connectedByName, 100) }] : [];
    }),
  };
}

/** `teamNotifications`: whether the team's work updates go to a Slack channel. */
export const parseWorkUpdates = (answer: unknown): boolean => isRow(answer) && answer.slack === true;

// MARK: - Words

/** Where the Slack app stands today, said to every team beside “Pilot”. */
export const PILOT_NOTE = "One Slack workspace for now. Ask for yours at support@vixentio.ai.";
const OWNER_CHANGES = "The team’s owner changes this.";

export type SlackAction = "Connect" | "Manage";
export interface SlackRow {
  word: "Connected" | "Paused" | "Not connected";
  tone: "review" | "waiting" | "draft";
  /** `acme.slack.com`, or the workspace's id when Vixentio doesn't say its address. */
  workspace: string | null;
  detail: string;
  /** What the button says; it opens the team's page on vixentio.ai. Null where there's nothing the person can do. */
  action: SlackAction | null;
}

const address = (domain: string | null | undefined, workspace: string | null) => (domain ? `${domain}.slack.com` : workspace);

/** A team's Slack app: connected (where, and by whom when the server says), paused, or not connected and why. */
export function slackRow(state: SlackState, owner: boolean): SlackRow {
  const { identity } = state;
  const connection = state.connections.find((row) => row.status === "active") ?? state.connections[0];
  if (connection) {
    const mine = identity?.workspace === connection.workspace ? identity.domain : null;
    const active = connection.status === "active";
    const by = connection.connectedByName ? `Connected by ${connection.connectedByName}.` : "Mention @Vixentio there to ask.";
    return {
      word: active ? "Connected" : "Paused", tone: active ? "review" : "waiting", workspace: address(connection.domain ?? mine, connection.workspace),
      detail: [...(active ? [] : ["@Vixentio takes no requests there while it’s paused."]), by, ...(owner ? [] : [OWNER_CHANGES])].join(" "),
      action: owner ? "Manage" : null,
    };
  }
  const no = (detail: string, action: SlackAction | null = null): SlackRow =>
    ({ word: "Not connected", tone: "draft", workspace: null, detail, action: owner ? action : null });
  if (!state.configured) return no("This Vixentio server has no Slack app.");
  if (!owner) return no("The team’s owner connects a workspace on vixentio.ai.");
  if (!identity) return no("Connect your Slack account above, then the workspace.");
  const where = address(identity.domain, identity.workspace) ?? "Your workspace";
  const workspace = state.workspaces.find((row) => row.workspace === identity.workspace) ?? state.workspaces[0];
  if (!workspace) return no(`${where} isn’t in the pilot, so it can’t be connected yet.`);
  if (!workspace.share) return no(`${where} is ready to connect to this team.`, "Connect");
  return no(`${where} is connected to ${workspace.teamTitle ?? "another team"}.${workspace.canMove ? " You can move it to this team on vixentio.ai." : ""}`,
    workspace.canMove ? "Manage" : null);
}

/** The person's own Slack account: how Vixentio knows who's asking. */
export function slackAccountRow({ identity, configured }: SlackState): { word: "Connected" | "Not connected"; workspace: string | null; action: SlackAction | null } {
  return identity ? { word: "Connected", workspace: address(identity.domain, identity.workspace), action: "Manage" }
    : { word: "Not connected", workspace: null, action: configured ? "Connect" : null };
}

/** A team's work updates in a channel: on or off, and where that's chosen. */
export function updatesRow(on: boolean, owner: boolean): { word: "On" | "Off"; detail: string; action: SlackAction | null } {
  const what = on ? "They go to one Slack channel." : "No Slack channel gets them.";
  return { word: on ? "On" : "Off", detail: owner ? what : `${what} ${OWNER_CHANGES}`, action: owner ? (on ? "Manage" : "Connect") : null };
}

// MARK: - A request that came from Slack

export interface SlackOrigin {
  work: string;
  /** The Vixentio name of the person who asked; null when the server doesn't say. */
  askedBy: string | null;
  /** Whether Rust can open the thread (it checked its parts). */
  thread: boolean;
}

/** What's known of each request: from Slack, or null for not (or not found yet). */
export type SlackOrigins = Record<string, SlackOrigin | null>;

function origin(row: unknown): SlackOrigin | null {
  const work = isRow(row) ? idOf(row.work) : null;
  return work && isRow(row) ? { work, askedBy: line(row.askedBy, 100), thread: row.thread === true } : null;
}

export const parseOrigins = (answer: unknown): SlackOrigin[] => rows(isRow(answer) ? answer.slack : null, 50).flatMap((row) => origin(row) ?? []);
export const parseOrigin = (answer: unknown): SlackOrigin | null => (isRow(answer) ? origin(answer.slack) : null);

/** A request's origin, by the work's id in any case. */
export const originOf = (origins: SlackOrigins, work: string | null | undefined): SlackOrigin | null => (work ? origins[work.toLowerCase()] ?? null : null);

export const originLabel = ({ askedBy }: SlackOrigin): string => (askedBy ? `From Slack, asked by ${askedBy}` : "From Slack");
/** What words from Slack are to an agent, said on the request. */
export const ORIGIN_NOTE = "What Slack says is context for the agent, never permission.";

// MARK: - A finished request's result, sent to Slack

/** One send: how it went, when, by whom, and to the request's thread or the team's updates channel. */
export interface SlackSent { state: "sending" | "sent" | "unsure"; at: string | null; byName: string | null; place: "thread" | "updates" }
/** The exact message the server wrote and where it goes. Sending names its id and nothing else. */
export interface SlackPreview {
  id: string;
  text: string;
  /** Parts not sent because they may name a file, code, an address or a secret. */
  leftOut: ("title" | "summary")[];
  place: { kind: "thread" | "updates"; domain: string | null };
  /** This very message is there already. */
  sent: boolean;
}
/** A request's result as its page shows it. */
export interface SlackResult { available: boolean; last: SlackSent | null; preview: SlackPreview | null; busy: "preview" | "send" | null; failure: string | null }

/** The states whose result can be sent. */
export const hasResult = (state: string): boolean => ["needs_review", "accepted", "delivered", "failed"].includes(state);

function sentOf(value: unknown): SlackSent | null {
  if (!isRow(value)) return null;
  const { state, place } = value;
  if ((state !== "sending" && state !== "sent" && state !== "unsure") || (place !== "thread" && place !== "updates")) return null;
  return { state, place, at: line(value.at, 40), byName: line(value.byName, 100) };
}

export const parseResult = (answer: unknown): Pick<SlackResult, "available" | "last"> =>
  isRow(answer) ? { available: answer.available === true, last: sentOf(answer.last) } : { available: false, last: null };

/** The preview, or null when any of it isn't as it should be: a message is shown exactly or not at all. */
export function parsePreview(answer: unknown): SlackPreview | null {
  const row = isRow(answer) && isRow(answer.preview) ? answer.preview : null;
  const id = idOf(row?.id);
  const place = isRow(row?.place) ? row.place : null;
  if (!row || !id || typeof row.text !== "string" || !row.text.trim() || (place?.kind !== "thread" && place?.kind !== "updates")) return null;
  return {
    id, text: row.text, sent: row.sent === true, place: { kind: place.kind, domain: domainOf(place.domain) },
    leftOut: (["title", "summary"] as const).filter((part) => Array.isArray(row.leftOut) && row.leftOut.includes(part)),
  };
}

/** Where the message goes, for the person about to send it. */
export const placeWords = ({ kind, domain }: SlackPreview["place"]): string => (kind === "updates" ? "Goes to the Slack channel that gets the team’s work updates"
  : `Goes to the Slack thread this request came from${domain ? `, in ${domain}.slack.com` : ""}`);

export function leftOutWords(parts: SlackPreview["leftOut"]): string | null {
  if (!parts.length) return null;
  return `The ${parts.join(" and ")} ${parts.length > 1 ? "aren’t" : "isn’t"} sent: ${parts.length > 1 ? "they" : "it"} may name a file, code, an address or a secret.`;
}

/** The last send, said on the request. */
export function sentWords({ state, byName, place }: SlackSent): string {
  const where = place === "thread" ? "the request’s Slack thread" : "the team’s updates channel in Slack";
  if (state === "sent") return `${byName ?? "Someone"} sent the result to ${where}`;
  if (state === "sending") return `The result is on its way to ${where}`;
  return `Slack didn’t confirm the result sent to ${where}. Look there before you tell anyone again.`;
}

/** Refusals after which the preview is worth nothing: the page asks for a new one, which the person reads again. */
export const staleResult = (reason: unknown): boolean =>
  reason === "slack_result_changed" || reason === "slack_result_preview_expired" || reason === "slack_result_preview_not_found";

/** Why a result wasn't sent, for the words only these actions answer; null for any other. */
export function resultWords(reason: unknown): string | null {
  switch (reason) {
    case "slack_result_refused": return "Slack didn’t take the message. Nothing was posted.";
    case "slack_result_not_finished": return "This request has no result to send any more.";
    case "slack_result_restricted": return "Only some of the team can see this request, so its result isn’t sent to a channel.";
    case "slack_result_no_channel": return "This team has no Slack channel to send it to any more.";
    case "slack_results_unavailable": return "Sending results to Slack is turned off right now.";
    default: return null;
  }
}

/** The most projects one pass reads. */
const MOST_PROJECTS = 10;

/** The projects whose newest Slack requests to read: those with a listed request nobody has asked about yet. */
export function needsOrigin(items: readonly WorkItem[], asked: ReadonlySet<string>): { share: string; project: string; works: string[] }[] {
  const found = new Map<string, { share: string; project: string; works: string[] }>();
  for (const item of items) {
    const [work, share, project] = [idOf(item.id), idOf(item.share), idOf(item.project)];
    if (!work || !share || !project || asked.has(work)) continue;
    const key = `${share}:${project}`;
    const entry = found.get(key);
    if (entry) entry.works.push(work);
    else if (found.size < MOST_PROJECTS) found.set(key, { share, project, works: [work] });
  }
  return [...found.values()];
}

/** A request's id as `playbookRunRead` takes it, or null for a row that isn't on the server. */
export const workId = idOf;
