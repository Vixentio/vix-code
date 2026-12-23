// Development only: the Slack app, as Rust hands its reads on (src-tauri/src/slack.rs). Nothing here reaches Slack.
//   ?preview=settings&section=slack   Settings › Slack; Ada owns Acme and is an editor of Northwind (&as=editor: of both)
//     &slack=connected   (default) Acme's workspace is connected and its updates go to a channel; Northwind has none
//     &slack=told        the same, on a server that also says who connected it
//     &slack=paused      Acme's connection is paused
//     &slack=free        Ada's workspace is in the pilot and no team has it yet
//     &slack=elsewhere   it's connected to Beta Labs, which Ada owns too
//     &slack=outside     Ada's workspace isn't in the pilot
//     &slack=unlinked    Ada hasn't connected her Slack account
//     &slack=none        this Vixentio server has no Slack app
//     &slack=failed      Vixentio doesn't answer        &slack=loading   it hasn't answered yet
//   &from=slack          with ?preview=work (&open=…, or &live=1&page=needsyou): the export request came from Slack,
//                        asked by Mira, and so did the chart one, whose thread Rust can open
//   &result=…            with ?preview=work&open=published (or review): the request's result can go to Slack
//     &result=button     the button        &result=sent       Ada sent it before     &result=unsure   Slack didn't confirm
//     &result=thread     the message, to the thread it came from         &result=updates   to the team's updates channel
//     &result=leftout    its summary may name a file, so it isn't sent    &result=there     it's there already
//     &result=refused    Slack refuses the send                           &result=changed   the request changed meanwhile
import type { Store } from "../store.ts";

const ACME = "11111111-1111-4111-8111-111111111111";
const NORTHWIND = "11111111-1111-4111-8111-222222222222";
const BETA = "11111111-1111-4111-8111-333333333333";
const WORKSPACE = "T0ACME0001";
const workID = (i: number) => `dddd0000-aaaa-4aaa-8aaa-00000000000${i}`;

const params = () => new URLSearchParams(globalThis.location?.search ?? "");
const onPage = () => params().get("preview") === "settings" && params().get("section") === "slack";

function teamState(share: unknown) {
  const mode = params().get("slack") ?? "connected";
  if (mode === "failed") throw { reason: "server", message: "Vixentio couldn't answer." };
  if (mode === "loading") return new Promise(() => undefined);
  const linked = mode !== "unlinked";
  const held = mode === "connected" || mode === "told" || mode === "paused";
  const workspace = { workspace: WORKSPACE, canMove: mode === "elsewhere", ...(held ? { share: ACME, teamTitle: "Acme" }
    : mode === "elsewhere" ? { share: BETA, teamTitle: "Beta Labs" } : { share: null, teamTitle: null }) };
  if (mode === "none") return { slack: { configured: false } };
  return { slack: {
    identity: linked ? { workspace: WORKSPACE, domain: "acme" } : null,
    workspaces: linked && mode !== "outside" && mode !== "paused" ? [workspace] : [],
    connections: held && share === ACME
      ? [{ workspace: WORKSPACE, status: mode === "paused" ? "suspended" : "active", domain: null, connectedByName: mode === "told" ? "Ada Park" : null }] : [],
  } };
}

const PREVIEWED = ["thread", "updates", "leftout", "there", "refused", "changed"];
/** Opens the message by itself, and presses Send where that's the state: the pictures have no one to press. */
export async function openSlackResult(slack: Store["slack"], work: string): Promise<void> {
  const mode = params().get("result") ?? "";
  if (!PREVIEWED.includes(mode)) return;
  await slack.result(work);
  await slack.previewResult(work);
  if (mode === "refused" || mode === "changed") await slack.sendResult(work);
}

function result(action: unknown): unknown {
  const mode = params().get("result");
  if (!mode) throw { reason: "invalid_action", message: "Vixentio refused the request." };
  const last = (state: string) => ({ state, at: new Date(Date.now() - 4 * 60_000).toISOString(), byName: "Ada Park", place: "thread" });
  if (action === "resultRead") return { available: true, last: mode === "sent" || mode === "there" ? last("sent") : mode === "unsure" ? last("unsure") : null };
  if (action === "resultSend") {
    if (mode === "refused" || mode === "changed") throw { reason: `slack_result_${mode}`, message: "Vixentio refused the request." };
    return { last: last("sent") };
  }
  const summary = mode === "leftout" ? "" : "\nThe receipt and renewal emails name the plan, and the subject line does too.";
  return { preview: { id: workID(9), sent: mode === "there", leftOut: mode === "leftout" ? ["summary"] : [],
    place: mode === "updates" ? { kind: "updates", domain: null } : { kind: "thread", domain: "acme" },
    text: `Published: “Billing emails show the plan's name”${summary}\nPull request: https://github.com/acme/api/pull/128` } };
}

/** What `backend_call` answers for the Slack app's reads, or undefined for anything else. */
export function previewSlack(fn: unknown, body: Record<string, unknown>): unknown {
  if (fn === "slack-app" && String(body.action).startsWith("result")) return result(body.action);
  if (onPage()) {
    if (fn === "slack-app") return teamState(body.share);
    if (body.action === "teamNotifications") return { slack: body.share === ACME && (params().get("slack") ?? "connected") === "connected" };
    if (fn === "chat" && body.action === "teams") return { teams: [
      { share: ACME, title: "Acme", role: params().get("as") ?? "owner" }, { share: NORTHWIND, title: "Northwind", role: "editor" },
    ] };
  }
  const requests = params().get("from") === "slack"
    ? [{ work: workID(0), askedBy: "Jun Ortiz", thread: true }, { work: workID(2), askedBy: "Mira Patel", thread: false }] : [];
  if (body.action === "playbookList") return { slack: requests };
  if (body.action === "playbookRunRead") return { slack: requests.find((row) => row.work === body.work) ?? null };
  return undefined;
}

/** A Team work row's project, which the origins are read by. */
export const slackRowProject = (): Record<string, unknown> => (params().get("from") === "slack" ? { project: "22222222-2222-4222-8222-222222222222" } : {});
