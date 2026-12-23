// The one table of what the app knows about each coding agent: its name, how it speaks, its mark and brand colour,
// what to install or update, who picks its model, and where it sorts. Everything else (the picker, the first-request
// list, every lane's name and mark, the tests) reads this table plus what the engine answers in `agents.list`. The
// engine decides which agents exist: an id it reports that isn't here still works everywhere, with the engine's name,
// the neutral mark and only the capabilities the engine states. Adding an agent is one entry here (and a mark in
// AgentMarks.tsx when its vendor's mark is available from the same source as the others).

/** An agent's id as the engine names it (`claudeCode`, `codex`, …): a letter, then letters and digits. */
export const AGENT_ID = /^[a-z][a-zA-Z0-9]{1,31}$/;

/** The vendor marks AgentMarks.tsx draws. An agent without one gets the neutral mark. */
export type AgentMarkKey = "claudeCode" | "codex" | "gemini" | "cursor" | "opencode" | "qwen" | "goose" | "amp" | "copilot" | "kiro" | "deepseek"
  | "kimi" | "pi" | "kilo" | "cline" | "devin" | "openclaw" | "zai" | "minimax" | "antigravity" | "mistral" | "junie" | "grok" | "openhands"
  | "muse" | "codebuddy";

/** The brand colour tokens (`--color-mark-*` in packages/ui/src/agents.css). */
export type AgentBrandColor = "claude" | "codex" | "gemini" | "qwen" | "deepseek";

/** What an agent can do here. The engine says (`capabilities`); the table only fills in for older engines. */
export interface AgentCapabilities {
  /** Edits files in the project. */
  edit: boolean;
  /** Runs shell commands (under the guard). */
  shell: boolean;
  /** Can publish through the agent (commit, push, pull request through Vixentio's tools). */
  publish: boolean;
  /** Reaches Vixentio's MCP tools. */
  vixentioTools: boolean;
}

export interface AgentEntry {
  id: string;
  /** The product's name, in pickers, lists and settings. */
  name: string;
  /** How it speaks in a lane (design § 3): its product, never the model. */
  shortName: string;
  /** Other words for it: backend ids from cloud runs and task records. */
  aliases: readonly string[];
  mark: AgentMarkKey | null;
  brandColor: AgentBrandColor | null;
  /** One line to install it, shown as text (Vix Code never runs it). */
  install: string | null;
  /** One line to update it, shown as text when this computer's copy is too old. What Vix Code itself runs to update an
   *  agent is the core's own table (src-tauri/src/agent_install.rs), never this. */
  update: string | null;
  /** "router": Vixentio routes Claude models for it (Auto first); "person": its own default or the person's choice. */
  models: "router" | "person";
  /** Listed before the engine answers, and said to be missing when it doesn't report it. Others show only when the
   *  engine reports them. */
  offered: boolean;
  /** What it can do when the engine doesn't say (engines before the registry). null: assume nothing. */
  capabilities: AgentCapabilities | null;
  /** Older lanes recorded no agent: a model name that tells which agent ran it. */
  modelHint: RegExp | null;
}

/** Every other agent: never listed before the engine answers. Whether Vix Code runs it, at which level, and how to install
 *  and sign in to it are the engine's words (`agents.list`); nothing is assumed here. */
function reported(id: string, name: string, mark: AgentMarkKey | null = null, more: Partial<Pick<AgentEntry, "aliases" | "brandColor" | "shortName">> = {}): AgentEntry {
  return {
    id, name, shortName: name, aliases: [], mark, brandColor: null, install: null, update: null, models: "person", offered: false, capabilities: null,
    modelHint: null, ...more,
  };
}

/** In sort order: Claude first, as everywhere in Vixentio. */
export const AGENT_REGISTRY: readonly AgentEntry[] = [
  {
    id: "claudeCode", name: "Claude Code", shortName: "Claude", aliases: ["claude-code"], mark: "claudeCode", brandColor: "claude",
    install: "npm install -g @anthropic-ai/claude-code", update: "claude update", models: "router", offered: true,
    capabilities: { edit: true, shell: true, publish: true, vixentioTools: true }, modelHint: null,
  },
  {
    id: "codex", name: "Codex", shortName: "Codex", aliases: [], mark: "codex", brandColor: "codex",
    install: "npm install -g @openai/codex", update: "npm install -g @openai/codex@latest", models: "person", offered: true,
    capabilities: { edit: true, shell: true, publish: true, vixentioTools: true }, modelHint: /\b(gpt|codex|o1|o3|o4)\b/i,
  },
  {
    id: "gemini", name: "Gemini CLI", shortName: "Gemini", aliases: ["gemini-cli"], mark: "gemini", brandColor: "gemini",
    install: "npm install -g @google/gemini-cli", update: "npm install -g @google/gemini-cli@latest", models: "person", offered: true,
    capabilities: { edit: true, shell: false, publish: false, vixentioTools: false }, modelHint: /\bgemini\b/i,
  },
  {
    // Runs here since engine 2026-12-20 (ACP, every tool asks, the person's own `opencode auth login`); it has no
    // Vixentio tools, so it publishes through Vix Code. Before that engine it reads as "found"/"not installed".
    id: "opencode", name: "OpenCode", shortName: "OpenCode", aliases: [], mark: "opencode", brandColor: null,
    install: "npm install -g opencode-ai", update: "npm install -g opencode-ai@latest", models: "person", offered: true,
    capabilities: { edit: true, shell: true, publish: false, vixentioTools: false }, modelHint: null,
  },
  // The rest of the engine's table (VixentioSidecar's `ACPAgentTable`), the widely used ones first: named here so their rows
  // read well and carry a mark where lobe-icons has one. Hermes is also a cloud agent (`cloud.ts`'s PLAN_BACKENDS).
  reported("hermes", "Hermes"),
  reported("qwenCode", "Qwen Code", "qwen", { brandColor: "qwen", aliases: ["qwen-code"] }),
  reported("kimiCode", "Kimi Code", "kimi", { aliases: ["kimi-code"] }),
  reported("cursor", "Cursor CLI", "cursor", { shortName: "Cursor" }),
  reported("copilot", "Copilot CLI", "copilot", { aliases: ["github-copilot-cli"] }),
  reported("devin", "Devin", "devin"),
  reported("pi", "Pi", "pi"),
  reported("kilo", "Kilo Code", "kilo"),
  reported("cline", "Cline", "cline"),
  reported("goose", "Goose", "goose"),
  reported("amp", "Amp", "amp", { aliases: ["amp-acp"] }),
  reported("kiro", "Kiro CLI", "kiro"),
  reported("droid", "Factory Droid", null, { shortName: "Droid", aliases: ["factory-droid"] }),
  reported("grokBuild", "Grok Build", "grok", { aliases: ["grok-build"] }),
  reported("mistralVibe", "Mistral Vibe", "mistral", { aliases: ["mistral-vibe"] }),
  reported("junie", "Junie", "junie"),
  reported("auggie", "Auggie"),
  reported("antigravity", "Antigravity", "antigravity", { aliases: ["antigravity-acp"] }),
  reported("openHands", "OpenHands", "openhands", { aliases: ["openhands"] }),
  reported("glm", "GLM", "zai", { aliases: ["glm-acp-agent"] }),
  reported("miniMaxCode", "MiniMax Code", "minimax", { aliases: ["minimax-code"] }),
  reported("deepAgents", "DeepAgents", null, { aliases: ["deepagents"] }),
  reported("gitlabDuo", "GitLab Duo", null, { aliases: ["gitlab-duo"] }),
  reported("qoder", "Qoder CLI", null, { shortName: "Qoder" }),
  reported("poolside", "Poolside"),
  reported("museCode", "Muse Code", "muse", { aliases: ["muse-code"] }),
  reported("codeBuddy", "CodeBuddy", "codebuddy", { aliases: ["codebuddy-code"] }),
  reported("dirac", "Dirac"),
  reported("autohand", "Autohand Code"),
  reported("bob", "Bob"),
  reported("cortexCode", "Cortex Code", null, { aliases: ["cortex-code"] }),
  reported("corust", "Corust Agent", null, { aliases: ["corust-agent"] }),
  reported("crow", "Crow", null, { aliases: ["crow-cli"] }),
  reported("dimCode", "DimCode", null, { aliases: ["dimcode"] }),
  reported("fastAgent", "fast-agent", null, { aliases: ["fast-agent"] }),
  reported("harn", "Harn"),
  reported("kimchi", "Kimchi"),
  reported("minionCode", "Minion Code", null, { aliases: ["minion-code"] }),
  reported("nova", "Nova"),
  reported("sigit", "siGit Code"),
  reported("stakpak", "Stakpak"),
  reported("vtCode", "VT Code", null, { aliases: ["vtcode"] }),
  // These the engine only lists: they work in a terminal tab, and DeepSeek is a family of models.
  reported("aider", "Aider"),
  reported("crush", "Crush"),
  reported("openClaw", "OpenClaw", "openclaw", { aliases: ["openclaw"] }),
  reported("deepseek", "DeepSeek", "deepseek", { brandColor: "deepseek" }),
];

/** Claude Code: the default when nothing was chosen, and the agent whose name a one-lane row leaves out. */
export const DEFAULT_AGENT = "claudeCode";

const byWord = new Map<string, AgentEntry>(AGENT_REGISTRY.flatMap((entry) => [[entry.id, entry], ...entry.aliases.map((alias) => [alias, entry] as const)]));

/** The table's entry for an id or alias; undefined for an agent the app has never heard of. */
export function registryEntry(id: string | null | undefined): AgentEntry | undefined {
  return id ? byWord.get(id) : undefined;
}

/** An engine word, a backend id ("claude-code") or any well-formed id as an agent id; anything else is null. */
export function agentKindOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const word = value.trim();
  // The server's own spelling of a backend ("claude_code") names the same agent as its id or hyphenated alias.
  const entry = byWord.get(word) ?? byWord.get(word.replace(/_/g, "-"));
  if (entry) return entry.id;
  return AGENT_ID.test(word) ? word : null;
}

/** Where an agent sorts: the table's order, then agents the table doesn't know (in the order given). */
export function agentRank(id: string): number {
  const index = AGENT_REGISTRY.findIndex((entry) => entry.id === id);
  return index < 0 ? AGENT_REGISTRY.length : index;
}

/** The agents listed before the engine answers. */
export const OFFERED_AGENTS: readonly string[] = AGENT_REGISTRY.filter((entry) => entry.offered).map((entry) => entry.id);

/** The most an unknown agent is trusted with until the engine says more: it edits, nothing else. */
export const CONSERVATIVE_CAPABILITIES: AgentCapabilities = { edit: true, shell: false, publish: false, vixentioTools: false };
