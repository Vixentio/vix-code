// From agents that are done to one app that was checked (model/finish.ts holds the states). Each agent works in a copy of
// its own; once all of them finished, the engine puts their work together in one more copy (`finishedAppV1`), starts its
// server and runs the project's checks there (`finishedChecksV1`). Where they changed the same place, or a check fails, one
// more agent, the final pass, gets everyone's work and settles it (`settlesV1`), at most twice; then the person is asked.
// The state is the request's own (`Request.finish`), so it is saved, shown and restored with it. Nothing here touches the
// person's folder or accepts anything.

import type { Failure } from "./ipc.ts";
import type { Attachment } from "./model/attachments.ts";
import { devServerTab } from "./model/browser.ts";
import { coordinatorActive } from "./model/coordinator.ts";
import { laneFeature } from "./model/engineFeatures.ts";
import { allFindings, concluded, type Finding, forFinalPass, heldBy, holdsUp, inOneMessage, moveTo, repairBrief, settling } from "./model/findings.ts";
import { aloneAt, changedNow, exchangeAt, exchangeNow, lanesNow, stillOut, wasCut, withoutStopped, work } from "./model/exchange.ts";
import {
  base, broken, failures, finalPass, finishOf, finishStep, fixBrief, goOnBrief, isOver, making, outside, parseChecks, passFits, passInHand, passing, rested, ROUNDS, settleBrief, told, together, triesOf, tryBrief,
  unsolved, verdicts, version, wrongPackages, type Finish, type FinishPage, type FinishPhase, type FinishStep,
} from "./model/finish.ts";
import { writers } from "./model/publication.ts";
import { contenders } from "./model/race.ts";
import { beingPlanned, cutShort, isFinalPass, laneStage, setAside, type Lane, type Request } from "./model/request.ts";
import type { Ports, State } from "./store.ts";

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const unfit = (files: readonly string[]) => `Changes in ${some(files)} don’t fit together.`;
const some = (files: readonly string[]) => files.slice(0, 3).join(", ") + (files.length > 3 ? ` and ${files.length - 3} more` : "");

export function createFinishedApps(
  ports: Pick<Ports, "finishedApp" | "newID">,
  read: () => Pick<State, "requests" | "engine" | "environments" | "browser">,
  hooks: {
    save(request: Request): void;
    /** Starts the lanes of a request that can start. */
    start(request: string): void;
    /** A step it reached, for Diagnostics. */
    note(step: FinishStep): void;
    /** What agents said of a review's findings was read and taken further: true while somebody is at one. */
    reviewed(id: string): boolean;
    now(): number;
    /** The request as it is once its work goes on: nothing of Review's stands. */
    reopened(request: Request): Request;
    /** A message of Vix Code's own to an agent; false when it couldn't go. */
    tell(thread: string, words: string): Promise<boolean>;
    stopAgent(thread: string): void;
    /** Its server's states are to be shown from now on. */
    adopt(app: string): void;
    /** Stops an app from the first moment it is made. */
    stop(app: string): Promise<void>;
    archive(app: string): Promise<void>;
    /** `fresh`: the server just started, so a page that is open already shows an older one. */
    /** `front`: the person asked for it; otherwise a page that is open is only brought up to date. */
    openPage(app: string, port: number, fresh: boolean, front: boolean): Promise<void>;
    closePage(thread: string, tab: number): Promise<void>;
    /** Opens the app's page out of sight and says what is on it; null when it can't be looked at. */
    look(app: string, port: number): Promise<FinishPage | null>;
  },
  failureOf: (error: unknown) => Failure,
) {
  const can = (feature: "finishedApp" | "finishedChecks" | "settles") => laneFeature(read().engine, feature);
  const env = (thread: string) => read().environments.lanes[thread];
  /** Apps whose page opens once their server answers. */
  /** The apps whose page waits for the server; `true`: the person asked for it, so it comes to the front. */
  const opening = new Map<string, boolean>();
  /** The run under way for each request: what an earlier one still says is of no use. */
  const runs = new Map<string, symbol>();
  const looking = new Set<symbol>();

  function save(request: Request) {
    const before = read().requests[request.id]?.finish, { finish } = request;
    if (finish && (finish.phase !== before?.phase || finish.rounds !== before.rounds)) hooks.note(finishStep(finish, env(finish.app)?.port));
    hooks.save(request);
  }
  function put(id: string, change: Partial<Finish>) {
    const request = read().requests[id];
    if (request?.finish) save({ ...request, finish: { ...request.finish, ...change } });
  }
  const ask = (id: string, why: string, change: Partial<Finish> = {}) => put(id, { phase: "needsYou", why, mend: undefined, ...change });

  /** The final pass that was sent for the finish as it is. */
  const passOf = ({ lanes, finish }: Request) => lanes.find((lane) => lane.threadId === finish?.by);
  const how = (pass: Lane | undefined) => (pass && laneStage(pass, [pass]) === "failed" ? "failed" : "stopped");

  /** The pages at an agent's own dev server, which is about to stop. */
  function pagesOf(thread: string): number[] {
    const port = env(thread)?.port;
    const lane = read().browser.lanes[thread];
    if (!port || !lane) return [];
    return lane.tabs.filter((tab) => devServerTab({ ...lane, tabs: [tab], active: tab.id }, port) !== null).map((tab) => tab.id);
  }

  /** Puts everyone's work together, and starts and checks it. `mend`: what is found may go to the final pass. */
  async function make(id: string, { open = false, mend = false } = {}): Promise<void> {
    const request = read().requests[id];
    const call = can("finishedApp") ? ports.finishedApp : undefined;
    if (!request || !call || !together(request) || isOver(request)) return;
    const before = request.finish;
    const same = before?.base === base(request);
    const by = passOf(request);
    // The person wrote before the work was ready, or to what didn't work: what was tried is tried again.
    const retry = same && told(request) > before.told && before.phase !== "ready";
    const app = before?.app ?? request.candidate?.app ?? ports.newID();
    const run = Symbol(id);
    runs.set(id, run);
    if (open || pagesOf(app).length) opening.set(app, open || opening.get(app) === true);
    hooks.adopt(app);
    const check = can("finishedChecks") && request.mode !== "alwaysAsk";
    save({ ...request, finish: {
      app, phase: "joining", of: version(request), base: base(request), told: told(request), checks: check ? [] : null, checked: !check,
      rounds: same && told(request) <= before.told ? before.rounds : 0,
      ...(same && by && !setAside(by) ? { by: by.threadId } : {}), ...(same && before.tried && !retry ? { tried: true } : {}), ...(same && before.overlaps ? { overlaps: before.overlaps } : {}),
      ...(mend ? { mend: true } : {}), ...(exchangeNow(request) && !changedNow(request) ? { quiet: true } : {}),
    } });
    const lanes = contenders(request).filter((lane) => lane.thread && !lane.thread.cloud).map((lane) => lane.threadId);
    const pages = lanes.flatMap((thread) => pagesOf(thread).map((tab) => ({ thread, tab })));
    try {
      const { server, kept } = await call.run(app, request.projectId, writers(request).map((lane) => lane.threadId), lanes, check);
      if (runs.get(id) !== run) return;
      const now = read().requests[id]!, alone = aloneAt(request)?.threadId, inIt = new Set(writers(request).filter(isFinalPass).map((lane) => lane.threadId));
      save({ ...now, lanes: now.lanes.map((lane) => (inIt.has(lane.threadId) && !lane.counted ? { ...lane, counted: true as const } : lane.threadId === alone && !lane.finished ? { ...lane, finished: true as const } : lane)),
        finish: { ...now.finish!, phase: "checking", server, ...(kept.length ? { kept } : {}) } });
    } catch (error) {
      if (runs.get(id) === run) apart(id, failureOf(error));
    }
    void Promise.all(pages.map(({ thread, tab }) => hooks.closePage(thread, tab)));
    decide(id);
  }

  /** It couldn't be put together. */
  function apart(id: string, { reason, message, files }: Failure) {
    const request = read().requests[id];
    if (!request?.finish) return;
    opening.delete(request.finish.app);
    if (reason === "appStopped") return put(id, { phase: "stopped", mend: undefined });
    if (reason !== "baseConflict") return put(id, { phase: "failed", why: message, mend: undefined });
    const overlaps = files ?? [];
    if (!can("settles")) return ask(id, `Several agents changed the same lines${overlaps.length ? ` in ${some(overlaps)}` : ""}. Settle it in Review, then try the app.`, { overlaps });
    // It had this very work in its hands and left it apart: another try would say the same.
    if (passInHand(request)) return ask(id, unfit(overlaps), { overlaps });
    send(id, "settling", settleBrief(overlaps), { overlaps });
  }

  /** Everyone's work goes to one agent: the final pass that has it in its copy, or a new one after all of them. */
  function send(id: string, phase: FinishPhase, brief: string, change: Partial<Finish> = {}, findings: readonly Finding[] = []) {
    let request = read().requests[id];
    if (!request?.finish || isOver(request)) return;
    const has = (thread: string) => moveTo(request!, new Set(findings.map(({ id: each }) => each)), { state: "repairing", at: hooks.now(), by: thread });
    const { finish } = request;
    const next: Finish = { ...finish, ...change, phase, ...(phase === "trying" ? { tried: true } : { rounds: finish.rounds + 1 }) };
    const inHand = passInHand(request);
    if (inHand) {
      save({ ...has(inHand.threadId), finish: { ...next, by: inHand.threadId } });
      void hooks.tell(inHand.threadId, brief).then((sent) => {
        const now = read().requests[id];
        if (sent || !now) return;
        // Nobody has what it was sent for.
        if (findings.length) save(moveTo(now, new Set(findings.map(({ id: each }) => each)), { state: "open", at: hooks.now(), by: inHand.threadId, words: "It couldn’t be passed on to the final pass." }));
        ask(id, "The final pass couldn’t be reached.");
      });
      return;
    }
    const thread = ports.newID();
    request = has(thread);
    // What Review checked is of the older work. An earlier final pass whose work counts stays among those the new one starts
    // after: what it did, the person's own wishes to it too, isn't dropped. Only one that never got that far is.
    const open = hooks.reopened(request);
    const without = { ...open, lanes: open.lanes.map((lane) => (phase === "settling" && isFinalPass(lane) && !lane.counted ? { ...lane, replaced: true as const } : lane)) };
    if (!passFits(without)) return ask(id, "There are too many agents on this request to add one that settles it. Settle it in Review.", change);
    const pass = finalPass(without, brief, thread);
    save({ ...without, lanes: [...without.lanes, pass], finish: { ...next, by: pass.threadId } });
    hooks.start(id);
  }

  /** What keeps finished work from being ready although nothing failed. */
  const held = (request: Request) => [broken(request), heldBy(exchangeAt(request))].filter(Boolean).join(" ");
  /** Nothing failed: it's ready, unless the final pass tried something that doesn't work, or a review found what isn't put
   *  right. What an earlier message left open is said, and holds nothing up: the person went on. */
  function done(id: string) {
    const before = read().requests[id]!, request = concluded(before, exchangeAt(before), hooks.now());
    if (request !== before) save(request);
    const why = held(request), view = exchangeAt(request);
    if (why) return ask(id, why);
    const now = new Set(allFindings(view).map(({ id: each }) => each));
    const older = allFindings(request).filter((finding) => holdsUp(finding) && !now.has(finding.id)).map(({ title }) => title.replace(/[.]$/, ""));
    put(id, { phase: "ready", mend: undefined, why: older.length ? `Still open from before: ${older.join("; ")}.` : undefined });
  }

  /** Once the app answered or didn't, its page was looked at and every check ended: what follows from it. */
  function decide(id: string) {
    const request = read().requests[id];
    const finish = request?.finish;
    if (!request || isOver(request) || finish?.phase !== "checking" || !finish.checked) return;
    if (finish.server && !(finish.started === false || (finish.started && finish.page !== undefined))) return;
    const list = verdicts(finish);
    const tries = triesOf(request), fits = !!passInHand(request) || passFits(request);
    // What a review found and nobody whose work it is could put right. One that is there already takes a message's worth.
    const mends = finish.mend && can("settles") && finish.rounds < ROUNDS && fits, inHand = !!passInHand(request);
    const found = (beside = 0) => (!mends ? [] : inHand ? inOneMessage(forFinalPass(request), beside) : forFinalPass(request));
    if (!list.some(({ state }) => state === "failed")) {
      const list = found();
      if (list.length) return send(id, "fixing", repairBrief(list, true), {}, list);
      if (finish.mend && tries.length && !finish.tried && finish.page?.opened && can("settles") && fits) return send(id, "trying", tryBrief(tries, finish.page.phone));
      return done(id);
    }
    // Nothing an agent could change: the registry didn't answer, or there is no network.
    if ((finish.server ? env(finish.app)?.step === "installing" : list[0]!.id === "packages") && !wrongPackages(finish.lines)) return put(id, { phase: "failed", why: "The project’s packages couldn’t be installed, so nothing could be checked.", mend: undefined });
    const code = list.filter((each) => each.state === "failed" && !outside(each));
    if (code.length && mends) {
      const brief = fixBrief(code, !!aloneAt(request)), also = found(brief.length + 2);
      return send(id, "fixing", [brief, ...(also.length ? [repairBrief(also, true)] : [])].join("\n\n"), {}, also);
    }
    ask(id, unsolved(list, finish.rounds ? `, after ${finish.rounds === 1 ? "one try" : `${finish.rounds} tries`} to fix it` : ""));
  }

  async function look(id: string, app: string, port: number) {
    const run = runs.get(id);
    if (!run || looking.has(run)) return;
    looking.add(run);
    const page = await hooks.look(app, port).catch(() => null);
    looking.delete(run);
    if (runs.get(id) !== run) return;
    put(id, { page });
    decide(id);
  }

  async function cancel(id: string) {
    const finish = read().requests[id]?.finish;
    if (!finish) return;
    runs.delete(id);
    opening.delete(finish.app);
    put(id, { phase: "stopped", mend: undefined });
    try {
      await hooks.stop(finish.app);
    } catch (error) {
      const now = read().requests[id]?.finish;
      if (now?.app === finish.app && now.phase === "stopped") put(id, { why: `Vix Code couldn’t stop the app: ${failureOf(error).message}` });
    }
  }

  const owner = (app: string) => Object.values(read().requests).find((request) => request.finish?.app === app || request.candidate?.app === app);

  return {
    owns: (app: string): boolean => !!owner(app),
    /** An agent's turn ended. When it was the last one, everyone's work is put together and checked, once for each version
     *  of it; when it was the final pass, what it did is. */
    async settled(id: string) {
      let request = read().requests[id];
      // While the person's next message is planned, nothing is made of the work before it: what they ask may change it.
      if (!request || beingPlanned(request)) return;
      const out = stillOut(request);
      if (out !== request) save(request = out);
      if (isOver(request)) return;
      // What a review found goes to whoever it is about first, and nothing is made of the work until that is settled.
      const waits = hooks.reviewed(id);
      request = read().requests[id]!;
      const without = withoutStopped(request);
      if (without !== request) save(request = without);
      const { finish } = request;
      if (waits || !together(request)) {
        // Somebody goes on, so what is being made of the work is of no use.
        if (making(finish)) await cancel(id);
        return;
      }
      const pass = passOf(request);
      // It broke off and is taken up again by itself: how it ends isn't known yet.
      if (pass?.thread?.again) return;
      // It broke off with its work half changed. What was checked is older than that, and nothing goes on by itself: Try it
      // brings the app up to date, and a reply goes to the same agent.
      if (finish && pass && cutShort(pass) && pass === passInHand(request) && (passing(finish) || finish.of !== version(request))) {
        if (env(pass.threadId)?.state === "running") void hooks.stop(pass.threadId).catch(() => undefined);
        return put(id, { phase: "stopped", mend: undefined, of: "", told: told(request) });
      }
      if (passing(finish)) {
        const trying = finish.phase === "trying";
        if (!pass || setAside(pass)) {
          // It started its own server to look at the pages, and nobody else needs it: the app has one.
          if (pass && env(pass.threadId)?.state === "running") void hooks.stop(pass.threadId).catch(() => undefined);
          return trying ? put(id, { phase: "ready", mend: undefined, why: `Trying the tasks together ${how(pass)} before it was done.` }) : ask(id, `The final pass ${how(pass)} before it was done.`);
        }
        if (finish.of !== version(request)) return make(id, { mend: true });
        if (trying) return done(id);
        const list = verdicts({ ...finish, phase: "needsYou" });
        // It was only to look at what a review found, and nothing had to change for that.
        if (finish.phase === "fixing" && !list.some(({ state }) => state === "failed")) return done(id);
        if (finish.phase === "settling") return ask(id, unfit(finish.overlaps ?? []));
        return ask(id, `${upper(failures(list))}, and the final pass changed nothing.`);
      }
      // The person's reply didn't get there: the work as it was before it stands, and they are told once.
      if (finish && pass && setAside(pass) && !pass.replaced && (pass.asked || told(request) > finish.told)) {
        const without = finish.of === version(request) ? {} : { of: version(request), server: undefined, started: undefined, page: undefined, checks: null };
        return ask(id, `The final pass ${how(pass)} before it was done.`, { by: undefined, told: told(request), ...without });
      }
      if (finish?.of === version(request) || request.mode === "alwaysAsk" || coordinatorActive(request)) return;
      // The person's newest message changed nothing, such as a question: what there is was checked. One that broke off
      // halfway is theirs to go on with.
      if (exchangeNow(request) && lanesNow(request).some(cutShort)) return;
      // Its checks ended because the person wrote: they go on, for the message they belong to.
      if (exchangeNow(request) && !changedNow(request)) return wasCut(request) ? make(id) : undefined;
      await make(id, { mend: true });
    },
    /** Its server's state changed: the page opens when it answers, and is looked at. */
    async moved(app: string) {
      const request = owner(app);
      const now = env(app);
      if (!request || !now) return;
      // While it is put together, a stop is the older app's.
      const older = now.state === "stopped" && request.finish?.phase === "joining";
      if (now.state === "failed" || (now.state === "stopped" && !older)) opening.delete(app);
      const front = opening.get(app) === true;
      if (now.state === "running" && opening.delete(app)) void hooks.openPage(app, now.port, true, front);
      if (!making(request.finish)) return;
      if (now.state === "running") {
        put(request.id, { started: true });
        await look(request.id, app, now.port);
      } else if (now.state === "failed") {
        put(request.id, { started: false, kind: now.kind, ...(now.lines?.length ? { lines: now.lines.slice(-40) } : {}) });
        decide(request.id);
      } else if (now.state === "stopped" && !older) await cancel(request.id);
    },
    /** `request.checks`: the project's checks, as they run in the app's copy. */
    checks(params: Record<string, unknown>) {
      const request = typeof params.app === "string" ? owner(params.app.toLowerCase()) : undefined;
      if (!request || !making(request.finish) || request.finish.checked) return;
      put(request.id, { checks: parseChecks(params.checks), checked: params.done === true });
      decide(request.id);
    },
    /** Try it: the page of the finished app, made first when it isn't running or the agents went on since. While it is
     *  being made, the page opens as soon as it answers; pressing again changes nothing. */
    async tryIt(id: string) {
      const request = read().requests[id];
      if (!request) return;
      const finish = finishOf(request);
      if (finish) {
        const now = env(finish.app);
        if (now?.state === "running") return hooks.openPage(finish.app, now.port, false, true);
        if (making(finish) || now?.state === "starting") return void opening.set(finish.app, true);
        if (passing(finish)) return;
      } else if (request.candidate && request.candidate.of === work(request)) {
        // It was made before the person's newest message, and nothing changed since.
        const { app } = request.candidate, now = env(app);
        if (now?.state === "running") return hooks.openPage(app, now.port, false, true);
        if (now?.state === "starting") return void opening.set(app, true);
      }
      await make(id, { open: true });
    },
    /** The person decided about something a review found: what was held up by it goes on. */
    async decided(id: string, change: (request: Request) => Request) {
      const before = read().requests[id];
      if (!before || isOver(before)) return;
      const after = change(before), { finish } = after;
      if (after === before) return;
      save(after);
      if (finish?.phase === "needsYou" && finish.why === held(before) && finish.of === version(after) && heldBy(exchangeAt(after)) !== heldBy(exchangeAt(before)) && !settling(after) && !forFinalPass(after).length) return done(id);
      await this.settled(id);
      const now = read().requests[id];
      // Nobody whose work it is can take it: whoever has everyone's does.
      if (now?.finish?.phase === "needsYou" && !settling(now) && forFinalPass(now).length) await this.again(id);
    },
    /** Try again: another go at what stopped it, with the final pass allowed to work on it. */
    async again(id: string) {
      const request = read().requests[id];
      if (!request || isOver(request) || making(request.finish) || passing(request.finish)) return;
      // One that left the overlap apart isn't asked the same again: another one is, on top of it when its work counted.
      const left = request.finish?.phase === "needsYou" && request.finish.server === undefined ? passInHand(request) : undefined;
      // From Review: what it checked is of the older work.
      const open = hooks.reopened(request);
      if (open !== request || request.finish) save({ ...open, ...(request.finish ? { finish: { ...request.finish, rounds: 0, tried: undefined } } : {}), ...(left ? { lanes: request.lanes.map((lane) => (lane !== left ? lane : lane.counted ? { ...lane, holds: undefined } : { ...lane, replaced: true as const })) } : {}) });
      await make(id, { mend: true });
    },
    /** The person's reply to finished work: one more agent goes on with everyone's. What it does is checked like the rest. */
    goOn(id: string, words: string, attached?: Attachment[]) {
      const before = read().requests[id];
      if (!before || isOver(before) || !together(before) || !passFits(before) || !words.trim()) return false;
      // What is being checked is of the work before the reply: it ends, so nothing it finds acts on what comes now.
      if (making(before.finish)) void cancel(id);
      const request = read().requests[id]!;
      const pass = { ...finalPass(request, goOnBrief(words.trim()), ports.newID()), asked: words.trim(), ...(attached?.length ? { attached } : {}) };
      const open = hooks.reopened(request);
      save({ ...open, lanes: [...open.lanes, pass], ...(request.finish ? { finish: { ...request.finish, by: pass.threadId, rounds: 0 } } : {}) });
      hooks.start(id);
      return true;
    },
    /** Stop, whatever is under way. */
    async stop(id: string) {
      const finish = read().requests[id]?.finish;
      if (making(finish)) return cancel(id);
      if (passing(finish) && finish.by) hooks.stopAgent(finish.by);
    },
    /** The engine went away, and with it everything that was under way. */
    rest() {
      runs.clear();
      opening.clear();
      for (const request of Object.values(read().requests)) {
        if (request.finish && rested(request.finish) !== request.finish) save({ ...request, finish: rested(request.finish) });
      }
    },
    /** The request is put away: what is under way ends, and the app goes with its copy and its server. What was found stays
     *  said; Try it, once the request is back, makes the app again, under an id the engine hasn't closed. */
    async archive(id: string) {
      for (const lane of read().requests[id]?.lanes ?? []) if (isFinalPass(lane) && !lane.started && !lane.cancelled) hooks.stopAgent(lane.threadId);
      const request = read().requests[id], finish = request?.finish, app = finish?.app ?? request?.candidate?.app;
      if (!request || !app) return;
      runs.delete(id);
      opening.delete(app);
      const { candidate: _candidate, ...rest } = request;
      save(finish ? { ...rest, finish: { ...finish, app: ports.newID(), ...(making(finish) ? { phase: "stopped", mend: undefined } : {}) } } : rest);
      await hooks.stop(app).catch(() => undefined);
      await hooks.archive(app);
    },
    /** The request was published or went away. */
    async forget(id: string) {
      const request = read().requests[id], app = request?.finish?.app ?? request?.candidate?.app;
      if (!request || !app) return;
      const { finish: _finish, candidate: _candidate, ...rest } = request;
      runs.delete(id);
      opening.delete(app);
      save(rest);
      await hooks.archive(app);
    },
  };
}
