import assert from "node:assert/strict";
import { test } from "node:test";

import {
  envNameAllowed, envNameProblem, envValueProblem, ENV_RULE, insertPrompt, notOnServer, parseProposal, parseSavedPrompt, parseTeamEnv,
  parseTeamPrompts, promptProblem, promptWords, slashAt, slashPrompts, teamSetupWords, teamsOf,
} from "../src/model/teamSetup.ts";

const P1 = "5d000000-0000-4000-a000-000000000001";
const P2 = "5d000000-0000-4000-a000-000000000002";
const P3 = "5d000000-0000-4000-a000-000000000003";
const X1 = "5e000000-0000-4000-a000-000000000001";
const OLIVE = "00000000-0000-4000-a000-0000000000a1";

test("a variable's name follows the server's allowlist, vector for vector", () => {
  // The server's own vectors (supabase/functions/_shared/sharing/teamSetup_test.ts, a178bf01).
  for (const good of ["NODE_ENV", "PORT", "HOST", "TZ", "LOG_LEVEL", "NEXT_PUBLIC_API_URL", "VITE_API_URL", "EXPO_PUBLIC_API_URL",
    "REACT_APP_API_URL", "PUBLIC_API_URL", "NUXT_PUBLIC_API_URL", "VUE_APP_API_URL", "GATSBY_API_URL", "STORYBOOK_THEME", "APP_DATABASE_URL",
    "APP_FEATURE_X", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "VITE_MAPS_KEY", "STORYBOOK_KEY", "APP_KEYBOARD_LAYOUT", "PUBLIC__"]) {
    assert.ok(envNameAllowed(good), good);
    assert.equal(envNameProblem(good), null, good);
  }
  for (const bad of ["CC", "CXX", "MAKEFLAGS", "PIP_INDEX_URL", "UV_INDEX_URL", "UV_PYTHON", "COREPACK_NPM_REGISTRY", "OPENSSL_CONF",
    "SSLKEYLOGFILE", "LESSOPEN", "BASHOPTS", "GCONV_PATH", "HOSTALIASES", "COMSPEC",
    "PATH", "HOME", "SHELL", "NODE_OPTIONS", "NODE_PATH", "NODE_TLS_REJECT_UNAUTHORIZED", "DYLD_INSERT_LIBRARIES", "LD_PRELOAD",
    "GIT_SSH_COMMAND", "GIT_CONFIG_GLOBAL", "SSH_AUTH_SOCK", "BASH_ENV", "ENV", "PROMPT_COMMAND", "PYTHONSTARTUP", "PERL5OPT", "RUBYOPT",
    "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "NPM_CONFIG_REGISTRY", "HTTPS_PROXY", "ALL_PROXY", "SSL_CERT_FILE", "ANTHROPIC_BASE_URL",
    "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "OPENAI_BASE_URL", "VIXENTIO_BACKEND_URL", "AWS_REGION", "GITHUB_TOKEN", "GH_HOST", "GOFLAGS",
    "API_URL", "DATABASE_URL", "FEATURE_X", "_UNDERSCORE", "HOSTNAME", "PORTS", "NODE_ENVIRONMENT", "TZDIR", "LOG_LEVELS",
    "NEXT_PUBLIC_", "VITE_", "APP_", "NEXTPUBLIC_X", "MY_APP_X",
    "APP_DB_PASSWORD", "APP_SESSION_SECRET", "APP_STRIPE_KEY", "APP_API_KEY", "APP_APIKEY", "APP_AUTH_TOKEN", "APP_PRIVATE_KEY_PATH", "APP_DB_PWD",
    "APP_S3_ACCESS_KEY", "NEXT_PUBLIC_SECRET", "VITE_TOKEN", "KEY", "lowercase", "1ABC", "A-B", "APP_" + "A".repeat(61), ""]) {
    assert.ok(!envNameAllowed(bad), bad);
    assert.notEqual(envNameProblem(bad), null, bad);
  }
});

test("a refused name says why in plain words", () => {
  assert.equal(envNameProblem(""), "Name the variable.");
  assert.match(envNameProblem("api_url")!, /capital letters/);
  assert.equal(envNameProblem("APP_DB_PASSWORD"), "That name reads as a secret’s. Use project secrets for secret values.");
  assert.equal(envNameProblem("VITE_"), "Add a name after the prefix.");
  assert.equal(envNameProblem("DATABASE_URL"), ENV_RULE);
  assert.match(ENV_RULE, /NODE_ENV, PORT/);
  assert.doesNotMatch(ENV_RULE, /[!—]/);
});

test("a variable's value is one bounded line that isn't plainly a secret", () => {
  for (const good of ["development", "", "postgres://localhost:5432/dev", "550e8400-e29b-41d4-a716-446655440000", "https://example.supabase.co"]) {
    assert.equal(envValueProblem(good), null, good);
  }
  assert.equal(envValueProblem("a\nb"), "Keep the value on one line.");
  assert.equal(envValueProblem("x".repeat(1_001)), "Keep the value to 1,000 characters.");
  for (const secret of ["postgres://app:hunter2@db.example.com/prod", "Kx8pQ2mZr7Tn4Vb9Wc3Yd6Fh1Jk5Ls0N"]) {
    assert.equal(envValueProblem(secret), "This looks like a secret. Use project secrets for secret values.");
  }
});

test("a project's variables read by name, with older names marked and nothing malformed kept", () => {
  const env = parseTeamEnv({ project: P1, revision: "ab", canEdit: true, variables: [
    { name: "NODE_ENV", value: "development", setByName: "Olive", updatedAt: "2026-12-19T10:00:00Z" },
    { name: "DATABASE_URL", value: "postgres://localhost/dev" },
    { name: "NODE_ENV", value: "again" }, { name: "lower", value: "x" }, { name: "PORT", value: 3000 }, null,
  ] });
  assert.equal(env.canEdit, true);
  assert.equal(env.revision, "ab");
  assert.deepEqual(env.variables.map((v) => [v.name, v.value, v.retired]), [["NODE_ENV", "development", false], ["DATABASE_URL", "postgres://localhost/dev", true]]);
  assert.equal(env.variables[0]!.setByName, "Olive");
  assert.deepEqual(parseTeamEnv(null), { variables: [], canEdit: false, revision: null });
});

const prompt = (overrides: Record<string, unknown>) => ({ id: P1, share: OLIVE, kind: "prompt", name: "Review", latest: 2, archived: false,
  body: "Review this change", authorName: "Olive", approvedByName: "Mira", savedAt: "2026-12-19T10:00:00Z", ...overrides });

test("a team's prompts keep the live ones and open proposals, and what the person may do", () => {
  const read = parseTeamPrompts({
    prompts: [prompt({ id: P2, kind: "instruction", name: "Style", body: "Plain words" }), prompt({ id: P1.toUpperCase() }),
      prompt({ id: P3, archived: true }), prompt({ id: "nope" }), prompt({ kind: "skill" }), prompt({ latest: 0 }), null],
    proposals: [
      { id: X1, prompt: P1, base: 2, kind: "prompt", name: "Review", body: "Review it carefully", state: "open", proposedBy: OLIVE, proposedByName: "Olive" },
      { id: X1, prompt: P1, base: 2, kind: "prompt", name: "Review", body: "x", state: "declined" },
      { id: X1, prompt: P1, base: -1, kind: "prompt", name: "x", body: "x", state: "open" },
    ],
    canPropose: true, canSave: false,
  });
  assert.deepEqual(read.prompts.map((p) => [p.id, p.kind, p.name]), [[P2, "instruction", "Style"], [P1, "prompt", "Review"]]);
  assert.equal(read.proposals.length, 1);
  assert.equal(read.proposals[0]!.proposedByName, "Olive");
  assert.equal(read.canPropose, true);
  assert.equal(read.canSave, false);
  assert.deepEqual(parseTeamPrompts(undefined), { prompts: [], proposals: [], canPropose: false, canSave: false });
  assert.equal(parseSavedPrompt({ prompt: prompt({}), created: true })!.latest, 2);
  assert.equal(parseSavedPrompt({}), null);
  assert.equal(parseProposal({ proposal: { id: X1, prompt: P1, base: 0, kind: "instruction", name: "New", body: "b", state: "withdrawn" } })!.state, "withdrawn");
});

test("a prompt's words are checked with the server's bounds before they're sent", () => {
  assert.equal(promptProblem("  ", "b"), "Give the prompt a name.");
  assert.equal(promptProblem("x".repeat(81), "b"), "Keep the name to 80 characters.");
  assert.equal(promptProblem("n", " \n "), "Write what the prompt says.");
  assert.equal(promptProblem("n", "é".repeat(4_001)), "Keep the prompt to 4,000 characters.");
  assert.equal(promptProblem("n", "é".repeat(4_000)), null);
  assert.equal(promptProblem("n", "a\u0000b"), "Take out the special characters, then try again.");
  assert.equal(promptProblem("n", "a\r\nb\tc"), null);
  assert.deepEqual(promptWords("  Code   review ", "Line one\r\nLine two\n"), { name: "Code review", body: "Line one\nLine two" });
});

test("the composer's slash offers the team's prompts by name and puts the chosen one's words in place", () => {
  const prompts = parseTeamPrompts({ prompts: [prompt({ id: P2, kind: "instruction", name: "Style" }), prompt({ id: P1, name: "Review" }),
    prompt({ id: P3, name: "Write a test" })] }).prompts;
  assert.deepEqual(slashPrompts(prompts, "").map((p) => p.name), ["Review", "Write a test"]);
  assert.deepEqual(slashPrompts(prompts, "te").map((p) => p.name), ["Write a test"]);
  assert.deepEqual(slashPrompts(prompts, "r").map((p) => p.name), ["Review", "Write a test"]);
  assert.deepEqual(slashPrompts(prompts, "sty"), []);
  assert.deepEqual(slashAt("/rev", 4), { start: 0, query: "rev" });
  assert.deepEqual(slashAt("Please /", 8), { start: 7, query: "" });
  assert.equal(slashAt("src/app", 7), null);
  assert.equal(slashAt("/rev now", 8), null);
  assert.equal(slashAt("a/b", 3), null);
  assert.deepEqual(insertPrompt("Please /rev then", { start: 7, query: "rev" }, "Review this change"), { value: "Please Review this change then", caret: 25 });
});

test("team setup's refusals read in words, and an older server's leaves the feature out", () => {
  assert.equal(teamSetupWords({ reason: "team_prompt_own_proposal" }), "Someone else decides your own proposal.");
  assert.equal(teamSetupWords({ reason: "secret_in_value" }), "This looks like a secret. Use project secrets for secret values.");
  assert.equal(teamSetupWords("team_env_name_reserved"), ENV_RULE);
  assert.equal(teamSetupWords({ reason: "something_new" }), null);
  for (const code of ["invalid_team_prompt", "team_prompt_not_found", "team_prompt_approvers_only", "team_prompt_editors_only",
    "team_prompt_changed", "too_many_team_prompts", "too_many_team_prompt_versions", "team_prompt_name_taken", "team_prompt_proposal_not_found",
    "team_prompt_own_proposal", "team_prompt_proposal_closed", "team_prompt_archived", "invalid_team_env", "team_env_approvers_only",
    "too_many_team_env", "team_env_name_reserved", "team_env_project_not_found", "team_env_secret_name", "secret_in_text", "secret_in_value"]) {
    const words = teamSetupWords({ reason: code });
    assert.ok(words && !/[!—]/.test(words) && !words.includes(code), code);
  }
  assert.ok(notOnServer({ reason: "unknown_action" }) && notOnServer({ reason: "invalid_action" }));
  assert.ok(!notOnServer({ reason: "team_prompt_not_found" }));
});

test("Settings › Team setup lists each team once with its projects, in the order they came", () => {
  const link = (share: string, project: string, title: string) => ({ share, project, name: project, teamTitle: title, role: "editor" });
  const teams = teamsOf([link("s1", "web", "Northwind"), link("s2", "api", ""), link("s1", "docs", "Northwind")]);
  assert.deepEqual(teams.map((t) => [t.share, t.title, t.projects.map((p) => p.project)]), [["s1", "Northwind", ["web", "docs"]], ["s2", "Team", ["api"]]]);
});
