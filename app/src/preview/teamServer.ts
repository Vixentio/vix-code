// Scripted answers for what the team's server keeps besides requests, for the preview in a browser:
//   ?preview=work&follow=1   Team work with a request followed and one muted (model/follow.ts)
//   ?preview=teamsetup&role=owner|editor   Settings, Team setup with a project's secrets (model/teamSecrets.ts); &secrets=none
//                        for none, &secrets=refused for a change the server refuses
//   ?preview=usage           Usage with a team's cost per merged pull request (model/teamCosts.ts); &costs=none for
//                        nothing merged, &costs=failed for a read that fails
//   ?preview=settings&section=account   What agents did, under the team's people (model/agentAudit.ts); &as=editor for a
//                        member's own steps, &audit=none for nothing recorded

import { previewTeamGoals } from "./teamGoals.ts";
import { previewRole } from "./teamMemory.ts";

const params = () => new URLSearchParams(globalThis.location?.search ?? "");

let secrets = [
  { name: "RESEND_TEST_KEY", keptBy: "editors", setByName: "Jun Lee", updatedAt: "2026-12-18T10:20:00Z", onComputers: false },
  { name: "STRIPE_TEST_KEY", keptBy: "approvers", setByName: "Ada Park", updatedAt: "2026-12-21T09:00:00Z", onComputers: true },
];
const secretsAnswer = () => ({ secrets: params().get("secrets") === "none" ? [] : secrets, canEdit: previewRole() === "owner" });

const day = 24 * 3_600_000;
const hours = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
const costsAnswer = (days: number) => {
  if (params().get("costs") === "failed") throw { reason: "offline" };
  if (params().get("costs") === "none") {
    return { costs: { days, milliPerUSD: 50_000, totals: { vixMilli: 0, merged: 0, mergedNoVix: 1, ownKeyRuns: 0, reverted: 0, otherVixMilli: 0 },
      previous: { vixMilli: 0, merged: 0 }, merges: [{ workTitle: "Rename the export button", work: null, number: 206, at: hours(30), reverted: false, onVix: false, agent: "codex", runs: 1 }] } };
  }
  return { costs: { days, milliPerUSD: 50_000, totals: { vixMilli: 412_600, merged: 5, mergedNoVix: 1, ownKeyRuns: 2, reverted: 1, otherVixMilli: 12_400 },
    previous: { vixMilli: 380_000, merged: 4 }, merges: [
      { work: "70000000-0000-4000-a000-0000000000c1", workTitle: "Show the plan’s price beside each seat", number: 214, at: hours(5), reverted: false, onVix: true, agent: "claude-code", vixMilli: 61_300, runs: 2 },
      { work: "70000000-0000-4000-a000-0000000000c2", workTitle: "Keep the filter when a table is sorted", number: 212, at: hours(29), reverted: false, onVix: true, agent: "codex", vixMilli: 38_900, runs: 1 },
      { work: "70000000-0000-4000-a000-0000000000c3", workTitle: "Rename the export button", number: 211, at: hours(52), reverted: false, onVix: false, agent: "codex", runs: 1 },
      { work: null, number: 208, at: hours(98), reverted: true, onVix: true, agent: "gemini", vixMilli: 90_100, runs: 3 },
      { work: "70000000-0000-4000-a000-0000000000c5", workTitle: "Retry a webhook that timed out", number: 205, at: new Date(Date.now() - 9 * day).toISOString(), reverted: false, onVix: true, agent: "claude-code", vixMilli: 104_000, runs: 4 },
      { work: "70000000-0000-4000-a000-0000000000c6", workTitle: "Trim the invoice’s address lines", number: 201, at: new Date(Date.now() - 12 * day).toISOString(), reverted: false, onVix: true, agent: "claude-code", vixMilli: 22_700, runs: 1 },
    ] } };
};

const request = (n: number) => `dddd0000-aaaa-4aaa-8aaa-00000000000${n}`;
const step = (seq: number, ago: number, actorName: string, agent: string | null, action: string, decision: string, more: Record<string, unknown> = {}) =>
  ({ seq, at: hours(ago), actorName, sessionOwnerName: null, subjectName: null, teamAgentName: null, agent, action, decision, command: null, source: "mac", work: null, ...more });
const auditAnswer = (body: Record<string, unknown>) => {
  const all = params().get("audit") === "none" ? [] : [
    step(90, 1, "Ada Park", "claude-code", "bash", "allowed", { command: "git", work: request(0) }),
    step(89, 1.2, "Ada Park", "claude-code", "bash", "denied", { command: "curl", work: request(0) }),
    step(88, 3, "Jun Ortiz", "codex", "edit", "asked", { work: request(1) }),
    step(87, 5, "Jun Ortiz", "codex", "publish", "allowed", { source: "cloud", work: request(1) }),
    step(86, 9, "Ada Park", null, "team_secret_set", "allowed", { source: "server" }),
    step(85, 26, "Maya Chen", "gemini", "connection_read", "allowed", { command: "search_docs", source: "mcp", teamAgentName: "Docs keeper" }),
    step(84, 30, "Ada Park", null, "group_member_added", "allowed", { source: "server", subjectName: "Jun Ortiz" }),
  ];
  const seen = all.filter((each) => (params().get("as") === "editor" ? each.actorName === "Ada Park" : true) && (!body.agent || each.agent === body.agent));
  if (body.before) return { rows: [step(60, 60, "Ada Park", "claude-code", "token_issued", "allowed", { work: request(0) })], next: null };
  return { rows: seen, next: seen.length && !body.agent ? 84 : null };
};

const levels = new Map<string, string>();

/** The answer to an action this file scripts, already narrowed as Rust narrows it; undefined for any other. */
export function previewTeamServer(action: string, body: Record<string, unknown>): unknown {
  if (action.startsWith("goal")) return previewTeamGoals(action, body);
  const work = String(body.work ?? "").toLowerCase();
  // The rows' ids end in their place in the list (preview.ts, `workList`): the second is followed, the fourth muted.
  const scripted = params().get("follow") === "1" ? { "1": "follow", "3": "mute" }[work.slice(-1)] : undefined;
  switch (action) {
    case "attentionInbox": return { items: [] };
    case "attentionRead": return { attention: { work, level: levels.get(work) ?? scripted ?? "default" } };
    case "attentionSet":
      levels.set(work, String(body.level));
      return { attention: { work, level: body.level } };
    case "agentAuditRead": return auditAnswer(body);
    case "costsRead": return costsAnswer(Number(body.days));
    case "teamSecrets": return secretsAnswer();
    case "teamSecretSet": case "teamSecretRemove":
      if (params().get("secrets") === "refused") throw { reason: "secret_set_by_owner" };
      secrets = secrets.filter((secret) => secret.name !== body.name);
      if (action === "teamSecretSet") {
        // The value is dropped here, as the server never answers it.
        secrets = [...secrets, { name: String(body.name), keptBy: "approvers", setByName: "Ada Park", updatedAt: new Date().toISOString(), onComputers: false }]
          .sort((a, b) => a.name.localeCompare(b.name));
      }
      return secretsAnswer();
    default: return undefined;
  }
}
