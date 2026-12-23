import { Button, StatusDot, SwitchTrack } from "@vixentio/ui";
import { CircleCheck, Folder, Link2, RefreshCw, Users, X } from "lucide-react";
import { useState } from "react";

import { ASKED_LIMIT, linkState, named, partlyPublished, partViews, passOn, passOnDraft, type PartView } from "../model/across.ts";
import type { Project } from "../ipc.ts";
import type { TeamProject } from "../model/cloud.ts";
import { pullMark } from "../model/mergeRequest.ts";
import { reviewable } from "../model/publication.ts";
import { summariseRequest, type Request } from "../model/request.ts";
import { MODES, type ModeID } from "../model/words.ts";
import { delivered, siteOf } from "../model/pushOnly.ts";
import { useStore } from "./useStore.ts";

// One change across repositories (model/across.ts): the projects beside each other over the thread and over Review,
// each its own request, and what New request asks about each. Drawing only.

const files = (request: Request) => request.lanes.reduce((sum, lane) => sum + (lane.thread?.task?.files ?? 0), 0);

/** A part's second line: where it stands, then its pull request's number or how much it changed. */
function PartFacts({ view }: { view: PartView }) {
  if (!view.request) return <span className="truncate text-xs text-fg-tertiary">Removed</span>;
  const { state } = summariseRequest(view.request);
  const pull = view.request.publication?.pullRequest;
  const refused = !pull && view.request.publication?.status === "failed";
  const changed = files(view.request);
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs">
      {refused ? <StatusDot tone="failed" word="Not published" /> : <StatusDot tone={state.tone} word={state.word} />}
      {pull ? <span className="shrink-0 font-mono text-[11px] text-fg-tertiary">{pullMark(pull)}</span>
        : changed > 0 && <span className="shrink-0 text-fg-tertiary">{changed} {changed === 1 ? "file" : "files"}</span>}
    </span>
  );
}

/** The change's projects side by side; a press opens that one, in Review while reviewing. Nothing for one project. */
export function AcrossStrip({ request, review = false }: { request: Request; review?: boolean }) {
  const [{ requests, acrossLinking }, store] = useStore();
  if (!request.across) return null;
  const views = partViews(request, requests);
  const partly = partlyPublished(views);
  const links = linkState(views, requests);
  const pass = review ? null : passOn(request, requests);
  const linking = !!acrossLinking[request.across.parts[0]!.request];
  const open = (view: PartView) => {
    if (!view.request) return;
    if (review && (reviewable(view.request) || view.request.publication)) void store.review(view.request.id);
    else store.show({ kind: "thread", id: view.request.id });
  };
  // Never published from here: its Review opens and its check runs again, and the person publishes it there.
  const again = (view: PartView) => {
    void store.review(view.request!.id);
    if (["failed", "blocked"].includes(view.request!.publication?.status ?? "")) void store.checkPublish(view.request!.id);
  };
  // Into the other part's message box, where the person reads it, changes it and sends it.
  const passTo = (to: { request: string; thread: string }) => {
    store.editDraft(to.request, to.thread, passOnDraft(store.get().drafts[to.request]?.[to.thread] ?? "", request.projectName, pass!.words));
    store.show({ kind: "thread", id: to.request });
  };
  const left = partly?.left.filter((view) => !view.here && (reviewable(view.request!) || view.request!.publication)) ?? [];
  return (
    <section aria-label="Projects in this change" className="shrink-0 border-b border-hairline px-3 py-2">
      <div className="flex gap-1">
        {views.map((view) => (
          <button key={view.part.request} type="button" aria-current={view.here ? "true" : undefined} disabled={!view.request}
            title={view.part.asked ? `${view.part.projectName}: ${view.part.asked}` : view.part.projectName} onClick={() => open(view)}
            className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-control px-2.5 py-1.5 text-left enabled:hover:bg-hover aria-[current=true]:bg-selection">
            <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-fg">
              <Folder size={13} aria-hidden className="shrink-0 text-fg-tertiary" /><span className="truncate">{view.part.projectName}</span>
            </span>
            <PartFacts view={view} />
          </button>
        ))}
      </div>
      {pass && !partly && !links && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-2.5 pb-1 text-xs leading-[18px] text-fg-secondary">
          <p className="min-w-0 flex-1 basis-64">Pass on what this agent said last? You can change it before you send it.</p>
          {pass.to.map((to) => <Button key={to.request} size="sm" onClick={() => passTo(to)}>Write to {to.projectName}</Button>)}
        </div>
      )}
      {partly && (
        <div role="status" className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-2.5 pb-1 text-xs leading-[18px] text-fg-secondary">
          <p className="min-w-0 flex-1 basis-64 wrap-anywhere">{partly.words}</p>
          {left.map((view) => (
            <Button key={view.part.request} size="sm" onClick={() => again(view)}>
              {view.request!.publication?.status === "failed" ? <><RefreshCw size={12} />Try {view.part.projectName} again</> : <>Review {view.part.projectName}</>}
            </Button>
          ))}
        </div>
      )}
      {links?.kind === "linked" && !partly && (
        <p role="status" className="mt-1.5 flex items-center gap-1.5 px-2.5 pb-1 text-xs text-fg-secondary">
          <CircleCheck size={13} aria-hidden className="shrink-0 text-fg-tertiary" />The pull requests link to each other.
        </p>
      )}
      {links?.kind === "owed" && (linking ? <p role="status" className="mt-1.5 px-2.5 pb-1 text-xs text-fg-secondary">Adding the links…</p> : (
        <div role="status" className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-2.5 pb-1 text-xs leading-[18px]">
          <p className={`min-w-0 flex-1 basis-64 wrap-anywhere ${links.error ? "text-warning" : "text-fg-secondary"}`}>
            {links.error ? `The links weren’t added. ${links.error}`
              : "Add links between the pull requests? Everyone who can read one then sees the other repository’s name."}
          </p>
          <Button size="sm" onClick={() => void store.across.link(request.id)}><Link2 size={12} />Add links</Button>
        </div>
      ))}
      {request.publication?.pushed && (
        <p className="mt-1.5 px-2.5 pb-1 text-xs leading-[18px] text-fg-tertiary">Vix Code can’t link pull requests on {siteOf(request.publication.pushed)}.</p>
      )}
      {review && !links && !delivered(request.publication) && (
        <p className="mt-1.5 px-2.5 pb-1 text-xs leading-[18px] text-fg-tertiary">
          Each project has its own review and pull request. Once two are published, you can link them to each other.
        </p>
      )}
    </section>
  );
}

export interface AlsoPart {
  project: Project;
  asked: string;
  mode: ModeID;
  team: TeamProject | undefined;
  sharing: boolean;
}

/** New request's other projects: what each is asked, whether its team sees it, and its own mode when that differs. */
export function AlsoChangeRows({ parts, first, mode, keeps, planned = false, change, remove }: {
  parts: readonly AlsoPart[]; first: string; mode: ModeID;
  /** What only the first project has ("The issue", "The start point"). */
  keeps: readonly string[];
  /** One plan is made for them all (model/acrossPlan.ts). */
  planned?: boolean;
  change: (project: string, asked: string) => void; remove: (project: string) => void;
}) {
  const [, store] = useStore();
  const [shown, setShown] = useState<string | null>(null);
  return (
    <div role="group" aria-label="Also change" className="mt-1.5 flex flex-col gap-1 px-3 text-xs text-fg-secondary">
      {parts.map(({ project, asked, mode: own, team, sharing }) => (
        <div key={project.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex min-w-0 shrink-0 items-center gap-1.5" title={project.root}>
            <Folder size={12} aria-hidden className="shrink-0 text-fg-tertiary" /><span className="max-w-40 truncate text-fg">{project.name}</span>
          </span>
          <input type="text" value={asked} maxLength={ASKED_LIMIT} aria-label={`What to do in ${project.name} (optional)`} placeholder="The same request, or what to do here"
            onFocus={() => setShown(project.id)} onBlur={() => setShown(null)} onChange={(event) => change(project.id, event.target.value)}
            className={`h-6 min-w-40 flex-1 border-b bg-transparent text-fg outline-none placeholder:text-fg-tertiary ${shown === project.id ? "border-control" : "border-hairline"}`} />
          {own !== mode && <span className="shrink-0" title={`${project.name}’s own setting for new requests`}>{MODES.find((each) => each.id === own)?.word}</span>}
          {team && (
            <button type="button" role="switch" aria-checked={sharing} aria-label={`Share ${project.name}’s part with the team`}
              title={`${team.teamTitle} · ${team.name}: ${sharing ? "the team sees its steps, status and cost" : "only you see this part"}`}
              onClick={() => store.setShareRequests(project.id, !sharing)} className="flex min-w-0 items-center gap-1.5 rounded-control hover:text-fg">
              <Users size={12} aria-hidden className="shrink-0" /><span className="max-w-40 truncate">Share with {team.teamTitle}</span><SwitchTrack on={sharing} />
            </button>
          )}
          <button type="button" aria-label={`Don’t change ${project.name}`} onClick={() => remove(project.id)}
            className="grid size-5 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"><X size={12} aria-hidden /></button>
        </div>
      ))}
      <p className="leading-[18px] text-fg-tertiary">
        {planned ? "Each part of the plan gets its own agent, copy, permissions, review and pull request in its project." : "Each project gets its own agents, copy, permissions, review and pull request."}
        {keeps.length > 0 && ` ${named(keeps)} ${keeps.length > 1 ? "stay" : "stays"} with ${first}.`}
      </p>
    </div>
  );
}
