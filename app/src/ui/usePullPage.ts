import { useWindow } from "@vixentio/ui/window";
import { useCallback, useEffect, useMemo, useState } from "react";

import { github, gitlab, type Failure } from "../ipc.ts";
import { parseDeployments, type Deployments } from "../model/deployments.ts";
import { parseMergeQueue, type MergeQueue } from "../model/mergeQueue.ts";
import { mergePlace, parseMergePage, type MergePage } from "../model/mergeRequest.ts";
import { parsePullPage, pictureOf, type PullPage } from "../model/pullPage.ts";
import { parsePullStack, type PullStack } from "../model/pullStack.ts";
import { parseProjectPulls, type ProjectPulls } from "../model/projectPulls.ts";

// One pull request's page (pull_request.rs) and its place among those that build on each other (pull_stack.rs), read
// through Rust and shared by whatever shows them (its page, a request's Review): one read in flight per key, a result
// kept for half a minute, and a read again every so often while the window is visible.

const FRESH_MS = 30_000;

export interface Polled<T> {
  value: T | null;
  /** Why the last read failed; what was read before stays shown. */
  error: Failure | null;
  loading: boolean;
  refresh(): Promise<void>;
}

function polled<T>(ask: (key: string) => Promise<unknown>, parse: (raw: unknown) => T | null, everyMs: number, freshMs = FRESH_MS) {
  const kept = new Map<string, { value: T; at: number }>();
  const reading = new Map<string, Promise<T>>();
  const watchers = new Map<string, Set<(value: T) => void>>();

  function read(key: string): Promise<T> {
    const running = reading.get(key);
    if (running) return running;
    const asked = ask(key).then((raw) => {
      const value = parse(raw);
      if (!value) throw { reason: "ghUnavailable", message: "Couldn’t read GitHub status." } satisfies Failure;
      kept.set(key, { value, at: Date.now() });
      for (const watcher of watchers.get(key) ?? []) watcher(value);
      return value;
    }).finally(() => reading.delete(key));
    reading.set(key, asked);
    return asked;
  }

  function usePolled(key: string | null | undefined): Polled<T> {
    const win = useWindow();
    const [value, setValue] = useState<T | null>(() => (key ? kept.get(key)?.value ?? null : null));
    const [error, setError] = useState<Failure | null>(null);
    const [loading, setLoading] = useState(false);

    const refresh = useCallback(async () => {
      if (!key) return;
      setLoading(true);
      try {
        await read(key);
        setError(null);
      } catch (failure) {
        setError(failure as Failure);
      } finally {
        setLoading(false);
      }
    }, [key]);

    useEffect(() => {
      if (!key) return;
      setValue(kept.get(key)?.value ?? null);
      setError(null);
      const listeners = watchers.get(key) ?? new Set();
      listeners.add(setValue);
      watchers.set(key, listeners);
      const stale = () => (Date.now() - (kept.get(key)?.at ?? 0)) > freshMs;
      const tick = () => { if (win.document.visibilityState !== "hidden" && stale()) void refresh(); };
      // The first read runs in a covered window too, or the page would say it's reading and never read. Deferred until
      // the mount survives React's development cleanup.
      let gone = false;
      queueMicrotask(() => { if (!gone && stale()) void refresh(); });
      const timer = window.setInterval(tick, everyMs);
      win.addEventListener("focus", tick);
      win.document.addEventListener("visibilitychange", tick);
      return () => {
        gone = true;
        listeners.delete(setValue);
        window.clearInterval(timer);
        win.removeEventListener("focus", tick);
        win.document.removeEventListener("visibilitychange", tick);
      };
    }, [key, refresh, win]);

    return { value: key ? value : null, error, loading, refresh };
  }

  /** Forgets what was read, so the next read is fresh. */
  const forget = (key: string) => { kept.delete(key); };
  return { usePolled, forget };
}

const pages = polled<PullPage>((url) => github.page(url), parsePullPage, 60_000);

export interface PullPageState extends Omit<Polled<PullPage>, "value"> {
  page: PullPage | null;
}

/** What only gh reads; a merge request has its own page (`useMergePage`). */
const onGitHub = (url: string | null | undefined) => (url && !mergePlace(url) ? url : null);

export function usePullPage(url: string | null | undefined): PullPageState {
  const { value, ...rest } = pages.usePolled(onGitHub(url));
  return { page: value, ...rest };
}

/** Forgets what was read, so the next read is fresh (after a merge, a reply or a comment). */
export const forgetPullPage = pages.forget;

/** People's pictures, by host and login, for this run of the app. Rust keeps them on disk, and what failed for a while. */
const faces = new Map<string, string>();
const FACES_KEPT = 300;
const faceKey = (url: string, login: string) => `${new URL(url).host} ${login}`;

/** The pictures of a page's people, as they come: a login that isn't there (yet) is drawn as its initials. */
export function useFaces(page: Pick<PullPage, "url" | "pictures"> | null): ReadonlyMap<string, string> {
  const [came, setCame] = useState(0);
  const { url, pictures } = page ?? {};
  useEffect(() => {
    if (!url) return;
    let gone = false;
    for (const login of pictures ?? []) {
      const key = faceKey(url, login);
      if (faces.has(key)) continue;
      void github.picture(url, login).then((raw) => {
        const picture = pictureOf(raw);
        if (!picture) return;
        if (faces.size >= FACES_KEPT) faces.delete(faces.keys().next().value!);
        faces.set(key, picture);
        if (!gone) setCame((count) => count + 1);
      }, () => undefined);
    }
    return () => { gone = true; };
  }, [url, pictures]);
  return useMemo(() => new Map((pictures ?? []).flatMap((login) => {
    const face = faces.get(faceKey(url!, login));
    return face ? [[login, face] as const] : [];
  })), [url, pictures, came]);
}

// Two to four of gh's calls a read, so less often than the page; the key is the address and the pull request its request
// started from.
const stacks = polled<PullStack>((key) => {
  const [url, from] = key.split(" ");
  return github.stack(url!, from ? Number(from) : null);
}, parsePullStack, 150_000);

/** The lower one a pull request was just moved off: GitHub no longer says they belong together. For this run of the app. */
const movedOff = new Map<string, number>();
export const rememberLower = (url: string, lower: number) => { movedOff.set(url, lower); };

const stackKey = (url: string, started: number | null) => [url, movedOff.get(url) ?? started].filter(Boolean).join(" ");

export function usePullStack(url: string | null | undefined, started: number | null) {
  const pull = onGitHub(url);
  return stacks.usePolled(pull ? stackKey(pull, started) : null);
}

const deployments = polled<Deployments>((url) => github.deployments(url), parseDeployments, 60_000);
export const useDeployments = (url: string) => deployments.usePolled(url);

const queues = polled<MergeQueue>((url) => github.queue(url), parseMergeQueue, 60_000);
export const useMergeQueue = (url: string | null) => queues.usePolled(url);

// A GitLab merge request's page (merge_request.rs): four of glab's calls a read.
const mergePages = polled<MergePage>((url) => gitlab.page(url), parseMergePage, 60_000);
export const useMergePage = (url: string | null) => mergePages.usePolled(url);

// A project's lists are three of gh's calls a read. Rust keeps each project's answer for a minute whatever asks, so the
// window asks a little later than that.
const lists = polled<ProjectPulls>((project) => github.projectPulls(project), parseProjectPulls, 61_000, 60_000);

export function useProjectPulls(project: string | null) {
  return lists.usePolled(project);
}
