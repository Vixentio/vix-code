import assert from "node:assert/strict";
import { test } from "node:test";

import { partlyPublished, type PartView } from "../src/model/across.ts";
import { publishedCommit } from "../src/model/disk.ts";
import { parsePublishPreflight, publishHoldupInfo } from "../src/model/host.ts";
import { hasResult, mayClose, replyDraft } from "../src/model/issueReply.ts";
import { allPublished, checkedPublication, followUpReady, followUpWords, takesFollowUp } from "../src/model/publication.ts";
import { siteOf } from "../src/model/pushOnly.ts";
import { needsYouItems, summariseRequest } from "../src/model/request.ts";
import { parseSaved } from "../src/model/restore.ts";
import { createStore, type Ports } from "../src/store.ts";
import { pullRequestRows, requestRows } from "../src/ui/taskRows.ts";

const branch = "vixentio/refund-1a2b";
const page = "https://bitbucket.org/acme/web/pull-requests/new?source=vixentio%2Frefund-1a2b";
const files = [{ path: "a.ts", change: "modified", added: 1, removed: 0 }];
const setup = { remoteHost: "bitbucket.org", gitHubStatus: "ready", usesSSH: true, blocker: null, codeHost: "bitbucket", branch, requiredChecks: [], files };

test("Bitbucket and Azure DevOps are read from the preflight, and git's own sign-in is what's missing there", () => {
  assert.equal(parsePublishPreflight(setup).codeHost, "bitbucket");
  assert.equal(parsePublishPreflight({ ...setup, codeHost: "gitea" }).codeHost, undefined);
  assert.equal(checkedPublication({ ...setup, codeHost: "azureDevOps", gitHubStatus: "unavailable" }).error, "Couldn’t confirm that Azure DevOps is ready.");
  const info = publishHoldupInfo("signed_out", "dev.azure.com", "azureDevOps");
  assert.deepEqual([info.title, info.recovery, info.canRecheck], ["Sign git in to Azure DevOps to finish publishing", null, true]);
  assert.match(info.detail, /git push --dry-run origin HEAD/);
  // An engine without it keeps today's words.
  assert.equal(publishHoldupInfo("signed_out", "bitbucket.org").title, "Publish doesn’t work with Bitbucket");
});

test("a pushed branch is never called a pull request, opens the site's page, and takes a follow-up", async () => {
  const opened: string[] = [], pulls: string[] = [];
  let commits = 0;
  const store = createStore({
    now: () => 100, newID: () => "t1",
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    engineStatus: async () => ({ state: "ready", message: null, features: { publish: "available", publishFollowUp: "available", pushOnlyPublish: "available" } }),
    listProjects: async () => [{ id: "p1", name: "web", root: "/work/web" }],
    workList: async () => ({ work: [] }),
    start: async () => ({ branch: "main" }),
    steer: async () => ({}),
    publishing: {
      preflight: async () => setup,
      publish: async () => ({ branch, head: `c${++commits}`, commits, newPullRequest: { url: page, base: "main" } }),
      open: async (url: string) => { pulls.push(url); },
      openNew: async (url: string) => { opened.push(url); },
    },
  } as unknown as Ports);
  await store.load();
  const id = await store.startThread({ id: "p1", name: "web", root: "/work/web" }, "Refund an order", "auto");
  const request = () => store.get().requests[id]!;
  const publication = () => request().publication!;
  store.notification("thread.task", { thread: id, status: "needsReview", files: 1 });
  await store.review(id);
  await store.publish(id);

  assert.equal(publication().pullRequest, undefined);
  assert.deepEqual(publication().pushed, { url: page, base: "main", branch, head: "c1", commits: 1 });
  assert.equal(siteOf(publication().pushed!), "Bitbucket");
  const { state, detail } = summariseRequest(request());
  assert.deepEqual([state.word, detail], ["Pushed", "Branch pushed to Bitbucket"]);
  assert.equal(needsYouItems(request()).length, 0);
  assert.ok(allPublished(request()));
  assert.equal(publishedCommit(request()), "c1");
  // Tasks lists the request with its branch, and no pull request.
  assert.deepEqual(pullRequestRows([request()], []), []);
  assert.equal(requestRows([request()], [], null)[0]?.branch, branch);
  await store.openPullRequest(id);
  assert.deepEqual([opened, pulls], [[page], []]);
  // What was published can't be edited or sent again.
  store.editPublication(id, { title: "Other" });
  await store.publish(id);
  assert.deepEqual([publication().title, commits], ["Refund an order", 1]);
  // It's the same after a restart.
  const saved = parseSaved(JSON.parse(JSON.stringify(request())), 100);
  assert.deepEqual(saved?.publication?.pushed, publication().pushed);

  // The issue: Vix Code can say where the change is, and never offers to close it.
  const issue = { source: "github" as const, repo: "acme/web", number: 4, title: "Refunds" };
  const from = { ...request(), issue } as ReturnType<typeof request>;
  assert.ok(hasResult(from) && !mayClose(from, "merged"));
  assert.equal(replyDraft(from, null), `The change for this is on the branch ${branch}.`);

  // Beside another project of the same change, it counts as published and says how.
  const view = (each: ReturnType<typeof request> | null, projectName: string): PartView => ({ part: { request: projectName, projectId: projectName, projectName }, request: each, here: false });
  const partly = partlyPublished([view(request(), "web"), view({ ...request(), publication: undefined }, "api")]);
  assert.equal(partly?.words, "web (branch pushed to Bitbucket) is published and stays so. api isn’t published yet.");
  assert.deepEqual(partly?.left.map((each) => each.part.projectName), ["api"]);

  assert.ok(takesFollowUp(request(), request().lanes[0]!, true));
  assert.equal(await store.steer(id, "Fix the rounding"), true);
  assert.equal(followUpWords(publication()), "A follow-up is under way. When it’s done, publish it here to add one commit to the pushed branch.");
  store.notification("thread.task", { thread: id, status: "needsReview", state: "readyForReview", files: 1 });
  await store.checkPublish(id);
  assert.ok(followUpReady(publication()));
  assert.equal(followUpWords(publication()), "Adds 1 changed file to the pushed branch as one commit.");
  await store.publish(id);
  assert.deepEqual([publication().status, publication().followUp, publication().pushed?.head, publication().pullRequest], ["published", undefined, "c2", undefined]);
});
