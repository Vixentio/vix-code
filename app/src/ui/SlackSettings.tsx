// Settings › Slack: the Slack app (`@Vixentio` in a workspace) for each of the person's teams. It reads and links: which
// workspace is connected or paused, whether a channel gets the team's work updates, and the page on vixentio.ai where
// each changes. No token reaches the app (src-tauri/src/slack.rs). A bot's connected Slack account is on Connectors.

import { Button, StatusDot } from "@vixentio/ui";
import { FolderGit2, Globe, MessageSquareReply, ShieldCheck, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { PILOT_NOTE, slackAccountRow, slackRow, updatesRow, type SlackAction } from "../model/slack.ts";
import type { Team } from "../model/teamPeople.ts";
import { META, Setting, SettingsGroup, SettingsPage } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

/** Connect or Manage, which open a page on vixentio.ai, and why the browser didn't open. */
function WebAction({ action, team, about }: { action: SlackAction | null; team: string | null; about: string }) {
  const [, store] = useStore();
  const [problem, setProblem] = useState<string | null>(null);
  if (!action) return null;
  return <>
    <Button title="Opens vixentio.ai in your browser" aria-label={`${action} ${about} on vixentio.ai`}
      onClick={() => void store.slack.openConnections(team).then(setProblem)}><Globe aria-hidden size={13} />{action}</Button>
    {problem && <p role="alert" className="w-full text-xs text-danger">{problem}</p>}
  </>;
}

function Row({ label, detail, more, workspace, state, children }: {
  label: string; detail: string; more?: string; workspace?: string | null; state: ReactNode; children?: ReactNode;
}) {
  return (
    <Setting label={label} detail={detail} more={more}>
      {workspace && <span className={`${META} max-w-52 truncate`} title={workspace}>{workspace}</span>}
      <span className="text-xs">{state}</span>
      {children}
    </Setting>
  );
}

/** One part of how a request from Slack goes: a picture, its name and one line. */
function Step({ label, icon: Icon, children }: { label: string; icon: LucideIcon; children: string }) {
  return (
    <div data-setting={label} className="min-w-0 px-4 py-4">
      <Icon size={16} aria-hidden className="text-fg-tertiary" />
      <h3 className="mt-3 font-medium text-fg">{label}</h3>
      <p className="mt-0.5 text-xs text-fg-secondary">{children}</p>
    </div>
  );
}

function TeamGroup({ team }: { team: Team }) {
  const [{ slack }, store] = useStore();
  const read = slack.teams[team.share];
  const owner = team.role === "owner";
  const app = read?.state && slackRow(read.state, owner);
  const updates = read?.state && read.updates !== null ? updatesRow(read.updates, owner) : null;
  return (
    <SettingsGroup title={team.title} terms={["Slack app", "Work updates", "Workspace", "Paused"]}>
      {app ? (
        <Row label="Slack app" detail={app.detail} workspace={app.workspace} state={<StatusDot tone={app.tone} word={app.word} />}>
          <WebAction action={app.action} team={team.share} about={`${team.title}’s Slack app`} />
        </Row>
      ) : (
        <div className="flex items-center gap-4 px-4 py-3 text-fg-secondary">
          <p role={read?.failure ? "alert" : "status"} className="min-w-0 flex-1 py-1">{read?.failure ?? "Reading this team’s Slack…"}</p>
          {read?.failure && <Button disabled={read.loading} onClick={() => void store.slack.load(team.share, true)}>Try again</Button>}
        </div>
      )}
      {updates && (
        <Row label="Work updates" detail={updates.detail} state={<span className="text-fg-secondary">{updates.word}</span>}>
          <WebAction action={updates.action} team={team.share} about={`${team.title}’s Slack updates`} />
        </Row>
      )}
    </SettingsGroup>
  );
}

export function SlackSettings() {
  const [{ account, localOnly, slack, teamPeople: { teams } }, store] = useStore();
  const signedIn = !!account?.signedIn && !localOnly;
  const list = teams.list;
  useEffect(() => { if (signedIn) void store.teamPeople.loadTeams(); }, [store, signedIn]);
  useEffect(() => { for (const team of list ?? []) void store.slack.load(team.share); }, [store, list]);
  const mine = Object.values(slack.teams).find((team) => team.state)?.state;
  const own = mine && slackAccountRow(mine);

  return (
    <SettingsPage title="Slack" description={<>
      Ask <span className="text-fg">@Vixentio</span> in Slack to start a request for your team.
      <span className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full border border-edge px-2 leading-5 text-fg">Pilot</span><span className="selectable">{PILOT_NOTE}</span>
      </span>
    </>}>
      {!signedIn ? (
        <SettingsGroup title="Your teams"><p className="px-4 py-4 text-fg-secondary">Sign in to see your teams’ Slack.</p></SettingsGroup>
      ) : !list ? (
        <SettingsGroup title="Your teams"><p role={teams.failure ? "alert" : "status"} className="px-4 py-4 text-fg-secondary">{teams.failure ?? "Reading your teams…"}</p></SettingsGroup>
      ) : !list.length ? (
        <SettingsGroup title="Your teams"><p className="px-4 py-4 text-fg-secondary">You aren’t in a team yet. The Slack app works for a team.</p></SettingsGroup>
      ) : <>
        {own && (
          <SettingsGroup title="You" terms={["Your Slack account"]}>
            <Row label="Your Slack account" detail="Tells Vixentio who’s asking." more="A bot that reads Slack uses its own account, on Connectors."
              workspace={own.workspace} state={<StatusDot tone={own.word === "Connected" ? "review" : "draft"} word={own.word} />}>
              <WebAction action={own.action} team={null} about="your Slack account" />
            </Row>
          </SettingsGroup>
        )}
        {list.map((team) => <TeamGroup key={team.share} team={team} />)}
      </>}
      {/* What each channel does isn't a setting on the server: said as it is, with where the choice is made. */}
      <SettingsGroup title="How requests start and report" terms={["Which project", "Where results go", "What Slack may do", "Project", "Channel", "Results", "Playbook"]}
        more={<>
          <p>Channels aren’t tied to projects. Change a playbook in its project on vixentio.ai.</p>
          <p className="mt-1">Where your server offers it, a finished request also has a button that sends its result to the thread or to the team’s updates channel.</p>
        </>}>
        <div className="grid divide-y divide-hairline sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <Step label="Which project" icon={FolderGit2}>The project of the playbook you name.</Step>
          <Step label="Where results go" icon={MessageSquareReply}>To the thread that asked.</Step>
          <Step label="What Slack may do" icon={ShieldCheck}>Its messages never give permission. Approvals still ask.</Step>
        </div>
      </SettingsGroup>
    </SettingsPage>
  );
}
