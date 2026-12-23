// Development only: preview fixtures for Cloud Environment settings, New request failed-env warning, cloud run
// environment links, and Event triggers for routines (GitHub events, webhooks, one-time secrets, deliveries).

import type { Store } from "../store.ts";

const SHARE_ACME = "11111111-1111-4111-8111-111111111111";
const PROJ_WEB = "22222222-2222-4222-8222-222222222222";
const ADA = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const MIRA = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const BUILD_OK = "eeee0000-1111-4111-8111-000000000001";
const BUILD_FAIL = "eeee0000-1111-4111-8111-000000000002";
const T_ISSUE = "bbbb0000-cccc-4ccc-8ccc-000000000001";
const T_CI = "bbbb0000-cccc-4ccc-8ccc-000000000002";
const T_REVIEW = "bbbb0000-cccc-4ccc-8ccc-000000000003";
const T_WEBHOOK = "bbbb0000-bbbb-4bbb-8bbb-000000000003";
const E1 = "ffff0000-cccc-4ccc-8ccc-000000000001";
const E2 = "ffff0000-cccc-4ccc-8ccc-000000000002";
const E3 = "ffff0000-cccc-4ccc-8ccc-000000000003";
const E4 = "ffff0000-cccc-4ccc-8ccc-000000000004";
const WORK_1 = "dddd0000-aaaa-4aaa-8aaa-000000000101";
const DEMO_SECRET = "vxr_previewSecretExampleOnlyNeverUsedInProd1234";
const WEBHOOK_BASE = "https://api.vixentio.test/functions/v1/routine-webhook";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

function params() {
  return new URLSearchParams(location.search);
}

export function cloudEnvPreviewRole(): string | null {
  const mode = params().get("cloudenv");
  if (mode) return mode === "readonly" ? "editor" : "owner";
  if (params().get("triggers") === "readonly") return "viewer";
  return null;
}

export function triggersPreviewMode(): string | null {
  return params().get("triggers");
}

function environmentAnswer(project: string) {
  const mode = params().get("cloudenv") ?? "owner";
  if (mode === "empty") {
    return {
      environment: {
        project,
        installSteps: [],
        envNames: [],
        missingNames: [],
        services: [],
        idleSleepMinutes: 10,
        idleSleepDefault: true,
        suggested: null,
        updatedBy: null,
        updatedByName: null,
        updatedAt: null,
        template: null,
        lastBuild: null,
        templatesAvailable: true,
        sleepAvailable: true,
      },
    };
  }
  if (mode === "failed") {
    return {
      environment: {
        project,
        installSteps: ["npm ci", "npm run build"],
        envNames: ["DATABASE_URL"],
        missingNames: [],
        services: ["postgres"],
        idleSleepMinutes: 15,
        idleSleepDefault: false,
        suggested: null,
        updatedBy: ADA,
        updatedByName: "Ada",
        updatedAt: hoursAgo(2),
        template: null,
        lastBuild: {
          build: BUILD_FAIL,
          state: "failed",
          failure: "install_failed",
          failedStep: 2,
          startedBy: ADA,
          startedByName: "Ada",
          startedAt: hoursAgo(1),
          finishedAt: hoursAgo(0.9),
          costMilli: 3_200,
        },
        templatesAvailable: true,
        sleepAvailable: true,
      },
    };
  }
  return {
    environment: {
      project,
      installSteps: ["npm ci", "npm run build"],
      envNames: ["DATABASE_URL", "STRIPE_TEST_KEY"],
      missingNames: ["STRIPE_TEST_KEY"],
      services: ["postgres", "redis"],
      idleSleepMinutes: 15,
      idleSleepDefault: false,
      suggested: mode === "owner" ? {
        installSteps: ["pnpm install --frozen-lockfile", "pnpm run build"],
        envNames: ["DATABASE_URL", "REDIS_URL"],
        services: ["postgres", "redis"],
        at: hoursAgo(5),
      } : null,
      updatedBy: ADA,
      updatedByName: "Ada",
      updatedAt: hoursAgo(4),
      template: {
        build: BUILD_OK,
        sizeBytes: 1_420_000_000,
        expiresAt: hoursAgo(-140),
        stepSeconds: [19, 44],
        builtBy: ADA,
        builtByName: "Ada",
        builtAt: hoursAgo(3),
        costMilli: 12_500,
        usable: true,
        stale: false,
      },
      lastBuild: null,
      templatesAvailable: true,
      sleepAvailable: true,
    },
  };
}

function triggersAnswer(mode: string) {
  const readOnly = mode === "readonly";
  const empty = mode === "empty";
  const noRepo = mode === "norepo";
  return {
    repository: noRepo ? null : "acme/web",
    canEdit: !readOnly,
    canAutoStart: false,
    webhookBase: WEBHOOK_BASE,
    triggers: empty ? [] : [
      ...(noRepo ? [] : [
        {
          id: T_ISSUE,
          kind: "github_issue",
          enabled: true,
          owner: ADA,
          ownerName: "Ada",
          config: { label: "vixentio", mentions: true },
          autoStart: null,
          pausedReason: null,
          lastFiredAt: hoursAgo(3),
          today: { made: 2, skipped: 1 },
        },
        {
          id: T_CI,
          kind: "ci_failure",
          enabled: true,
          owner: MIRA,
          ownerName: "Mira Santos",
          config: { branches: "vixentio" },
          autoStart: { target: "cloud", capMilli: 200_000 },
          pausedReason: null,
          lastFiredAt: hoursAgo(6),
          today: { made: 1, skipped: 0 },
        },
        {
          id: T_REVIEW,
          kind: "review_comments",
          enabled: false,
          owner: ADA,
          ownerName: "Ada",
          config: { includeComments: true },
          autoStart: null,
          pausedReason: null,
          pausedBy: ADA,
          pausedByName: "Ada",
          lastFiredAt: hoursAgo(28),
          today: { made: 0, skipped: 0 },
        },
      ]),
      {
        id: T_WEBHOOK,
        kind: "webhook",
        enabled: true,
        owner: ADA,
        ownerName: "Ada",
        hasSecret: true,
        config: { title: "Failed deploy follow-up", brief: "Inspect the failing deploy and open a fix." },
        autoStart: null,
        pausedReason: null,
        lastFiredAt: hoursAgo(1),
        today: { made: 1, skipped: 1 },
      },
    ],
    events: empty ? [] : [
      {
        id: E1,
        trigger: T_ISSUE,
        kind: "github_issue",
        outcome: "created",
        start: "started",
        source: { label: "#142" },
        work: WORK_1,
        workTitle: "Fix invoice rounding on zero-tax EU orders",
        at: hoursAgo(3),
      },
      {
        id: E2,
        trigger: T_WEBHOOK,
        kind: "webhook",
        outcome: "already_open",
        source: { label: "Failed deploy follow-up" },
        at: hoursAgo(1),
      },
      {
        id: E3,
        trigger: T_ISSUE,
        kind: "github_issue",
        outcome: "refused",
        code: "trigger_actor_not_linked",
        source: { label: "#145" },
        at: hoursAgo(5),
      },
      {
        id: E4,
        trigger: T_CI,
        kind: "ci_failure",
        outcome: "rate_limited",
        code: "team_rate_limited",
        source: { label: "ci: test" },
        at: hoursAgo(8),
      },
    ],
    protocol: 1,
  };
}

/** Handles cloud environment and event trigger preview backend calls, or returns undefined for other actions. */
export function previewCloudEnv(fn: unknown, body: Record<string, unknown>): unknown {
  if (fn !== "sharing") return undefined;
  const action = String(body.action ?? "");
  if (action === "cloudEnvironmentRead") {
    return environmentAnswer(String(body.project ?? PROJ_WEB));
  }
  if (action === "cloudEnvironmentSet") {
    return {
      environment: {
        ...environmentAnswer(String(body.project ?? PROJ_WEB)).environment,
        installSteps: Array.isArray(body.installSteps) ? body.installSteps : [],
        envNames: Array.isArray(body.envNames) ? body.envNames : [],
        services: Array.isArray(body.services) ? body.services : [],
        idleSleepMinutes: body.idleSleepMinutes === null ? 10 : Number(body.idleSleepMinutes ?? 10),
        idleSleepDefault: body.idleSleepMinutes === null,
        updatedAt: new Date().toISOString(),
      },
    };
  }
  if (action === "cloudTemplateBuild") {
    return {
      build: BUILD_OK,
      created: true,
      environment: {
        ...environmentAnswer(String(body.project ?? PROJ_WEB)).environment,
        lastBuild: {
          build: BUILD_OK,
          state: "building",
          failure: null,
          failedStep: null,
          startedBy: ADA,
          startedByName: "Ada",
          startedAt: new Date().toISOString(),
        },
      },
    };
  }
  if (action === "cloudRunPowerRead") {
    return {
      power: {
        run: String(body.run ?? BUILD_OK),
        power: "awake",
        sleepCapable: true,
        // `&live=…`: the run has a live preview to open (preview/browser.ts answers it).
        previewAvailable: params().has("live"),
        awakeSeconds: 215,
        timeoutSeconds: 3600,
        sessions: 1,
        fromTemplate: true,
        idleSleepMinutes: 15,
        costMilli: null,
        canWake: false,
      },
    };
  }
  const trigMode = triggersPreviewMode();
  if (trigMode) {
    if (action === "triggerList") return triggersAnswer(trigMode);
    if (action === "routineWebhookRotate") {
      return {
        trigger: {
          id: String(body.routine ?? T_WEBHOOK),
          kind: "webhook",
          enabled: true,
          owner: ADA,
          ownerName: "Ada",
          hasSecret: true,
          config: { title: "Failed deploy follow-up", brief: "Inspect the failing deploy and open a fix." },
        },
        secret: DEMO_SECRET,
        webhookBase: WEBHOOK_BASE,
      };
    }
  }
  return undefined;
}

/** Opens the requested preview state for cloud environment / triggers screenshots. */
export async function applyCloudEnvPreview(store: Store): Promise<void> {
  const mode = params().get("triggers");
  if (mode) {
    await store.bots.load();
    store.show({ kind: "bots", select: `triggers:${SHARE_ACME}:${PROJ_WEB}` });
    await store.routineTriggers.load(SHARE_ACME, PROJ_WEB, true);
    if (mode === "secret") {
      const trig = store.get().routineTriggers.projects[`${SHARE_ACME}:${PROJ_WEB}`]?.data?.triggers.find((t) => t.kind === "webhook");
      if (trig) await store.routineTriggers.rotateSecret(SHARE_ACME, PROJ_WEB, trig);
    }
  }
}
