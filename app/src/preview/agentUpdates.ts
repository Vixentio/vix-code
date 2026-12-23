// The coding agents' updates in the preview (src-tauri/src/agent_updates.rs, model/agentUpdates.ts). Nothing is looked up
// or updated: each state is made up here.
//   &agentupdates=card        the one-time card above New request's composer (scenario newrequest); Got it and Turn off work
//   &agentupdates=states      Settings › Agents (settings&section=agents): one agent in each state. Update makes one
//                             up to date after two seconds
//   &agentupdates=cant        why Vix Code leaves a copy alone, with its command to copy
//   &agentupdates=current     everything up to date;   &agentupdates=off  the switch off, with versions out
//   &agentupdates=offline     the registries didn't answer
// Without it, nothing was found, so the other scenarios look as they did.

type Agent = Record<string, unknown> & { agent: string; state: string; installed: string | null; newest: string | null };

const agent = (name: string, installed: string | null, newest: string | null, state: string, more: Partial<Agent> = {}): Agent =>
  ({ agent: name, installed, newest, state, method: "npm", why: null, canUpdate: true, selfOff: false, command: `npm install -g ${name}@latest`, ...more });

function start(word: string | null) {
  const claude = { method: "own", command: "claude update" };
  const agents = word === "states" ? [
    agent("claudeCode", "2.1.300", "2.1.306", "available", claude),
    agent("codex", "0.164.0", "0.166.0", "failed", { why: "failed", command: "npm install -g @openai/codex@latest" }),
    agent("gemini", "0.65.0", "0.65.0", "updated"),
    agent("opencode", "1.19.5", "1.20.1", "updating"),
  ] : word === "cant" ? [
    agent("claudeCode", "2.1.300", "2.1.306", "available", { ...claude, selfOff: true }),
    agent("codex", "0.164.0", "0.166.0", "available", { method: "unknown", canUpdate: false, why: "unknownInstall", command: "codex update" }),
    agent("gemini", "0.65.0", "0.66.1", "available", { canUpdate: false, why: "notWritable", command: "npm install -g @google/gemini-cli@latest" }),
    agent("opencode", "1.19.5", null, "unknown", { method: "unknown", canUpdate: false, why: "unsafePlace", command: "opencode upgrade" }),
  ] : word === "current" ? [agent("claudeCode", "2.1.306", "2.1.306", "upToDate", claude), agent("codex", "0.166.0", "0.166.0", "upToDate")]
    : word === "offline" ? [agent("claudeCode", "2.1.300", null, "unknown", claude), agent("codex", "0.164.0", null, "unknown")]
      : word ? [agent("claudeCode", "2.1.300", "2.1.306", "available", claude), agent("codex", "0.164.0", "0.166.0", "waiting")] : [];
  return { automatic: word !== "off", seen: word !== "card", checking: false, checkedAt: Date.now(), agents };
}

let now: ReturnType<typeof start> | null = null;

export async function previewAgentUpdates(word: string | null, command: string, args: Record<string, unknown>, emit: (status: unknown) => void): Promise<unknown> {
  now ??= start(word);
  if (command === "agent_updates_set") now = { ...now, automatic: args.automatic === true, seen: true };
  if (command === "agent_updates_update") {
    const put = (change: Partial<Agent>) => {
      now = { ...now!, agents: now!.agents.map((each) => (each.agent === args.agent ? { ...each, ...change } as Agent : each)) };
      emit(now);
    };
    const item = now.agents.find((each) => each.agent === args.agent)!;
    put({ state: "updating", why: null });
    await new Promise((done) => setTimeout(done, 2_000));
    put({ state: "updated", installed: item.newest });
  }
  return now;
}
