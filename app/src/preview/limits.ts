// The agents' own usage limits in the preview (engine `agentLimitsV1`, model/limits.ts):
//   &limits=reported   Claude Code's 5-hour and weekly windows, Codex's two windows (settings&section=accounts, and the
//                      status bar on any scenario)
//   &limits=allowed    Claude Code at 100 % of its 5-hour window and still allowed (runs go on)
//   &limits=near       Claude Code's weekly window near its limit (the warning colour)
//   &limits=reached    Claude Code refused at its 5-hour limit, without a share (only its status and reset)
//   &limits=signins    Claude Code's usual sign-in read two hours ago, then (Read again) its Work sign-in: a group each in
//                      the panel; Codex with a plan and credits (today's engine sends neither); six agents in all
//   &limits=older      an engine before agentLimitsV1;  &limits=failed  the engine didn't answer
// Without it, every agent reads Not reported, so the other scenarios look as they did.

import { WORK } from "./agentsRuntime.ts";

const H = 3_600_000;
/** The second sign-in of preview/agentsRuntime.ts. */
let signInsRead = 0;

export function previewLimits(word: string | null, now: number): unknown {
  if (word === "failed") throw { reason: "engineUnavailable", message: "The engine isn't running." };
  const seen = now - 4 * 60_000;
  const claude = word === "reported" ? [
    { id: "five_hour", minutes: 300, usedPercent: 41, status: "allowed", resetsAt: now + 2 * H + 20 * 60_000, observedAt: seen },
    { id: "seven_day", minutes: 10080, usedPercent: 23, status: "allowed", resetsAt: now + 74 * H, observedAt: seen },
  ] : word === "allowed" ? [
    { id: "five_hour", minutes: 300, usedPercent: 100, status: "allowed", resetsAt: now + H, observedAt: seen },
  ] : word === "near" ? [
    { id: "five_hour", minutes: 300, usedPercent: 52, status: "allowed", resetsAt: now + H, observedAt: seen },
    { id: "seven_day", minutes: 10080, usedPercent: 86, status: "allowed_warning", resetsAt: now + 30 * H, observedAt: seen },
    { id: "seven_day_opus", minutes: 10080, usedPercent: 64, status: "allowed", resetsAt: now + 30 * H, observedAt: seen },
  ] : word === "reached" ? [
    { id: "five_hour", minutes: 300, status: "rejected", resetsAt: now + 95 * 60_000, observedAt: seen },
  ] : [];
  if (word === "signins") return signIns(now, signInsRead++ > 0);
  const codex = word === "reported" || word === "near" ? [
    { id: "default:primary:300m", minutes: 300, usedPercent: 12, resetsAt: now + 3 * H, observedAt: now },
    { id: "default:secondary:10080m", minutes: 10080, usedPercent: 37, resetsAt: now + 100 * H, observedAt: now },
  ] : [];
  return {
    agents: [
      { agent: "claudeCode", state: claude.length ? "reported" : "notReported", windows: claude },
      { agent: "codex", state: codex.length ? "reported" : word === "reached" ? "signedOut" : "notReported", windows: codex },
      { agent: "gemini", state: "notReported", windows: [] },
    ],
  };
}

function signIns(now: number, again: boolean) {
  const window = (id: string, minutes: number, usedPercent: number, reset: number, seen: number, status?: string) =>
    ({ id, minutes, usedPercent, ...(status ? { status } : {}), resetsAt: now + reset, observedAt: seen });
  return {
    agents: [
      again ? { agent: "claudeCode", state: "reported", profile: WORK, windows: [window("five_hour", 300, 12, 4 * H, now, "allowed"), window("seven_day", 10_080, 31, 120 * H, now, "allowed")] }
        : { agent: "claudeCode", state: "reported", windows: [
          window("five_hour", 300, 88, 2 * H, now - 2 * H, "allowed_warning"), window("seven_day", 10_080, 57, 70 * H, now - 2 * H, "allowed"),
          window("seven_day_opus", 10_080, 0.2, 70 * H, now - 2 * H, "allowed"),
        ] },
      { agent: "codex", state: "reported", plan: "Plus", credits: { unlimited: false, balance: "12.50" }, windows: [
        { ...window("default:primary:300m", 300, 100, 95 * 60_000, now, "rejected") }, window("default:secondary:10080m", 10_080, 64, 100 * H, now)] },
      { agent: "gemini", state: "notReported", windows: [] },
      { agent: "opencode", state: "signedOut", windows: [] },
      { agent: "hermes", state: "unavailable", windows: [] },
      { agent: "goose", state: "notInstalled", windows: [] },
    ],
  };
}
