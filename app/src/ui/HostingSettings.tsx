import { Button, FIELD, Select, StatusDot } from "@vixentio/ui";
import { useEffect, useState, type ReactNode } from "react";

import type { HostAccess } from "../hostStore.ts";
import { HOSTING_ON_WINDOWS, withheldHere } from "../model/engineFeatures.ts";
import { agentName, agentState, modelsForAgent, startModel } from "../model/agents.ts";
import { HERE, NOTE_LIMIT } from "../model/computerNotes.ts";
import { DEFAULT_HOST_POLICY, formatMinutes, HOSTED_AGENTS, hostingIdleReason, policyProblem, teammateReach, type HostPolicy, type PolicyPerson } from "../model/host.ts";
import { pickHostingTeam, rememberedHostingTeam, rememberHostingTeam } from "../model/onboarding.ts";
import { MODES, THIS_HOST } from "../model/words.ts";
import type { Store } from "../store.ts";
import { ModelPicker, useAgents } from "./AgentPicker.tsx";
import { uiPreferences } from "./GettingStarted.tsx";
import { KeepAwake } from "./KeepAwake.tsx";
import { Chip, SETTING, Setting, SettingsGroup, SettingsPage, SettingSwitch } from "./SettingsRows.tsx";
import { TeamFolders } from "./TeamFolders.tsx";
import { useStore } from "./useStore.ts";

type AccessResult = Awaited<ReturnType<Store["hosting"]["access"]>>;

/** What a chosen person who isn't an editor any more is called: the server gives only their id. */
const UNLISTED = "Not an editor now";

const HOURLY_MINUTES = Array.from({ length: 24 }, (_, h) => h * 60);

function minuteOptions(selected: number): number[] {
  if (HOURLY_MINUTES.includes(selected)) return HOURLY_MINUTES;
  return [...HOURLY_MINUTES, selected].sort((a, b) => a - b);
}

const HOSTING_LINE = `Let your teams use ${THIS_HOST.inSentence}, under your rules.`;

export function HostingSettings() {
  const [{ host, account, teamProjects, teamError, moves, engine }, store] = useStore();
  const [selected, setSelected] = useState(() => rememberedHostingTeam(uiPreferences()));
  const select = (next: string) => {
    setSelected(next);
    rememberHostingTeam(uiPreferences(), next);
  };
  const teams = new Map(teamProjects.map((project) => [project.share, project.teamTitle]));
  for (const team of host.live.teams) {
    if (!teams.has(team.id)) teams.set(team.id, team.name || "Team");
  }
  const registered = teamProjects.find(p => p.localProjectIds?.length && (p.role === "owner" || p.role === "editor"));
  const team = pickHostingTeam(teams, selected, registered?.share);
  const working = host.pending === "enable" || host.pending === "disable";
  const idle = !host.pending && account?.signedIn
    ? hostingIdleReason({ enabled: host.enabled, live: host.live, teamProjects, teamError })
    : null;

  // Where the engine withholds hosting (Windows), everything on this page is hosting's own: the switch, the lid, moves
  // before sleep and the team's policies. One calm paragraph instead.
  if (withheldHere(engine, "hosting")) {
    return (
      <SettingsPage title="Hosting" label="Hosting settings" description={HOSTING_LINE}>
        <SettingsGroup title={THIS_HOST.name}>
          <p className="px-4 py-4 text-fg-secondary">{HOSTING_ON_WINDOWS}</p>
        </SettingsGroup>
        <YourComputers />
      </SettingsPage>
    );
  }

  const picker = team && (teams.size > 1 ? (
    <Select
      label="Team"
      disabled={!!host.pending}
      value={team}
      onChange={select}
      options={[...teams].map(([id, name]) => ({ value: id, label: name }))}
    />
  ) : (
    <span className="truncate text-fg-secondary">{teams.get(team)}</span>
  ));

  return (
    <SettingsPage title="Hosting" label="Hosting settings" description={HOSTING_LINE}>
      <SettingsGroup title={THIS_HOST.name}
        terms={[`Host ${THIS_HOST.inSentence}`, "Keep awake with the lid closed", "Offer to move running agents before sleep"]}>
        <Setting label={`Host ${THIS_HOST.inSentence}`} detail={!account?.signedIn
          ? "Sign in to host requests for your team."
          : !host.supported
            ? "Hosting is unavailable with the current engine."
            : idle
              ? <span className="text-warning">{idle}</span>
              : "Teammates’ requests run here, with your agents."}>
          {working && <span role="status" className="text-xs text-fg-secondary">Updating…</span>}
          <SettingSwitch label={`Host ${THIS_HOST.inSentence}`} on={host.enabled}
            disabled={!!host.pending || !account?.signedIn || (!host.enabled && !host.supported)} onChange={(on) => void store.hosting.enabled(on)} />
        </Setting>
        <KeepAwake />
        {account?.signedIn && host.moveSupported && (
          <Setting label="Offer to move running agents before sleep"
            detail="Nothing moves until you confirm the cost and contents."
            more="Asks before this Mac sleeps. Only eligible team agents are included.">
            <SettingSwitch label="Offer to move running agents before sleep" on={moves.offerOnSleep} onChange={(on) => store.moving.setSleep(on)} />
          </Setting>
        )}
      </SettingsGroup>
      {account?.signedIn && <TeamFolders />}
      <YourComputers />
      {account?.signedIn &&
        host.supported &&
        (team ? (
          <TeamSettings key={team} team={team} teamName={teams.get(team) || "this team"} picker={picker} />
        ) : (
          <SettingsGroup title="Team settings" terms={["Team", "Who may ask"]}>
            <p className="px-4 py-4 text-fg-secondary">{teamError ?? "No team projects available for hosting."}</p>
          </SettingsGroup>
        ))}
    </SettingsPage>
  );
}

/** The person's own computers, each with a few words on what it's good for (model/computerNotes.ts). */
function YourComputers() {
  const [{ account, localOnly, host, computerNotes: { notes, own, failure } }, store] = useStore();
  const signedIn = !!account?.signedIn && !localOnly;
  useEffect(() => { if (signedIn && host.device) void store.computerNotes.load(); }, [signedIn, host.device, store]);
  return (
    <SettingsGroup title="Your computers" terms={["What each computer is good for", "has the iOS simulator", "always on"]}
      note={`Notes stay on ${THIS_HOST.inSentence}`}
      description="What each is good for: shown where you choose one, and told to a coordinator.">
      <ComputerNote id={HERE} label={THIS_HOST.name} kept={notes[HERE] ?? ""} />
      {signedIn && own?.map(({ device, label }) => <ComputerNote key={device} id={device} label={label} kept={notes[device] ?? ""} />)}
      {signedIn && failure && (
        <div role="status" className="flex items-center gap-3 px-4 py-3 text-xs text-fg-secondary">
          <span className="min-w-0 flex-1">{failure}</span><Button size="sm" onClick={() => void store.computerNotes.load()}>Try again</Button>
        </div>
      )}
    </SettingsGroup>
  );
}

function ComputerNote({ id, label, kept }: { id: string; label: string; kept: string }) {
  const [, store] = useStore();
  const [draft, setDraft] = useState(kept);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <label data-setting={label} className={SETTING}>
      <span className="min-w-32 flex-1 truncate font-medium text-fg">{label}</span>
      <input type="text" className={`${FIELD} w-80 max-w-full`} maxLength={NOTE_LIMIT} value={draft} aria-label={`What ${label} is good for`}
        placeholder={id === HERE ? "Has the iOS simulator" : "Always on"}
        onChange={(event) => { setDraft(event.target.value); setProblem(store.computerNotes.write(id, event.target.value)); }} />
      {problem && <span role="alert" className="w-full text-xs text-warning">{problem}</span>}
    </label>
  );
}

/**
 * One team's settings: who may ask this computer (the server's, per team) and this computer's rules for the team's
 * requests (kept on this computer, per team). Every heading and button names the team, so switching the picker never
 * reads as one setting for all teams.
 */
function TeamSettings({ team, teamName, picker }: { team: string; teamName: string; picker: ReactNode }) {
  const [{ host, teamProjects }, { hosting }] = useStore();
  const [result, setResult] = useState<AccessResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [draft, setDraft] = useState<HostPolicy>();
  const [access, setAccess] = useState<HostAccess>();
  const [saved, setSaved] = useState("");

  const teamProjectIds = teamProjects.filter((p) => p.share === team).map((p) => p.project);
  const storedPolicy =
    host.policies[team] ??
    teamProjectIds.map((pid) => host.policies[pid]).find((p): p is HostPolicy => Boolean(p));
  const policy = draft ?? storedPolicy ?? DEFAULT_HOST_POLICY;
  const sharing = access ?? result?.access;
  const problem = policyProblem(policy);
  const editors = result?.editors ?? [];
  const agents = useAgents();
  const agent = policy.agent;
  const here = agent ? agentState(agent, agents) : null;
  const problemWith = agents && here && !here.usable ? here.note : null;
  const offered = HOSTED_AGENTS.filter((kind) => agentState(kind, agents).usable).map((kind) => agentName(kind, agents));
  const offeredWords = new Intl.ListFormat("en", { type: "conjunction" }).format(offered);
  const busy = !!host.pending;
  const reach = teammateReach({
    enabled: host.enabled,
    takeover: host.takeover,
    team: host.live.teams.find((t) => t.id === team),
    projects: teamProjects.filter((p) => p.share === team),
    // What is saved, not a choice still being edited: the line says what teammates see now.
    access: result?.access ?? null,
  });

  useEffect(() => {
    let current = true;
    setFailed(false);
    hosting.access(team).then(
      (data) => {
        if (current) setResult(data);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [hosting, team, attempt]);

  function edit(change: Partial<HostPolicy>) {
    setDraft({ ...policy, ...change });
    setSaved("");
  }
  function choose(change: HostAccess) {
    setAccess(change);
    setSaved("");
  }

  /** The team's editors as chips, then the chosen people who aren't editors any more, by the name they had. */
  function people(chosen: readonly PolicyPerson[], update: (next: PolicyPerson[]) => void) {
    const unlisted = chosen.filter((person) => !editors.some((editor) => editor.user === person.id));
    return (
      <div className="flex max-h-32 flex-wrap gap-1.5 overflow-auto p-0.5">
        {[...editors.map(({ user, name }) => ({ id: user, name })), ...unlisted].map((person) => (
          <Chip key={person.id} label={person.name || person.id} on={chosen.some(({ id }) => id === person.id)}
            onChange={(on) => update(on ? [...chosen, person] : chosen.filter(({ id }) => id !== person.id))} />
        ))}
        {!editors.length && !unlisted.length && <span className="text-xs text-fg-secondary">No other editors available.</span>}
      </div>
    );
  }

  return (
    <fieldset disabled={busy} className="min-w-0">
      <SettingsGroup title="Team settings" terms={["Team", "Who may ask"]}>
        <Setting label="Team">{picker}</Setting>
        {/* What the server does now: with no people chosen, every editor of the team may ask (`private.host_asker_allowed`). */}
        <Setting label="Who may ask" detail={sharing?.limited ? "Taking someone off cancels their waiting requests." : undefined}>
          {sharing ? (
            <Select
              label="Who may ask"
              value={sharing.limited ? "chosen" : "all"}
              onChange={(value) => choose({ limited: value === "chosen", people: sharing.people })}
              options={[{ value: "all", label: "Every editor" }, { value: "chosen", label: "Chosen people" }]}
            />
          ) : failed ? (
            <Button onClick={() => retry(attempt + 1)}>Check again</Button>
          ) : (
            <span className="text-xs text-fg-secondary">Loading…</span>
          )}
          {sharing?.limited && (
            <div role="group" aria-label="People who may ask" className="w-full">
              {people(sharing.people.map((id) => ({ id, name: UNLISTED })), (next) => choose({ limited: true, people: next.map(({ id }) => id) }))}
              {!sharing.people.length && (
                <p className="mt-1.5 text-xs text-fg-secondary">No one is chosen. Only your own requests reach {THIS_HOST.inSentence}.</p>
              )}
            </div>
          )}
          {access && (
            <div className="flex w-full justify-end gap-2">
              <Button variant="plain" onClick={() => setAccess(undefined)}>
                Cancel
              </Button>
              <Button
                disabled={access.limited && access.people.length > 50}
                onClick={async () => {
                  if (await hosting.saveAccess(team, access)) {
                    setAccess(undefined);
                    setResult(null);
                    retry((n) => n + 1);
                    setSaved(`Who may ask saved for ${teamName}`);
                  }
                }}
              >
                Save access
              </Button>
            </div>
          )}
        </Setting>
        {result && <Setting label="Teammates now" search="Teammates now" detail={reach.text}>
          <StatusDot tone={reach.ready ? "done" : "waiting"} word={reach.ready ? "Can ask" : "Can’t ask"} className="whitespace-nowrap" />
        </Setting>}
      </SettingsGroup>

      <SettingsGroup title={`Rules for ${teamName} on ${THIS_HOST.inSentence}`}
        terms={[`On ${THIS_HOST.inSentence}`, "Accept requests", "Agent", "Model", "Allowed modes", "Limit hours", "Agents at once"]}
        note={!storedPolicy ? "Defaults, not saved yet" : undefined}
        footer={
          <div className="flex flex-wrap items-center justify-end gap-3">
            {problem ? <p role="alert" className="mr-auto text-warning">{problem}</p> : <p role="status" className="mr-auto text-fg-secondary">{saved}</p>}
            {draft && <Button variant="plain" onClick={() => setDraft(undefined)}>Cancel</Button>}
            <Button
              variant="primary"
              disabled={!!problem || (!draft && !!storedPolicy)}
              onClick={async () => {
                if (await hosting.policy(team, policy)) {
                  setDraft(undefined);
                  setSaved(`Rules saved for ${teamName}`);
                }
              }}
            >
              <span className="max-w-72 truncate">{host.pending === "policy" ? "Saving…" : `Save rules for ${teamName}`}</span>
            </Button>
          </div>
        }>
        <Setting label="Accept requests" detail={policy.acceptance === "ask" ? "Each request waits for your answer." : "Every other request waits for your answer."}>
          <Select<HostPolicy["acceptance"]>
            label="Accept requests"
            value={policy.acceptance}
            onChange={(acceptance) => edit({ acceptance })}
            options={[
              { value: "ask", label: "Ask me each time" },
              { value: "editors", label: "Automatically for editors" },
              { value: "people", label: "Automatically for chosen people" },
            ]}
          />
          {policy.acceptance === "people" && (
            <div role="group" aria-label="People whose requests are accepted" className="w-full">
              {people(policy.people, (next) => edit({ people: next }))}
              <p className="mt-1.5 text-xs text-fg-secondary">They must also be allowed to ask.</p>
            </div>
          )}
        </Setting>
        <Setting label="Agent" detail={problemWith ? <span className="text-warning">{problemWith}</span> : agent
          ? `Teammates can use only this one, on your plan.${policy.model ? "" : " They pick its model."}`
          : `Teammates pick${offered.length ? ` from ${offeredWords}` : " from the agents here"}, on your plan.`}>
          <Select<string> label="Agent" value={agent ?? ""} onChange={(kind) => edit({ agent: kind || null, model: "" })} width="w-52"
            options={[{ value: "", label: "Teammate picks" }, ...HOSTED_AGENTS.filter((kind) => kind === agent || agentState(kind, agents).usable).map((kind) => ({ value: kind, label: agentName(kind, agents) }))]} />
          {agent && <ModelPicker options={modelsForAgent(agent, agents)} value={startModel(agent, policy.model, agents) ?? ""} agent={agent} choose={(model) => edit({ agent, model })} />}
        </Setting>
        <Setting label="Allowed modes" detail={policy.modes.includes("bypassPermissions")
          ? <span className="text-warning">In Never ask, agents work without asking you. What is never allowed is still refused.</span> : undefined}>
          <div role="group" aria-label="Allowed modes" className="flex flex-wrap gap-1.5">
            {MODES.map((mode) => (
              <Chip key={mode.id} label={mode.word} title={mode.detail} on={policy.modes.includes(mode.id)}
                onChange={(on) => edit({ modes: on ? [...policy.modes, mode.id] : policy.modes.filter((id) => id !== mode.id) })} />
            ))}
          </div>
        </Setting>
        <Setting label={`Limit hours on ${THIS_HOST.inSentence}`}>
          {policy.hours && (
            <div className="flex items-center gap-2">
              {(["start", "end"] as const).map((key) => (
                <span key={key} className="flex items-center gap-2 text-fg-secondary">
                  {key === "end" && "to"}
                  <Select
                    label={key === "start" ? "Hours from" : "Hours to"}
                    className="tabular-nums"
                    width="min-w-20"
                    value={policy.hours![key]}
                    onChange={(minutes) => edit({ hours: { ...policy.hours!, [key]: minutes } })}
                    options={minuteOptions(policy.hours![key]).map((minutes) => ({ value: minutes, label: formatMinutes(minutes) }))}
                  />
                </span>
              ))}
            </div>
          )}
          <SettingSwitch label={`Limit hours on ${THIS_HOST.inSentence}`} on={!!policy.hours}
            onChange={(on) => edit({ hours: on ? { start: 9 * 60, end: 17 * 60 } : null })} />
        </Setting>
        <Setting label="Agents at once">
          <input
            type="number"
            aria-label="Agents at once"
            min="1"
            max="1000"
            step="1"
            className={`${FIELD} w-28`}
            placeholder="No limit"
            value={policy.agentLimit ?? ""}
            onChange={(e) => edit({ agentLimit: e.target.value ? e.target.valueAsNumber : null })}
          />
        </Setting>
      </SettingsGroup>
    </fieldset>
  );
}
