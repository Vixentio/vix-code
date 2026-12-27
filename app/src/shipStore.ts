// Each pull request has one watcher. Its progress lives in the request snapshot, with a stop the person hasn't dealt
// with. Restoring a snapshot never creates a watcher or grants permission to act without a press of Continue.

import { baseName, conflictSteer, MERGE_METHODS, parsePullPage, type PullPage } from "./model/pullPage.ts";
import { followUpAsk, followUpOffer, savedCloudRound, type CloudRound, type FollowUpOffer } from "./model/cloudRounds.ts";
import { startCloudRound } from "./model/cloud.ts";
import { cloudWords } from "./model/cloudWords.ts";
import { followUpsHere, reviewsHere, updatesBranchHere } from "./model/engineFeatures.ts";
import { allPublished, followUpReady, reviewable, takesFollowUp, writers, type BranchUpdate } from "./model/publication.ts";
import {
  askedOf, laneNow, mostRounds, newShip, pullLane, pullLanes, ROUND_LIMIT, shipEnded, shipPublished, watchedOnly, watchShip, type CloudRounds, type CloudStanding, type Ship,
  type ShipRound, type ShipSettings,
} from "./model/shipIt.ts";
import { shownTurn } from "./model/turns.ts";
import { localReview, reviewHolds, reviewStop, REVIEW_UNREAD } from "./model/localReview.ts";
import { reviewRule, teamProjectOf } from "./model/teamReview.ts";
import type { Request } from "./model/request.ts";
import { type Snapshot } from "./model/restore.ts";
import { resumable } from "./model/request.ts";
import type { Ports, State } from "./store.ts";

export type Ships = Record<string, Ship>;
/** `sent`: the rounds' reasons as builds before Keep it moving saved them. */
type SavedShip = Ship & { sent?: unknown };
type SavedRequest = Request & { shipProgress?: SavedShip[] };

export function withShips(snapshot: Snapshot, ships: Ships): Snapshot {
  const active = Object.values(ships).filter(ship => ship.phase !== "merged");
  return { ...snapshot, requests: snapshot.requests.map((request: SavedRequest) => {
    const { shipProgress: _old, ...rest } = request;
    const shipProgress = active.filter(ship => ship.request === request.id);
    return shipProgress.length ? { ...rest, shipProgress } : rest;
  }) };
}

const validHead = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? value as Record<string, unknown> : {});
const line = (value: unknown): value is string => typeof value === "string" && value.length <= 2000;

/** The rounds as they were listed; anything unreadable leaves out only itself. */
function savedRounds(saved: SavedShip): ShipRound[] {
  if (!Array.isArray(saved.history)) {
    return Array.isArray(saved.sent) ? saved.sent.filter(line).slice(0, ROUND_LIMIT).map(reason => ({ reason, result: "" })) : [];
  }
  return saved.history.slice(0, ROUND_LIMIT).filter(round => line(round?.reason) && line(round.result)).map(round => ({
    reason: round.reason, result: round.result,
    ...(validHead(round.commit) ? { commit: round.commit } : {}),
    ...(Array.isArray(round.files) ? { files: round.files.filter(file => line(file?.path)) } : {}),
    ...(line(round.turn?.thread) && Number.isInteger(round.turn.number) ? { turn: round.turn } : {}),
  }));
}

export function pausedShips(requests: SavedRequest[]): Ships {
  const ships: Ships = {};
  for (const request of requests) {
    if (!Array.isArray(request.shipProgress)) continue;
    for (const saved of request.shipProgress) {
      if (!saved || saved.request !== request.id || typeof saved.url !== "string" || !pullLanes(request, saved.url).length ||
          !Number.isInteger(saved.rounds) || saved.rounds < 0 || saved.rounds > ROUND_LIMIT ||
          !validHead(saved.expectedHead) || (saved.steeredAt !== null && saved.steeredAt !== saved.expectedHead)) continue;
      const settings = saved.settings;
      if (!settings || (settings.method !== null && !MERGE_METHODS.includes(settings.method))) continue;
      const input = saved.roundInput;
      const rounds = mostRounds(settings);
      const merging = saved.merging;
      const stopped = saved.phase === "stopped" && line(saved.words);
      const cloudRound = savedCloudRound(saved.cloudRound);
      ships[saved.url] = {
        ...newShip(saved.url, request.id, { method: settings.method, mergeWhenReady: settings.mergeWhenReady === true,
          publishRounds: settings.publishRounds === true, rounds, ...(settings.cloudRounds === true ? { cloudRounds: true } : {}) }),
        ...(stopped ? { phase: "stopped", words: saved.words }
          : { phase: "paused", words: watchedOnly(request, saved.url) && settings.cloudRounds !== true ? "Paused, continue?" : `Paused, continue? ${saved.rounds} of ${rounds} rounds used.` }),
        expectedHead: saved.expectedHead, rounds: saved.rounds, steeredAt: saved.steeredAt, history: savedRounds(saved),
        priorHead: validHead(saved.priorHead) ? saved.priorHead : undefined,
        // Without it, what was said while Vix Code was closed counts as old; an older build never saved it.
        since: line(saved.since) ? saved.since : undefined,
        answered: Array.isArray(saved.answered) ? saved.answered.filter(id => Number.isInteger(id)) : undefined,
        failures: Object.fromEntries(Object.entries(record(saved.failures)).filter((entry): entry is [string, string] => line(entry[1]))),
        merging: merging && line(merging.base) && validHead(merging.commit) ? merging : undefined,
        merges: Number.isInteger(saved.merges) ? saved.merges : 0,
        roundInput: input && typeof input.thread === "string" && typeof input.message === "string" ? input : undefined,
        ...(cloudRound && cloudRound.head === saved.expectedHead && !stopped ? { cloudRound } : {}),
      };
    }
  }
  return ships;
}

export function createShips(
  ports: Ports,
  read: () => State,
  set: (ships: Ships) => void,
  deps: {
    steer(thread: string, text: string): Promise<boolean>;
    resume(thread: string): Promise<boolean>;
    checkPublish(id: string): Promise<void>;
    publish(id: string, round?: { url: string; head: string }): Promise<void>;
    updateBranch(id: string, base: string): Promise<BranchUpdate>;
    /** Writes the requests, with every watcher's progress, now. */
    save(): Promise<void>;
    /** Moves a cloud lane on to its next run, and watches it. */
    nextRun(thread: string, run: unknown, words: string): void;
    publishCloud(thread: string): Promise<boolean>;
  },
) {
  const watches = new Map<string, ReturnType<typeof watchShip>>();
  const { schedule = setTimeout, cancel = clearTimeout } = ports.watchTimers ?? {};
  const put = (ship: Ship) => set({ ...read().ships, [ship.url]: ship });
  const lane = (ship: Ship) => {
    const request = read().requests[ship.request];
    if (!request) return undefined;
    // The lane its round went to: a conflict may be in another agent's files than the followed one's.
    const thread = read().ships[ship.url]?.roundInput?.thread;
    return (thread ? pullLanes(request, ship.url).find(other => other.threadId === thread) : undefined) ?? pullLane(request, ship.url);
  };
  const lastMessage = (thread: string) => {
    const said = Object.values(read().requests).flatMap(request => request.lanes).find(other => other.threadId === thread)?.thread?.items
      .findLast(item => item.kind === "you");
    return said ? { thread, message: said.id } : null;
  };

  async function checkTeam(request: Request) {
    const team = request.localTeam;
    if (!team) return;
    // The engine's answer is the server's own about this very result, asked now (`macReviewV1`). `none`: this lane isn't
    // covered (an older server, several writers), so the project's switch decides as before.
    const lanes = writers(request), ask = ports.publishing?.review;
    if (ask && lanes.length === 1 && reviewsHere(read().engine)) {
      const review = localReview(await ask(lanes[0]!.threadId));
      if (!review || reviewHolds(review)) throw new Error(review ? reviewStop(review) : REVIEW_UNREAD);
      if (review.state !== "none") return;
    }
    const call = ports.sharing;
    if (call && team.status === "shared" && read().account?.signedIn && !read().localOnly) {
      const project = await call("agentChangeSettings", { share: team.share, project: team.project }).then(teamProjectOf).catch(() => null);
      const rule = project ? await call("reviewRuleRead", { project }).then(answer => reviewRule(answer, project)).catch(() => null) : null;
      if (rule?.required === false) return;
    }
    throw new Error("Check the team’s review rule before publishing in Review.");
  }

  function ownRound(round: Ship, page: PullPage) {
    const request = read().requests[round.request];
    const input = round.roundInput;
    const writer = request && input ? pullLanes(request, round.url).find(other => other.threadId === input.thread) : undefined;
    const pull = request?.publication?.pullRequest;
    if (!request || !writer || !input || writer.threadId !== input.thread ||
        writer.thread?.items.findLast(item => item.kind === "you")?.id !== input.message ||
        !takesFollowUp(request, writer, followUpsHere(read().engine)) || !reviewable(request) ||
        !request.publication?.followUp || !pull || pull.url !== page.url || pull.number !== page.number ||
        pull.head !== page.headSha || pull.branch !== page.head || round.expectedHead !== page.headSha ||
        !writers(request).some(other => other.threadId === input.thread) ||
        writers(request).some(other => other.threadId !== input.thread && other.thread?.task?.status !== "complete")) {
      throw new Error("The request or its instructions changed. Publish the fix in Review.");
    }
    return request;
  }

  /** Why the round's preflight doesn't let it be pushed, in words for the page. */
  function publishRefusal(publication: NonNullable<Request["publication"]>) {
    const left = publication.merge?.conflicts ?? [];
    if (left.length) return { reason: "conflictMarkers", message: `conflict markers are still in ${left.slice(0, 3).join(", ")}${left.length > 3 ? ` and ${left.length - 3} more` : ""}.` };
    if (publication.preflight?.blocker === "signed_out") return new Error("GitHub sign-in failed. Sign in with gh, then turn it on again.");
    if (publication.status === "ready" && !publication.files?.length) return new Error("the agent changed no files. Read its answer in the request.");
    return new Error(publication.error ?? "Check the changes in Review.");
  }

  /** Where a round's cloud run is, from the lane that follows it. */
  function standing(ship: Ship, round: CloudRound & { run: string }): CloudStanding {
    const thread = lane(ship)?.thread;
    if (!thread?.cloud || thread.cloud.run !== round.run) return { state: "ended", why: "the round’s cloud run is gone. Check the request." };
    const of = `round ${ship.rounds}`;
    if (thread.cloud.ended) {
      const task = thread.task;
      if (task?.status === "stopped") return { state: "ended", why: `${of} was stopped before it added a commit.` };
      if (task?.status !== "failed") return { state: "ended", why: `${of} ended without adding a commit. Read it in the request.` };
      return { state: "ended", why: task.failure?.code === "host_too_old" ? cloudWords("host_too_old")
        : `${of} failed. ${task.failure?.message || "Read it in the request."}` };
    }
    const asked = askedOf([lane(ship)!]);
    if (asked) return { state: "open", phase: "waiting", words: `Waiting for your answer: ${asked}` };
    switch (thread.task?.attention) {
      case "readyToPublish": return { state: "publishable" };
      case "publishing": return { state: "open", phase: "publishing", words: `Publishing ${of}…` };
      case "reviewOnWeb":
      case "publishOnWeb": return { state: "open", phase: "waiting", words: `Round ${ship.rounds} is ready and waits for its review on the web.` };
      case "permission": return { state: "open", phase: "waiting", words: `Round ${ship.rounds} waits for an answer in the request.` };
      default: return { state: "open", phase: "working", words: `A cloud run is working on ${of} of ${mostRounds(ship.settings)}.` };
    }
  }

  function cloudRounds(ship: Ship): CloudRounds | undefined {
    const call = ports.sharing, thread = lane(ship), cloud = thread?.thread?.cloud;
    if (!call || !thread || !cloud) return undefined;
    // The lane's own agent: a round's run is the request's, so the lane's run stops naming it.
    const agent = thread.cloud?.agentId;
    return {
      newID: () => ports.newID().toLowerCase(),
      save: deps.save,
      async start(round) {
        const run = await startCloudRound(call, cloud.work, round, agent);
        deps.nextRun(thread.threadId, run, round.text);
        return run.id;
      },
      standing: (round) => standing(read().ships[ship.url] ?? ship, round),
      publish: () => deps.publishCloud(thread.threadId),
      head: async () => followUpOffer(await call("cloudFollowUpRead", followUpAsk(cloud.work, agent)))?.head ?? null,
    };
  }

  function begin(ship: Ship, resumeRound?: () => Promise<boolean>) {
    const github = ports.github;
    if (!github) return;
    watches.get(ship.url)?.stop();
    const watch = watchShip(ship, {
      resumeRound, cloud: cloudRounds(ship),
      async read(url) {
        const page = parsePullPage(await github.page(url));
        if (!page) throw { reason: "ghUnavailable", message: "Couldn’t read GitHub status." };
        return page;
      },
      lane: () => {
        const now = lane(ship);
        const request = read().requests[ship.request];
        const status = laneNow(now, !!now && (now.thread?.cloud ? !!ports.sharing && !!read().ships[ship.url]?.settings.cloudRounds
          : takesFollowUp(request, now, followUpsHere(read().engine))), allPublished(request));
        const question = request && askedOf(pullLanes(request, ship.url));
        const canUpdate = !!request && !request.cloud && updatesBranchHere(read().engine) && request.publication?.pullRequest?.url === ship.url;
        return {
          ...status, canUpdate, ...(question ? { question } : {}),
          // Publish can answer before the engine reports that the lane finished.
          ...(status.fixReady && !request?.publication?.followUp ? { fixReady: false } : {}),
        };
      },
      async steer(text, chosen) {
        const thread = chosen ?? lane(ship)?.threadId;
        if (!thread) return false;
        // The store appends our message synchronously, before the engine answers.
        const sent = deps.steer(thread, text);
        const mine = lastMessage(thread);
        if (!await sent) return false;
        const item = read().requests[ship.request]?.lanes.find(other => other.threadId === thread)?.thread?.items.find(entry => entry.id === mine?.message);
        return mine && item?.kind === "you" && item.text === text.trim() ? mine : true;
      },
      async update(page) {
        const request = read().requests[ship.request];
        if (!request || !page.base) throw new Error("GitHub doesn’t say which branch this pull request goes into.");
        // The team's rule is asked before anything moves, and again before it's pushed.
        if (read().ships[ship.url]?.settings.publishRounds) await checkTeam(request);
        const merged = await deps.updateBranch(request.id, page.base);
        const thread = merged.conflicts[0]?.thread ?? lane(ship)?.threadId ?? writers(request)[0]?.threadId;
        const input = thread ? lastMessage(thread) : null;
        if (!input) throw new Error("The request changed. Publish the merge in Review.");
        return { ...merged, input };
      },
      writers: async (url, logins) => {
        const answer: unknown = await github.writers(url, logins);
        if (!Array.isArray(answer)) throw { reason: "ghUnavailable", message: "Couldn’t read who can push to this repository." };
        return answer.filter((login): login is string => typeof login === "string");
      },
      async publish(round, page) {
        const request = ownRound(round, page);
        await deps.checkPublish(request.id);
        await checkTeam(request);
        if (watches.get(round.url) !== watch || !read().ships[round.url]?.settings.publishRounds) return;
        const current = ownRound(round, page);
        const publication = current.publication!;
        if (!followUpReady(publication) || publication.branch !== page.head) throw publishRefusal(publication);
        const turn = shownTurn(read().checkpoints[round.roundInput!.thread]?.turns);
        watch.changed({ files: publication.files ?? [], ...(turn && round.history.at(-1)?.result === "With the agent" ? { turn: { thread: round.roundInput!.thread, number: turn.number } } : {}) });
        await deps.publish(request.id, { url: round.url, head: page.headSha });
        const result = read().requests[request.id]?.publication;
        if (result?.status !== "published" || result.followUp || result.pullRequest?.url !== round.url ||
            !validHead(result.pullRequest.head) || result.pullRequest.head === page.headSha) {
          throw { reason: result?.reason, message: result?.error ?? "Couldn’t confirm the new commit. Check the pull request." };
        }
      },
      merge: (method, head) => github.merge(ship.url, method, head),
      log: (job) => github.checkLog(ship.url, job),
      change(next) {
        put(next);
        if (shipEnded(next)) watches.delete(next.url);
      },
      schedule(callback, ms) {
        const timer = schedule(callback, ms);
        return () => cancel(timer);
      },
      now: ports.now,
    });
    watches.set(ship.url, watch);
    put(ship);
    void watch.tick();
  }

  return {
    start(url: string, request: string, settings: ShipSettings, head: string) {
      if (!validHead(head)) return;
      begin({ ...newShip(url, request, settings), expectedHead: head });
    },
    resume(url: string) {
      const ship = read().ships[url];
      const request = ship && read().requests[ship.request];
      if (ship?.phase === "paused" && request && pullLanes(request, url).length) {
        const input = ship.roundInput;
        const writer = lane(ship);
        const interrupted = input && writer && resumable(writer) && writer.thread?.task?.state === "interrupted";
        const resume = interrupted ? async () => {
          const current = lane(ship);
          return current?.threadId === input.thread && current.thread?.task?.state === "interrupted" &&
            current.thread.items.findLast(item => item.kind === "you")?.id === input.message && deps.resume(input.thread);
        } : undefined;
        begin({ ...ship, phase: "watching", words: "Checking the pull request…" }, resume);
      }
    },
    stop(url: string) {
      watches.get(url)?.stop();
      watches.delete(url);
      const { [url]: _gone, ...rest } = read().ships;
      set(rest);
    },
    settings(url: string, settings: ShipSettings) {
      const watch = watches.get(url);
      if (watch) watch.settings(settings);
      else if (read().ships[url]) put({ ...read().ships[url]!, settings });
    },
    published(request: string, url: string, head?: string | null) {
      const ship = read().ships[url];
      if (ship?.request !== request || !validHead(head)) return;
      if (ship.phase === "paused") put(shipPublished(ship, head));
      else watches.get(url)?.published(head);
    },
    /**
     * "Resolve with the agent" and "Update branch", for one press: the newest base is merged into the lanes' copies.
     * Files with a conflict go to their own agent, and Review publishes them. Without one the merge is published now,
     * unless something else would go with it or the team reviews first.
     */
    async bringBaseIn(page: PullPage, id: string): Promise<{ words: string; review: boolean }> {
      if (!page.base) throw new Error("GitHub doesn’t say which branch this pull request goes into.");
      const base = baseName(page);
      const merged = await deps.updateBranch(id, page.base);
      if (merged.conflicts.length) {
        const sent = await Promise.all(merged.conflicts.map((lane) => deps.steer(lane.thread, conflictSteer(page, lane.files, read().asks))));
        if (sent.includes(false)) throw new Error("The conflicts are laid out in the agent’s copy, but it couldn’t take the instruction. Ask it in the request.");
        const files = merged.conflicts.reduce((sum, lane) => sum + lane.files.length, 0);
        return { words: `${base} is merged into the agent’s copy. ${files === 1 ? "1 file conflicts" : `${files} files conflict`}, and the agent is resolving ${files === 1 ? "it" : "them"}. Then publish it in Review.`, review: false };
      }
      if (merged.state === "upToDate" && !merged.unpublished) return { words: `This branch already has the newest ${base}.`, review: false };
      if (merged.unpublished || read().requests[id]?.localTeam) {
        return { words: `${base} is merged into the agent’s copy. Check it in Review, then publish it.`, review: true };
      }
      await deps.publish(id);
      const after = read().requests[id]?.publication;
      if (after?.status !== "published" || after.followUp) throw new Error(after?.error ?? "The merge wasn’t published. Check it in Review.");
      return { words: `Pushed one commit that merges ${base} into this branch.`, review: false };
    },
    /** Whether the server lets a cloud run add to this pull request; null when it doesn't offer that, or didn't say. */
    async cloudOffer(url: string, id: string): Promise<FollowUpOffer | null> {
      const request = read().requests[id];
      const from = request && pullLane(request, url);
      const work = from?.thread?.cloud?.work;
      if (!work || !ports.sharing || !read().account?.signedIn || read().localOnly) return null;
      return ports.sharing("cloudFollowUpRead", followUpAsk(work, from.cloud?.agentId)).then(followUpOffer).catch(() => null);
    },
    check(url: string) {
      void watches.get(url)?.tick();
    },
    seen(page: PullPage) {
      const ship = read().ships[page.url];
      // Nothing is left to say about a stop once the pull request ended.
      if (ship?.phase === "stopped" && (page.state === "merged" || page.state === "closed")) return this.stop(page.url);
      if (ship && ship.expectedHead !== page.headSha) void watches.get(page.url)?.tick();
    },
    show(ship: Ship) {
      put(ship);
    },
    dispose() {
      for (const watch of watches.values()) watch.stop();
      watches.clear();
    },
  };
}

export type ShipsApi = ReturnType<typeof createShips>;
