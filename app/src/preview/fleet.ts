// `&fleet=1`: `agents.list` as the engine answers since `agentLevelsV1`, with every agent of its table (made from
// SandboxedAgentTable.swift, 2026-12-21), each with its level, and an agent the person added.

type Row = readonly [kind: string, name: string, install: string | null, website: string | null, signIn: string | null, usualSignIn: boolean];

const ROWS: readonly Row[] = [
  ["qwenCode", "Qwen Code", "npm install -g @qwen-code/qwen-code", "https://qwenlm.github.io/qwen-code-docs/", "qwen", true],
  ["kimiCode", "Kimi Code", "npm install -g @moonshot-ai/kimi-code", "https://moonshotai.github.io/kimi-code/", "kimi login", true],
  ["pi", "Pi", "npm install -g @earendil-works/pi-coding-agent pi-acp", "https://github.com/svkozak/pi-acp", "pi", true],
  ["hermes", "Hermes", null, "https://hermes-agent.nousresearch.com", "hermes setup", true],
  ["glm", "GLM", "npm install -g glm-acp-agent", "https://github.com/stefandevo/glm-acp-agent", "glm-acp-agent --setup", false],
  ["deepAgents", "DeepAgents", "npm install -g deepagents-acp", "https://docs.langchain.com/oss/javascript/deepagents/overview", null, false],
  ["dirac", "Dirac", "npm install -g dirac-cli", "https://dirac.run", "dirac auth", false],
  ["cline", "Cline", "npm install -g cline", "https://cline.bot/cli", "cline auth", true],
  ["miniMaxCode", "MiniMax Code", "npm install -g @minimax-ai/code", "https://agent.minimax.io", "mcode login", false],
  ["devin", "Devin", null, "https://docs.devin.ai/cli", "devin", false],
  ["cursor", "Cursor CLI", null, "https://cursor.com/docs/cli/acp", "cursor-agent login", false],
  ["copilot", "Copilot CLI", "npm install -g @github/copilot", "https://github.com/features/copilot/cli/", "copilot login", false],
  ["goose", "Goose", null, "https://block.github.io/goose/", "goose configure", false],
  ["amp", "Amp", null, "https://github.com/tao12345666333/amp-acp", "amp login", false],
  ["kiro", "Kiro CLI", null, "https://kiro.dev/docs/cli/acp/", "kiro-cli login", false],
  ["droid", "Factory Droid", "npm install -g droid", "https://factory.ai/product/cli", "droid", false],
  ["auggie", "Auggie", "npm install -g @augmentcode/auggie", "https://www.augmentcode.com/", "auggie login", false],
  ["mistralVibe", "Mistral Vibe", null, "https://mistral.ai/products/vibe", "vibe --setup", false],
  ["junie", "Junie", null, "https://junie.jetbrains.com", "junie", false],
  ["grokBuild", "Grok Build", "npm install -g @xai-official/grok", "https://x.ai/cli", "grok", false],
  ["gitlabDuo", "GitLab Duo", null, "https://docs.gitlab.com/user/gitlab_duo_cli/", "duo", false],
  ["antigravity", "Antigravity", null, "https://antigravity.google/docs/ide/extensions", "antigravity", false],
  ["qoder", "Qoder CLI", "npm install -g @qoder-ai/qodercli", "https://qoder.com", "qodercli", false],
  ["poolside", "Poolside", null, "https://poolside.ai", "pool", false],
  ["openHands", "OpenHands", null, "https://docs.openhands.dev", "openhands", false],
  ["museCode", "Muse Code", null, "https://dev.meta.ai/docs/muse-code", "muse", false],
  ["codeBuddy", "CodeBuddy", "npm install -g @tencent-ai/codebuddy-code", "https://www.codebuddy.cn/cli/", "codebuddy", false],
  ["autohand", "Autohand Code", null, "https://github.com/autohandai/code-cli", "autohand", false],
  ["bob", "Bob", "npm install -g @ibm/bob", "https://bob.ibm.com", "bob", false],
  ["cortexCode", "Cortex Code", null, "https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code", "cortex", false],
  ["corust", "Corust Agent", null, "https://corust.ai/", "corust-agent-acp", false],
  ["crow", "Crow", null, "https://crow-ai.dev", "crow-cli", false],
  ["dimCode", "DimCode", "npm install -g dimcode", "https://dimagent.cn/", "dimcode", false],
  ["fastAgent", "fast-agent", null, "https://fast-agent.ai", "fast-agent", false],
  ["harn", "Harn", null, "https://harnlang.com", "harn", false],
  ["kimchi", "Kimchi", null, "https://kimchi.dev", "kimchi", false],
  ["minionCode", "Minion Code", null, "https://github.com/femto/minion-code", "minion-code", false],
  ["nova", "Nova", "npm install -g @compass-ai/nova", "https://www.compassap.ai/portfolio/nova.html", "nova", false],
  ["sigit", "siGit Code", "npm install -g @smbcloud/sigit", "https://github.com/getsigit/sigit", "sigit", false],
  ["stakpak", "Stakpak", null, "https://stakpak.dev", "stakpak", false],
  ["vtCode", "VT Code", null, "https://github.com/vinhnx/VTCode", "vtcode", false],
];

const INSTALLED: Record<string, string | null> = { qwenCode: "0.30.9", cursor: null, goose: null };

const base = {
  adapter: "acp", supported: true, minimumVersion: null, commands: true, vixentioTools: false, claudeModels: false, models: [], note: null, status: "runs",
  capabilities: { edit: true, shell: true, publish: false, vixentioTools: false },
};

const added = new Map<string, Record<string, unknown>>();
const own = (kind: string, name: string, command: string) =>
  added.set(kind, { ...base, kind, name, installed: true, version: null, level: "sandboxed", command });
own("custom0123456789ab", "Notes agent", "notes-agent acp");

export function addPreviewAgent(name: string, argv: readonly string[]) {
  const kind = `custom${(added.size + 1).toString(16).padStart(12, "0")}`;
  own(kind, name, argv.join(" "));
  return { agent: kind };
}

export function removePreviewAgent(kind: string) {
  added.delete(kind);
  return {};
}

/** The engine's answer: the ones that ask first as `asking` has them, then the table and the person's own. */
export function fleet(asking: readonly Record<string, unknown>[]) {
  return [
    ...asking.map((agent) => ({ ...agent, level: "asksFirst" })),
    { ...base, kind: "kilo", name: "Kilo Code", installed: false, supported: false, version: null, level: "asksFirst",
      install: "npm install -g @kilocode/cli", website: "https://kilo.ai/", signIn: "kilo auth login", usualSignIn: true },
    ...ROWS.map(([kind, name, install, website, signIn, usualSignIn]) => {
      const installed = kind in INSTALLED;
      return { ...base, kind, name, installed, supported: installed, version: INSTALLED[kind] ?? null, level: "sandboxed",
        install: installed ? null : install, website, signIn, usualSignIn };
    }),
    ...added.values(),
  ];
}
