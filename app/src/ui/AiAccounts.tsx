// Settings › AI accounts: one row per agent Vix Code runs, with its mark, how many of its sign-ins are signed in and what
// it reported this month, unfolding to the sign-ins themselves, their order and Add. Then Usage limits, drawn with the
// usage panel's own parts and words (UsagePanel.tsx, model/limits.ts), so the page and the panel can't disagree. Only
// what an agent reported; nothing here is estimated.

import { ArrowDown, ArrowUp, ChartNoAxesColumn, ChevronRight, Plus, Trash2 } from "lucide-react";
import { Button, FIELD, Segmented, StatusDot } from "@vixentio/ui";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";

import { agentName } from "../model/agents.ts";
import { comfortStore, useComfort } from "../comfortStore.ts";
import type { Limits } from "../limitsStore.ts";
import { signInLimits, stateWords } from "../model/limits.ts";
import { useLimits } from "./AgentLimits.tsx";
import { SignInGroup } from "./UsagePanel.tsx";
import { laneFeature } from "../model/engineFeatures.ts";
import { CLOUD_NAMES, DEFAULT_PROFILE, isThisComputer, moveProfile, OPENROUTER, profileName, type AgentProfiles, type CloudKind, type Profile } from "../model/laneOptions.ts";
import { agentsInWindow, localUsage } from "../model/usage.ts";
import { THIS_HOST } from "../model/words.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { useAgents } from "./AgentPicker.tsx";
import { accountRows, CLOUD_FIELDS, cloudRow, GATEWAY_WORDS, monthNote, nextSignInName, refusedWords, signInWords, usualNote, withArticle, type AccountRow } from "./aiAccounts.ts";
import { SETTING, SettingFold, SettingsGroup, SettingsPage, useShown } from "./SettingsRows.tsx";
import { usage } from "./usageRead.ts";
import type { Store } from "../store.ts";
import { terminalSessions } from "../terminal/live.ts";
import { signsInHere } from "../terminal/presets.ts";
import { withRemoved } from "../removeProject.ts";
import { useStore } from "./useStore.ts";

const SignInTerminal = lazy(() => import("./SignInTerminal.tsx"));

export function AiAccounts() {
  const [state, store] = useStore();
  const agents = useAgents();
  const read = useSyncExternalStore(usage.subscribe, usage.get);
  const word = state.engine.features?.usage;
  const ready = state.engine.state === "ready";
  // The same read the status bar and Usage make (it reads once; this only asks when nothing has yet).
  useEffect(() => {
    if (!ready) return;
    usage.setEngineWord(word);
    void usage.load();
  }, [word, ready]);
  const now = read.loadedAt ?? 0;
  const windows = useMemo(() => read.loadedAt === null ? [] : agentsInWindow(localUsage(Object.values(withRemoved(state)), read.lanes, "month", now)),
    [state.requests, state.removedRequests, read.lanes, read.loadedAt, now]);
  const rows = accountRows(agents, { loaded: read.loadedAt !== null, engine: read.engine ?? "unknown", windows });
  return (
    <SettingsPage title="AI accounts" description="The sign-in each agent uses, and what it reported this month."
      aside={<span className="self-start pt-1 text-xs text-fg-tertiary">{THIS_HOST.name}</span>}>
      <SignIns rows={rows} />
      <UsageLimits rows={rows} />
      <SettingsGroup title="Usage" terms={["Usage", "Usage by request"]}>
        <button type="button" data-setting="Usage by request" className={`${SETTING} gap-x-3! w-full rounded-card text-left hover:bg-hover`} onClick={() => store.show({ kind: "usage" })}>
          <ChartNoAxesColumn aria-hidden size={16} className="shrink-0 text-fg-tertiary" />
          <span className="min-w-48 flex-1">
            <span className="block font-medium text-fg">Usage by request</span>
            <span className="mt-0.5 block text-xs text-fg-secondary">Each one’s agents, time and reported cost.</span>
          </span>
          <ChevronRight aria-hidden size={16} className="text-fg-tertiary" />
        </button>
      </SettingsGroup>
    </SettingsPage>
  );
}

/** Several sign-ins per agent (`agentProfilesV1`, gap 2.13): the person's usual one and any they add, in the order Vix
 *  Code uses them. A lane runs on the first one signed in; when its agent says the usage limit is reached, it goes on with
 *  the next. Each is signed in by the agent's own command, in a terminal under its row; Vix Code never sees or keeps a sign-in.
 *  Claude Code's may also be a company's Amazon Bedrock or Google Vertex AI (`claudeProvidersV1`): three names. Or a gateway
 *  such as OpenRouter (`claudeGatewaysV1`): an address, three model names and a token that only the core keeps. */
function SignIns({ rows }: { rows: readonly AccountRow[] }) {
  const [state, store] = useStore();
  const ready = state.engine.state === "ready";
  useEffect(() => { if (ready) void store.refreshProfiles(); }, [ready, store]);
  const clouds = laneFeature(state.engine, "claudeProviders");
  const gateways = laneFeature(state.engine, "claudeGateways");
  // The agent whose change was refused, so the reason is by its form.
  const [refused, setRefused] = useState<string | null>(null);
  // Every agent that can take one is in the engine's list; those on this computer unfold, and any with a sign-in the
  // person added.
  const lists = state.profiles?.filter((list) => list.profiles.length > 1 || state.agents?.some((agent) => agent.kind === list.agent && agent.installed)) ?? [];
  const all = [...rows, ...lists.filter((list) => !rows.some((row) => row.kind === list.agent))
    .map((list): AccountRow => ({ kind: list.agent, name: agentName(list.agent, state.agents), signIn: `Not installed on ${THIS_HOST.inSentence}`, quiet: true, added: false, month: null, reported: false }))];
  const problem = state.profileProblem && !lists.some((list) => list.agent === refused) ? state.profileProblem : null;
  return (
    <SettingsGroup title="Sign-ins" note={monthNote(rows)}
      terms={["accounts", "usage limit", ...(clouds ? Object.values(CLOUD_NAMES) : []), ...(gateways ? ["OpenRouter", "gateway", "token"] : []), ...all.map((row) => row.name)]}
      more={<span className="flex flex-col gap-1.5">
        <span>New requests use the first sign-in that’s signed in. At a usage limit, work goes on with the next one, in your order.{gateways ? " A company’s cloud, a gateway and your own account never take over from each other." : clouds ? " A company’s cloud and your own account never take over from each other." : ""}</span>
        <span>Bots and coordinators use your usual sign-in{clouds ? `, or your company’s cloud${gateways ? " or a gateway" : ""} when it’s first. What you host for teammates always uses your usual sign-in` : ""}.</span>
        <span>Each Claude Code sign-in you add is a folder of its own. Two Claude Console sign-ins without an API key share one place, so only one of them works at a time.</span>
        <span>Vix Code shows only what an agent reports: its time, the cost it says it used and its usage limits.</span>
      </span>}
      footer={<>
        {problem && <span role="alert" className="block text-danger">{problem}</span>}
        Vix Code never reads or keeps a sign-in.{gateways && ` A gateway’s token stays in ${THIS_HOST.inSentence}’s keychain.`}
      </>}>
      {all.map((row) => {
        const list = lists.find((each) => each.agent === row.kind);
        return <AccountSetting key={row.kind} row={row} list={list} problem={refused === row.kind ? state.profileProblem : null}
          change={async (change) => {
            const done = await store.changeProfiles(row.kind, change);
            setRefused(done ? null : row.kind);
            return done;
          }} />;
      })}
    </SettingsGroup>
  );
}

/** One agent: its mark and name over its sign-ins' state, what it reported this month at the right; it unfolds to them. */
function AccountSetting({ row, list, problem, change }: { row: AccountRow; list: AgentProfiles | undefined; problem: string | null; change: (change: ProfileChange) => Promise<boolean> }) {
  const shown = useShown(row.name);
  const mark = <span className={`flex h-5 w-4 shrink-0 items-center justify-center ${row.quiet ? "opacity-70" : ""}`}><ProductMark kind={row.kind} /></span>;
  const month = row.reported && <span title="This month" className="text-xs text-fg-secondary tabular-nums"><span className="sr-only">This month: </span>{row.month}</span>;
  if (list) return (
    <SettingFold label={row.name} icon={mark} detail={signInWords(row, list.profiles)} value={month} holds={[row.name]}>
      <AgentSignIns list={list} problem={problem} change={change} />
    </SettingFold>
  );
  if (!shown) return null;
  return (
    <div data-setting={row.name} className={`${SETTING} gap-x-3!`}>
      {mark}
      <div className="min-w-40 flex-1">
        <h3 className={`font-medium ${row.quiet ? "text-fg-secondary" : "text-fg"}`}>{row.name}</h3>
        <p className="mt-0.5 text-xs text-fg-secondary">{row.signIn}</p>
      </div>
      {month}
    </div>
  );
}

/** Each agent's own usage-limit windows, as it reported them, a block per sign-in, drawn by the usage panel's
 *  `SignInGroup`; "Not reported" (or why not) where it said nothing. */
function UsageLimits({ rows }: { rows: readonly AccountRow[] }) {
  const read = useLimits();
  const view = useComfort().settings.limitView;
  const older = read.engine === "older";
  return (
    <SettingsGroup title="Usage limits" terms={["Usage limits", "limit", "5-hour", "weekly", "reset", "used", "left", ...rows.map((row) => row.name)]}
      description="As each agent reported them. Vix Code never estimates a limit."
      more="Claude Code reports its limits while it works, so they show after its first turn here. Codex reports them when asked."
      action={older ? undefined : <Segmented label="Show limits as" value={view} onChange={(next) => comfortStore.setLimitView(next)}
        options={[{ value: "used", label: "Used" }, { value: "left", label: "Left" }]} />}>
      {older ? <p className={`${SETTING} text-fg-secondary`}>Update the engine to show usage limits.</p>
        : rows.map((row) => <LimitSetting key={row.kind} row={row} read={read} />)}
    </SettingsGroup>
  );
}

function LimitSetting({ row, read }: { row: AccountRow; read: Limits & { now: number } }) {
  const [state] = useStore();
  const view = useComfort().settings.limitView;
  const shown = useShown(row.name);
  if (!shown) return null;
  const own = read.reads.find((each) => each.agent === row.kind);
  const list = state.profiles?.find((each) => each.agent === row.kind)?.profiles ?? [];
  const groups = own ? signInLimits(own, read.kept, list, read.now) : [];
  const quiet = read.loadedAt === null ? "Reading…" : read.engine === "unavailable" && !own ? "The engine didn’t answer" : stateWords(own?.state ?? "notReported");
  const said = groups.some((group) => group.windows.length);
  return (
    <div className={`flex min-h-12 gap-x-3 px-4 ${said ? "flex-wrap items-start" : "items-center"}`}>
      <span className={`flex h-5 w-4 shrink-0 items-center justify-center ${said ? "mt-3" : ""} ${row.quiet ? "opacity-70" : ""}`}><ProductMark kind={row.kind} /></span>
      <h3 className={`min-w-32 font-medium ${said ? "mt-3" : ""} ${row.quiet ? "text-fg-secondary" : "text-fg"}`}>{row.name}</h3>
      {said ? (
        <div className="-mr-2 min-w-60 flex-1 py-0.5">
          {groups.map((group) => <SignInGroup key={group.id} group={group} quiet={quiet} view={view} now={read.now} />)}
        </div>
      ) : <p className="ml-auto text-xs text-fg-tertiary">{quiet}</p>}
    </div>
  );
}

type Kind = "own" | CloudKind | "openrouter" | "gateway";
type ProfileChange = Parameters<Store["changeProfiles"]>[1];

function AgentSignIns({ list, problem, change }: { list: AgentProfiles; problem: string | null; change: (change: ProfileChange) => Promise<boolean> }) {
  const [state, store] = useStore();
  const [adding, setAdding] = useState(false);
  // The form gives the focus back to the button that opened it.
  const opened = useRef(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("own");
  const [region, setRegion] = useState("");
  const [account, setAccount] = useState("");
  const [gateway, setGateway] = useState(OPENROUTER);
  const [token, setToken] = useState("");
  const claude = list.agent === "claudeCode";
  const kinds: { value: Kind; label: string }[] = [
    { value: "own", label: "Anthropic" },
    ...(claude && laneFeature(state.engine, "claudeProviders") ? [{ value: "bedrock" as const, label: CLOUD_NAMES.bedrock }, { value: "vertex" as const, label: CLOUD_NAMES.vertex }] : []),
    ...(claude && laneFeature(state.engine, "claudeGateways") ? [{ value: "openrouter" as const, label: "OpenRouter" }, { value: "gateway" as const, label: "Another gateway" }] : []),
  ];
  const cloud = kind === "bedrock" || kind === "vertex" ? CLOUD_FIELDS[kind] : null;
  const through = kind === "openrouter" || kind === "gateway";
  const agent = agentName(list.agent, state.agents);
  const order = list.profiles.map((profile) => profile.id);
  // Its own command for the usual sign-in; a sandboxed agent that can't be lent that one needs one added here instead.
  const info = state.agents?.find((each) => each.kind === list.agent);
  const usual = info?.usualSignIn ? info.signIn : info?.level === "sandboxed" ? "" : null;
  const note = usualNote(info);
  const here = signsInHere(list.agent, state.agents);
  const [signing, signIn] = useSigningIn(list.agent);
  // An agent whose usual sign-in isn't used here has one button: it names the next sign-in and opens it, quietly once
  // there is one. One that is still empty has its own.
  const oneButton = note !== null && here;
  const empty = list.profiles.some((profile) => profile.id !== DEFAULT_PROFILE && !profile.signedIn);
  const signedIn = list.profiles.some((profile) => profile.id !== DEFAULT_PROFILE && profile.signedIn);
  const signInNew = async () => {
    const before = new Set(list.profiles.map((profile) => profile.id));
    if (!await change({ add: nextSignInName(list.profiles) })) return;
    const made = store.get().profiles?.find((each) => each.agent === list.agent)?.profiles.find((profile) => !before.has(profile.id));
    if (made) void signIn(made);
  };
  const complete = !!name.trim() && (!cloud || (!!region.trim() && !!account.trim())) && (!through || (!!token.trim() && Object.values(gateway).every((each) => !!each.trim())));
  const choose = (next: Kind) => {
    setKind(next);
    setToken("");
    setGateway(next === "openrouter" ? OPENROUTER : { address: "", small: "", middle: "", large: "" });
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!complete) return;
    void change(through ? { add: name, gateway, token }
      : { add: name, ...(kind === "bedrock" || kind === "vertex" ? { provider: { kind, region: region.trim(), name: account.trim() } } : {}) }).then((done) => {
      if (!done) return;
      setAdding(false);
      setName("");
      setRegion("");
      setAccount("");
      choose(kind);
    });
  };
  return (
    <div className="pb-3">
      {list.profiles.length > (note ? 2 : 1) && (
        <p className="pr-4 pb-1 pl-11 text-xs text-fg-tertiary">
          {list.profiles.some((profile) => profile.provider) ? "Used in this order. A cloud, a gateway and your own account never take over from each other."
            : "Used in this order. At a usage limit, work goes on with the next."}
          {claude && list.profiles.some((profile) => profile.id !== DEFAULT_PROFILE && !profile.provider) && " Before you remove one, choose “Sign out of …” in an agent’s terminal: Claude Code keeps the sign-in."}
        </p>
      )}
      <ol aria-label={`${agent} sign-ins`}>
        {list.profiles.map((profile, index) => (
          <SignInRow key={profile.id} usual={usual} note={profile.id === DEFAULT_PROFILE ? note : null} more={note !== null}
            signIn={here && profile.id !== DEFAULT_PROFILE && !profile.provider && signing?.profile !== profile.id ? () => void signIn(profile) : null}
            terminal={signing?.profile === profile.id && <SigningIn agent={agent} name={profileName(profile)} signing={signing} signedIn={profile.signedIn} again={() => void signIn(profile)} close={() => void signIn(null)} />} check={profile.provider ? () => change({ check: profile.id }) : null} agent={agent} profile={profile} same={list.profiles.find((each) => each.id === profile.sameAccountAs)} first={index === 0} last={index === list.profiles.length - 1}
            renew={profile.provider?.kind === "gateway" ? (token) => change({ renew: profile.id, token }) : null}
            move={(by) => void change({ order: moveProfile(order, profile.id, by) })}
            remove={() => void change({ remove: profile.id })} />
        ))}
      </ol>
      {oneButton && !empty && list.profiles.length < 8 && (signedIn
        ? <Button size="sm" variant="plain" className="mt-1 ml-9" onClick={() => void signInNew()}><Plus aria-hidden size={13} />Add another sign-in</Button>
        : <Button size="sm" variant="primary" className="mt-1 ml-11" onClick={() => void signInNew()}>Sign in to {agent}</Button>
      )}
      {!oneButton && list.profiles.length < 8 && !adding && (
        <Button variant="plain" size="sm" className="mt-1 ml-9" autoFocus={opened.current} aria-label={`Add ${withArticle(agent)} sign-in`} onClick={() => { opened.current = true; setAdding(true); }}><Plus aria-hidden size={13} />Add a sign-in</Button>
      )}
      {list.profiles.length < 8 && adding && (
        <form onSubmit={add} className="mt-1 flex flex-wrap items-center gap-2 pr-4 pl-11"
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setAdding(false); } }}>
          {kinds.length > 1 && <span className="flex basis-full"><Segmented label="Kind of Claude Code sign-in" value={kind} onChange={choose} options={kinds} /></span>}
          <input autoFocus aria-label={`Name of another ${agent} sign-in`} placeholder="Another sign-in, such as Work" value={name} maxLength={40}
            onChange={(event) => setName(event.target.value)} className={`${FIELD} min-w-40 flex-1`} />
          {cloud && (
            <span className="flex basis-full flex-wrap gap-2">
              <CloudField label={cloud.region} hint={cloud.regionHint} value={region} set={setRegion} limit={32} />
              <CloudField label={cloud.name} hint={cloud.nameHint} value={account} set={setAccount} limit={140} />
            </span>
          )}
          {through && (
            <>
              <span className="flex basis-full flex-wrap gap-2">
                {kind === "gateway" && <CloudField label="Address" hint="https://gateway.acme.com" value={gateway.address} set={(address) => setGateway({ ...gateway, address })} limit={300} />}
                <TokenField value={token} set={setToken} />
              </span>
              <span className="flex basis-full flex-wrap gap-2">
                <CloudField label="Small model" hint="Its name for Haiku" value={gateway.small} set={(small) => setGateway({ ...gateway, small })} limit={200} />
                <CloudField label="Middle model" hint="Its name for Sonnet" value={gateway.middle} set={(middle) => setGateway({ ...gateway, middle })} limit={200} />
                <CloudField label="Large model" hint="Its name for Opus" value={gateway.large} set={(large) => setGateway({ ...gateway, large })} limit={200} />
              </span>
            </>
          )}
          {cloud && <p className="min-w-60 flex-1 text-xs text-fg-tertiary">{cloud.note}</p>}
          {through && (
            <div className="flex min-w-60 flex-1 flex-col gap-1 text-xs text-fg-tertiary">
              <p>{GATEWAY_WORDS.token}</p>
              <p>{GATEWAY_WORDS.models}</p>
              <p>{GATEWAY_WORDS.trust} {GATEWAY_WORDS.cost}</p>
              {isThisComputer(gateway.address) && <p className="text-warning">{GATEWAY_WORDS.local}</p>}
            </div>
          )}
          <Button size="sm" variant="plain" onClick={() => setAdding(false)}>Cancel</Button>
          <Button size="sm" type="submit" disabled={!complete}>Add</Button>
        </form>
      )}
      {problem && <p role="alert" className="mt-2 pr-4 pl-11 text-xs text-danger">{problem}</p>}
    </div>
  );
}

/** A sign-in open in a terminal here: its page, or why it didn't open. `before`: it was signed in already. */
interface Signing { profile: string; before: boolean; page: string | null; error: string | null }

/** The one sign-in of an agent that is open here. It ends with the page: nothing of its terminal is kept. */
function useSigningIn(agent: string): [Signing | null, (profile: Profile | null) => Promise<void>] {
  const [signing, setSigning] = useState<Signing | null>(null);
  // The attempt that counts: a terminal that opens after its row was closed, or the page left, is ended at once.
  const now = useRef<{ page: string | null } | null>(null);
  const end = () => {
    const page = now.current?.page;
    now.current = null;
    if (page) void terminalSessions.endSignIn(page);
  };
  useEffect(() => end, []);
  return [signing, async (profile) => {
    end();
    if (!profile) return setSigning(null);
    const attempt = { page: null as string | null };
    now.current = attempt;
    const started = { profile: profile.id, before: profile.signedIn, page: null, error: null };
    setSigning(started);
    const opened = await terminalSessions.newSignIn(agent, profile.id, 80, 15);
    if (now.current !== attempt) {
      if ("page" in opened) void terminalSessions.endSignIn(opened.page);
      return;
    }
    if ("page" in opened) attempt.page = opened.page;
    setSigning({ ...started, ...opened });
  }];
}

/** Under its row: the agent's own sign-in while it runs, and how it went. The row turns to Signed in by itself: the engine
 *  is asked every two seconds, and once more when the program ends. */
function SigningIn({ agent, name, signing, signedIn, again, close }: { agent: string; name: string; signing: Signing; signedIn: boolean; again: () => void; close: () => void }) {
  const [, store] = useStore();
  useSyncExternalStore(terminalSessions.subscribe, terminalSessions.version);
  const { page, error, before } = signing;
  const tab = page ? terminalSessions.lane(page).tabs[0] : undefined;
  const ended = tab?.state === "ended";
  useEffect(() => {
    if (!page) return;
    void store.refreshProfiles();
    if (ended) return;
    const timer = setInterval(() => void store.refreshProfiles(), 2_000);
    return () => clearInterval(timer);
  }, [page, ended, store]);
  // The program ended and the sign-in is there: nothing is left to say.
  const done = ended && signedIn && !before;
  useEffect(() => { if (done) close(); }, [done]);
  const words = error ?? (!tab ? `Opening ${agent}…` : ended ? (signedIn ? `${agent} ended.` : `${agent} ended, and this isn’t signed in yet.`)
    : signedIn && !before ? "Signed in. You can close this." : `This is ${agent}’s own sign-in. Vix Code doesn’t keep what you type.`);
  return (
    <section aria-label={`Sign in to ${agent} · ${name}`} className="mt-1.5 mb-1 overflow-hidden rounded-card border border-hairline">
      {page && tab && <div className="flex h-72 flex-col border-b border-hairline bg-surface-content"><Suspense><SignInTerminal page={page} /></Suspense></div>}
      <div className="flex min-h-9 items-center gap-2 py-1 pr-2 pl-3 text-xs">
        <p role={error ? "alert" : "status"} className={`min-w-0 flex-1 ${error ? "text-danger" : "text-fg-secondary"}`}>{words}</p>
        {(error || ended) && <Button size="sm" onClick={again}>Try again</Button>}
        <Button size="sm" variant="plain" onClick={close}>{error || ended || signedIn ? "Close" : "Cancel"}</Button>
      </div>
    </section>
  );
}

/** The command the person copies into their terminal, set apart from the sentence around it. */
function WithCommand({ words, command }: { words: string; command: string }) {
  const at = command ? words.indexOf(command) : -1;
  if (at < 0) return words;
  return <>{words.slice(0, at)}<code className="font-mono text-[11px] text-fg-secondary">{command}</code>{words.slice(at + command.length)}</>;
}

function CloudField({ label, hint, value, set, limit }: { label: string; hint: string; value: string; set: (value: string) => void; limit: number }) {
  return (
    <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-fg-secondary">
      {label}
      <input placeholder={hint} value={value} maxLength={limit} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
        onChange={(event) => set(event.target.value)} className={`${FIELD} font-mono text-xs`} />
    </label>
  );
}

/** A token is typed here once: masked, and never shown again. */
function TokenField({ value, set }: { value: string; set: (value: string) => void }) {
  return (
    <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-fg-secondary">
      Token
      <input type="password" autoComplete="new-password" spellCheck={false} value={value} maxLength={4_000}
        onChange={(event) => set(event.target.value)} className={`${FIELD} font-mono text-xs`} />
    </label>
  );
}

function SignInRow({ agent, usual, note, more, signIn, terminal, profile, same, first, last, check, renew, move, remove }: {
  /** One sign-in here holds several, one for each provider. */ more: boolean; /** Opens the agent's own sign-in under the row; null when it can't be, or is open. */ signIn: (() => void) | null; terminal: ReactNode;
  check: (() => Promise<boolean>) | null; renew: ((token: string) => Promise<boolean>) | null; agent: string; /** What to know about this one, in place of how to sign in. */ note: string | null; /** The agent's own command for the usual sign-in; null when it isn't known, "" when that one can't be used here. */ usual: string | null; profile: Profile; same: Profile | undefined; first: boolean; last: boolean; move: (by: -1 | 1) => void; remove: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const cloud = cloudRow(profile);
  const provider = profile.provider;
  const names = !provider ? "" : (provider.kind === "gateway" ? [provider.small, provider.middle, provider.large] : [provider.region, provider.name]).join(" · ");
  const ask = () => {
    setChecking(true);
    void check?.().finally(() => setChecking(false));
  };
  return (
    <li className="py-1 pr-3 pl-11 text-[13px]">
      <div className="flex min-h-7 items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-fg">
          {profileName(profile)}
          {cloud && <span className="text-xs text-fg-secondary"> · {cloud.cloud}</span>}
        </span>
        {!note && <StatusDot tone={checking ? "running" : cloud?.tone ?? (profile.signedIn ? "done" : profile.refused ? "failed" : "draft")}
          word={checking ? "Checking…" : cloud?.word ?? (profile.signedIn ? "Signed in" : profile.refused ? "Refused" : "Not signed in")} wordClassName="text-xs text-fg-secondary" />}
        {signIn && !profile.signedIn && <Button size="sm" variant="primary" aria-label={`Sign in to ${agent} · ${profileName(profile)}`} onClick={signIn}>Sign in</Button>}
        {signIn && profile.signedIn && more && <Button size="sm" variant="plain" aria-label={`Add a provider to ${profileName(profile)}`} onClick={signIn}>Add a provider</Button>}
        {renew && token === null && <Button size="sm" variant="plain" aria-label={`Replace the token of ${profileName(profile)}`} onClick={() => setToken("")}>Replace token</Button>}
        {check && <Button size="sm" disabled={checking} title={renew ? "Asks the gateway whether it takes the token. No model runs." : "Sends Claude one very short message through this account"} aria-label={`Check ${profileName(profile)}`} onClick={ask}>Check</Button>}
        {!note && <span className="flex items-center">
          <button type="button" aria-label={`Use ${profileName(profile)} earlier`} disabled={first} onClick={() => move(-1)}
            className="grid size-6 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg disabled:opacity-40"><ArrowUp size={13} aria-hidden /></button>
          <button type="button" aria-label={`Use ${profileName(profile)} later`} disabled={last} onClick={() => move(1)}
            className="grid size-6 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg disabled:opacity-40"><ArrowDown size={13} aria-hidden /></button>
          {profile.id !== DEFAULT_PROFILE ? (
            <button type="button" aria-label={`Remove the ${agent} sign-in ${profileName(profile)}`} onClick={remove}
              className="grid size-6 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-danger"><Trash2 size={13} aria-hidden /></button>
          ) : <span aria-hidden className="size-6" />}
        </span>}
      </div>
      {provider && (
        <p className="selectable font-mono text-[11px] text-fg-tertiary [overflow-wrap:anywhere]">{names}</p>
      )}
      {cloud?.detail && <p className="selectable text-xs text-fg-secondary"><WithCommand words={cloud.detail} command={provider?.kind === "gateway" ? "" : provider!.signIn} /></p>}
      {same && <p className="text-xs text-warning">Same account as {profileName(same)}, so it has the same limit and is skipped.</p>}
      {!note && !cloud && profile.refused && <p className="text-xs text-fg-secondary">{refusedWords(profile.refused, agent)}</p>}
      {note && <p className="text-xs text-fg-secondary">{note}</p>}
      {terminal}
      {!note && !cloud && !profile.signedIn && !signIn && !terminal && profile.refused !== "accountUnsupported" && (profile.id !== DEFAULT_PROFILE || usual !== "") && (
        <p className="text-xs text-fg-secondary">
          {profile.id !== DEFAULT_PROFILE ? `Install ${agent} on ${THIS_HOST.inSentence} to sign in.`
            : usual ? <WithCommand words={`Sign in with ${usual} in a terminal.`} command={usual} /> : "Sign in with the agent’s own command in a terminal."}
        </p>
      )}
      {renew && token !== null && (
        <form className="mt-1 mb-1 flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          void renew(token).then((done) => { if (done) setToken(null); });
        }}>
          <TokenField value={token} set={setToken} />
          <Button size="sm" type="submit" disabled={!token.trim()}>Replace</Button>
          <Button size="sm" variant="plain" onClick={() => setToken(null)}>Cancel</Button>
        </form>
      )}
    </li>
  );
}
