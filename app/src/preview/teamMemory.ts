// Development only: team memory, team prompts and a team project's variables, as the `sharing` function answers them.
// ?preview=memory opens acme-web's Memory page; ?preview=teamsetup opens Settings › Team setup. Both answer on every scenario
// where the team's projects show, and remember changes for the session.
//   &as=approver  (default) Ada saves, decides others' items, changes variables
//   &as=editor    Ada proposes; her words wait; variables are read-only
//   &as=viewer    Ada reads only
//   &memory=empty nothing saved or waiting yet          &memory=old   an older server: no team memory at all
//   &memory=off   team memory isn't on for Ada's account yet (with what was saved before)
//   &memory=offempty  off, and nothing saved
//   &prompts=old  an older server: no team prompts or variables
//   &problem=1    the first decision is refused (memory_not_allowed), a variable as a secret (secret_in_value)

const SHARE_ACME = "11111111-1111-4111-8111-111111111111";
const PROJ_WEB = "22222222-2222-4222-8222-222222222222";
const ada = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const mira = "aaaa0000-aaaa-4aaa-8aaa-000000000004";
const item = (n: number) => `6c1d2e3f-4a5b-4c6d-8e7f-0000000000${String(n).padStart(2, "0")}`;
const prompt = (n: number) => `5d000000-0000-4000-a000-0000000000${String(n).padStart(2, "0")}`;
const protocol = { version: 1, minimum: 1, capabilities: ["workV1", "runV1", "memoryBrainV1", "memoryComputerRunsV1", "teamMemoryWriteV1"] };

const params = () => new URLSearchParams(globalThis.location?.search ?? "");
const as = () => (params().get("as") === "editor" || params().get("as") === "viewer" ? params().get("as")! : "approver");
const approver = () => as() === "approver";
const writer = () => as() !== "viewer";

/** The role Ada has in Acme for these scenarios. */
export function previewRole(): string {
  return as() === "viewer" ? "viewer" : as() === "editor" ? "editor" : "owner";
}

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

type Item = Record<string, unknown>;
let items: Item[] | null = null;

const off = () => params().get("memory") === "off" || params().get("memory") === "offempty";

/** Rust's `memory_feature_read`: whether team memory is on for Ada's account. */
export function previewMemoryFeature(): unknown {
  return { on: !off() };
}

function seed(): Item[] {
  if (params().get("memory") === "empty" || params().get("memory") === "offempty") return [];
  return [
    { id: item(1), kind: "rule", text: "Never edit files under `src/generated`; run `npm run codegen` instead.", state: "asked", reason: "proposed",
      author: "person", proposedBy: jun, createdAt: hoursAgo(2), expiresAt: hoursAgo(-2000) },
    { id: item(2), kind: "fact", topic: "pitfall", text: "The chart tests fail on a cold cache; run them twice before calling them flaky.",
      rationale: "Seen on three runs this week.", state: "asked", reason: "broad", agent: "claude-code", model: "claude-sonnet-5-5",
      anchors: { components: ["RevenueChart"], routes: ["/reports"] }, createdAt: hoursAgo(5) },
    { id: item(3), kind: "fact", topic: "convention", text: "Money is stored in cents as integers; format it only at the edge with `formatMoney`.",
      state: "asked", reason: "proposed", author: "person", proposedBy: ada, createdAt: hoursAgo(1) },
    { id: item(4), kind: "rule", text: "Every new API route gets a contract test in `tests/contracts`.", state: "saved", author: "person", proposedBy: mira,
      decidedBy: ada, decidedAt: hoursAgo(30), createdAt: hoursAgo(31) },
    { id: item(5), kind: "fact", topic: "command", text: "Run the web tests with `pnpm --filter web test`; the root `test` script runs everything.",
      state: "saved", agent: "claude-code", model: "claude-sonnet-5-5", decidedBy: jun, createdAt: hoursAgo(50), seen: 14 },
    { id: item(6), kind: "fact", topic: "location", text: "Chart colors come from `src/theme/chart.ts`; components never hard-code a color.",
      state: "saved", agent: "codex", model: "gpt-6.3", anchors: { components: ["RevenueChart", "UsageChart"] }, createdAt: hoursAgo(75), seen: 6 },
    { id: item(7), kind: "fact", topic: "pitfall", state: "saved", agent: "gemini", createdAt: hoursAgo(90) },
    { id: item(8), kind: "work_log", text: "Moved the revenue chart to the chart tokens; two snapshot tests updated.", state: "saved", agent: "claude-code",
      createdAt: hoursAgo(3) },
    { id: item(9), kind: "work_log", text: "Added retries to the webhook sender with exponential backoff and tests.", state: "saved", agent: "codex",
      createdAt: hoursAgo(26) },
    { id: item(10), kind: "fact", topic: "command", text: "Use `npm ci` in CI.", state: "dismissed", author: "person", proposedBy: jun, decidedBy: ada,
      decidedAt: hoursAgo(100), createdAt: hoursAgo(101) },
    { id: item(11), kind: "rule", text: "Squash commits before review.", state: "undone", author: "person", proposedBy: ada, decidedBy: ada,
      decidedAt: hoursAgo(120), createdAt: hoursAgo(200) },
  ];
}

function shaped(entry: Item): Item {
  const own = entry.author === "person" && entry.proposedBy === ada;
  const asked = entry.state === "asked";
  return { ...entry, mayDecide: approver() && !(own && asked), mayWithdraw: own && asked ? true : undefined };
}

let refusedOnce = false;
const refuse = (reason: string) => { throw { reason, message: "refused" }; };

type Prompt = { id: string; kind: string; name: string; body: string; latest: number; authorName: string; approvedByName: string; savedAt: string };
let prompts: Prompt[] | null = null;
let proposals: Item[] | null = null;
let variables: { name: string; value: string; setByName: string; updatedAt: string }[] | null = null;

function seedPrompts() {
  prompts ??= [
    { id: prompt(1), kind: "instruction", name: "How we write code", latest: 4, authorName: "Ada Park", approvedByName: "Ada Park", savedAt: hoursAgo(48),
      body: "Keep changes small and focused. Write a test for every bug you fix. Use the chart tokens, never raw colors. Explain the why in the commit message." },
    { id: prompt(2), kind: "instruction", name: "Before you open a pull request", latest: 2, authorName: "Mira Patel", approvedByName: "Ada Park", savedAt: hoursAgo(80),
      body: "Run `pnpm typecheck` and `pnpm test` and say in the summary what you ran." },
    { id: prompt(3), kind: "prompt", name: "Review for missing tests", latest: 1, authorName: "Jun Ortiz", approvedByName: "Ada Park", savedAt: hoursAgo(20),
      body: "Review this change for missing tests, unclear names and dead code. List each finding with its file and line." },
    { id: prompt(4), kind: "prompt", name: "Write a migration", latest: 3, authorName: "Ada Park", approvedByName: "Ada Park", savedAt: hoursAgo(10),
      body: "Write a new database migration for this change. Never edit a migration that was already pushed." },
    { id: prompt(5), kind: "prompt", name: "Explain this code", latest: 1, authorName: "Mira Patel", approvedByName: "Ada Park", savedAt: hoursAgo(6),
      body: "Explain what this code does, step by step, for someone new to the project." },
  ];
  proposals ??= [
    { id: prompt(20), prompt: prompt(3), base: 1, kind: "prompt", name: "Review for missing tests", state: "open", proposedBy: jun, proposedByName: "Jun Ortiz",
      body: "Review this change for missing tests, unclear names, dead code and missing error handling. List each finding with its file and line.", createdAt: hoursAgo(3) },
    { id: prompt(21), prompt: prompt(22), base: 0, kind: "instruction", name: "Accessibility", state: "open", proposedBy: ada, proposedByName: "Ada Park",
      body: "Every new control has a label and works with the keyboard.", createdAt: hoursAgo(1) },
  ];
  variables ??= [
    { name: "NODE_ENV", value: "development", setByName: "Ada Park", updatedAt: hoursAgo(72) },
    { name: "VITE_API_URL", value: "http://localhost:4000", setByName: "Ada Park", updatedAt: hoursAgo(72) },
    { name: "VITE_FEATURE_REPORTS", value: "on", setByName: "Mira Patel", updatedAt: hoursAgo(12) },
    { name: "DATABASE_URL", value: "postgres://localhost:5432/acme_dev", setByName: "Jun Ortiz", updatedAt: hoursAgo(400) },
  ];
}

/** The memory and team setup actions; undefined for any other action. */
export function previewTeamMemory(action: string, body: Record<string, unknown>): unknown {
  if (action.startsWith("memory")) {
    if (params().get("memory") === "old") refuse("unknown_action");
    items ??= seed();
    switch (action) {
      case "memoryRead": {
        if (body.share !== SHARE_ACME || body.project !== PROJ_WEB) return { memory: { full: true, items: [], counts: { saved: 0, asked: 0 } }, protocol };
        const all = items.map(shaped);
        const limit = typeof body.limit === "number" ? body.limit : 100;
        return { memory: { full: false, items: all.slice(0, limit), counts: {
          saved: all.filter((i) => i.state === "saved").length, asked: all.filter((i) => i.state === "asked").length } }, protocol };
      }
      case "memoryDecide": {
        if (params().get("problem") === "1" && !refusedOnce) { refusedOnce = true; refuse("memory_not_allowed"); }
        const index = items.findIndex((i) => i.id === body.item);
        if (index < 0) refuse("memory_not_found");
        const decision = String(body.decision);
        const state = decision === "save" || decision === "redo" ? "saved" : decision === "undo" ? "undone" : "dismissed";
        const next: Item = { ...items[index]!, state, decidedBy: ada, decidedAt: new Date().toISOString(),
          ...(decision === "withdraw" ? { withdrawn: true } : {}), ...(typeof body.text === "string" ? { text: body.text } : {}) };
        items[index] = next;
        return { item: shaped(next), protocol };
      }
      case "memoryPropose": {
        if (!writer()) refuse("team_role_not_allowed");
        if (off()) refuse("feature_off");
        const saved = previewRole() === "owner";
        const next: Item = { id: body.item, kind: body.kind, topic: body.topic, text: body.text, rationale: body.rationale, author: "person", proposedBy: ada,
          state: saved ? "saved" : "asked", reason: body.supersedes ? "supersedes" : "proposed", createdAt: new Date().toISOString(),
          ...(body.supersedes ? { links: [{ kind: "item", id: body.supersedes, relation: "supersedes" }] } : {}) };
        if (saved && body.supersedes) items = items.map((i) => (i.id === body.supersedes ? { ...i, state: "superseded" } : i));
        items = [next, ...items];
        return { item: shaped(next), protocol };
      }
      default: return undefined;
    }
  }
  if (!action.startsWith("teamPrompt") && !action.startsWith("teamEnv")) return undefined;
  if (params().get("prompts") === "old") refuse("unknown_action");
  seedPrompts();
  switch (action) {
    case "teamPrompts":
      return { prompts: prompts, proposals: writer() ? proposals!.filter((p) => p.state === "open") : [], canPropose: writer(), canSave: approver() };
    case "teamPromptSave": {
      if (!approver()) refuse("team_prompt_approvers_only");
      const existing = prompts!.find((p) => p.id === body.prompt);
      const next: Prompt = { id: String(body.prompt), kind: String(body.kind), name: String(body.name), body: String(body.body),
        latest: (existing?.latest ?? 0) + 1, authorName: "Ada Park", approvedByName: "Ada Park", savedAt: new Date().toISOString() };
      prompts = existing ? prompts!.map((p) => (p.id === next.id ? next : p)) : [...prompts!, next];
      return { prompt: next, created: true };
    }
    case "teamPromptPropose":
      if (!writer()) refuse("team_prompt_editors_only");
      proposals = [{ id: body.proposal, prompt: body.prompt, base: body.base, kind: body.kind, name: body.name, body: body.body, state: "open",
        proposedBy: ada, proposedByName: "Ada Park", createdAt: new Date().toISOString() }, ...proposals!];
      return { proposal: proposals[0], created: true };
    case "teamPromptDecide": case "teamPromptWithdraw": {
      const found = proposals!.find((p) => p.id === body.proposal);
      if (!found) refuse("team_prompt_proposal_not_found");
      const accepted = action === "teamPromptDecide" && body.decision === "accept";
      proposals = proposals!.map((p) => (p.id === body.proposal ? { ...p, state: action === "teamPromptWithdraw" ? "withdrawn" : accepted ? "accepted" : "declined" } : p));
      if (accepted) {
        const existing = prompts!.find((p) => p.id === found!.prompt);
        const next: Prompt = { id: String(found!.prompt), kind: String(found!.kind), name: String(found!.name), body: String(found!.body),
          latest: (existing?.latest ?? 0) + 1, authorName: String(found!.proposedByName), approvedByName: "Ada Park", savedAt: new Date().toISOString() };
        prompts = existing ? prompts!.map((p) => (p.id === next.id ? next : p)) : [...prompts!, next];
      }
      return { proposal: proposals.find((p) => p.id === body.proposal) };
    }
    case "teamPromptArchive":
      prompts = prompts!.filter((p) => p.id !== body.prompt);
      return { archived: body.prompt };
    case "teamEnv":
      return { project: body.project, revision: "r1", variables, canEdit: approver() };
    case "teamEnvSet": {
      if (params().get("problem") === "1") refuse("secret_in_value");
      const next = { name: String(body.name), value: String(body.value), setByName: "Ada Park", updatedAt: new Date().toISOString() };
      variables = [...variables!.filter((v) => v.name !== next.name), next].sort((a, b) => a.name.localeCompare(b.name));
      return { project: body.project, revision: "r2", variables };
    }
    case "teamEnvDelete":
      variables = variables!.filter((v) => v.name !== body.name);
      return { project: body.project, revision: "r3", variables };
    default: return undefined;
  }
}
