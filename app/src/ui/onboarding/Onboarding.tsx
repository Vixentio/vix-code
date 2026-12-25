import { ArrowRight, Check, FolderOpen, GitBranch, Plus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { ProductMark } from "../AgentMarks.tsx";
import { Watermark } from "./Backdrop.tsx";
import { ALL_ON, Cube } from "./Cube.tsx";
import "./onboarding.css";
import type { SetupAgent, SetupModel } from "./setup.ts";
import { BackButton, SignInForm, type SignInPorts } from "./SignInForm.tsx";

export type StartWith = "folder" | "clone" | "new" | "look";
export interface SetupResult { agents: string[]; agent: string | null; model: string; effort: string; start: StartWith }

export interface SetupPorts extends SignInPorts {
  /** The person signed in on this page. */
  entered: () => void;
  /** Looks again for agents on this computer. */
  check: () => void;
  finish: (result: SetupResult) => void;
}

type Step = "welcome" | "agents" | "model" | "signIn" | "ready" | "open";
const CAMERA: Record<Step, string> = { welcome: "welcome", agents: "steps", model: "steps", signIn: "signIn", ready: "ready", open: "open" };
const SHORT_LIST = 6, SHORT_MODELS = 7;

/** The first open: which of the agents on this computer, what new requests use, an account or none, and a first project.
 *  Each choice fills the mark's lanes, so the logo is the progress. Every step can be skipped, and Back keeps what was
 *  chosen. `agents` is null while the computer is looked through; `account` is the email of who is signed in already. */
export function Onboarding({ agents, account, ports }: { agents: readonly SetupAgent[] | null; account: string | null; ports: SetupPorts }) {
  const [step, setStep] = useState<Step>("welcome");
  const [leaving, setLeaving] = useState(false);
  // Until the person picks, the ones signed in are picked, and follow what is found.
  const [picks, setPicks] = useState<string[] | null>(null);
  const [first, setFirst] = useState<string | null>(null);
  const [models, setModels] = useState<Record<string, string>>({});
  const [efforts, setEfforts] = useState<Record<string, string>>({});
  const [email, setEmail] = useState(account);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pane = useRef<HTMLDivElement>(null);

  useEffect(() => () => clearTimeout(timer.current), []);
  // The new step's title takes the focus, so the keyboard and VoiceOver start there.
  useEffect(() => { if (step !== "welcome") pane.current?.querySelector<HTMLElement>("[data-title], input[type=email]")?.focus({ preventScroll: true }); }, [step]);

  const go = (next: Step) => {
    if (leaving) return;
    setLeaving(true);
    timer.current = setTimeout(() => { setStep(next); setLeaving(false); }, 170);
  };
  const order: readonly Step[] = account === null ? ["welcome", "agents", "model", "signIn", "ready"] : ["welcome", "agents", "model", "ready"];
  const next = () => go(order[order.indexOf(step) + 1]!);
  const back = () => go(order[order.indexOf(step) - 1]!);

  const chosen = (picks ?? (agents ?? []).filter((agent) => agent.state === "ready").map((agent) => agent.id)).filter((id) => agents?.some((agent) => agent.id === id));
  const picked = chosen.map((id) => agents!.find((agent) => agent.id === id)!);
  const agent = picked.find((each) => each.id === first) ?? picked[0] ?? null;
  const model = agent && (agent.models.find((each) => each.id === models[agent.id]) ?? agent.models[0] ?? null);
  const effort = agent && model ? model.efforts.find((each) => each.id === efforts[agent.id]) ?? model.efforts[0] : undefined;

  const finish = (start: StartWith) => {
    setStep("open");
    timer.current = setTimeout(() => ports.finish({ agents: chosen, agent: agent?.id ?? null, model: model?.id ?? "", effort: effort?.id ?? "", start }), 760);
  };

  const building = step === "agents" || step === "model";
  const complete = step === "ready" || step === "open";
  const on = (lane: number) => complete || (lane < 3 ? building && lane < chosen.length : lane < 6 ? step === "model" && !(lane === 5 && !effort?.id) : false);
  const riding = (lane: number): { key: string; node: ReactNode } | null => {
    if (complete) return null;
    if (lane < 3) {
      const extra = chosen.length - 2;
      if (lane === 2 && chosen.length > 3) return { key: `+${extra}`, node: <text x="7" y="28">+{extra}</text> };
      const each = picked[lane];
      return each ? { key: each.id, node: <g transform="translate(7.1 9)"><ProductMark kind={each.id} size={20} tone="quiet" /></g> } : null;
    }
    const words = [agent?.name, model?.name, effort?.id ? effort.name : ""][lane - 3];
    return words ? { key: words, node: <text x="12" y="25.5">{words}</text> } : null;
  };

  return (
    <div data-onboarding className="ob-root">
      <div className="ob-camera" data-at={CAMERA[step]}>
        <div className="ob-layer" data-hidden={building || complete || undefined}><Watermark assemble /></div>
        <div className="ob-layer" data-hidden={!(building || complete) || undefined}>
          <Cube on={on} content={riding} faint className="ob-build" />
        </div>
      </div>

      {step !== "welcome" && step !== "open" && step !== "ready" && (
        <header data-tauri-drag-region className="absolute inset-x-0 top-0 z-10 flex h-[84px] items-center justify-between px-[7cqw] pt-5">
          <BackButton onClick={back} />
          {step !== "signIn" && <button type="button" className="ob-button ob-plain -mr-3.5" onClick={() => go("ready")}>Skip setup</button>}
        </header>
      )}

      <div ref={pane} key={step} className={`h-full ${leaving ? "ob-out" : ""}`}>
        {step === "welcome" && <Welcome onNext={() => go("agents")} onSkip={() => go("ready")} />}
        {step === "agents" && (
          <Pane title="Pick your agents" lead={leadFor(agents)} next={{ label: "Continue", disabled: !chosen.length, run: next }}
            note={agents?.length && !chosen.length ? "Pick at least one." : undefined}>
            {agents === null ? <Looking /> : agents.length ? (
              <AgentList agents={agents} chosen={chosen} toggle={(id) => setPicks(chosen.includes(id) ? chosen.filter((each) => each !== id) : [...chosen, id])} />
            ) : (
              <button type="button" className="ob-button ob-secondary self-start" onClick={ports.check}><RefreshCw aria-hidden size={16} />Check again</button>
            )}
          </Pane>
        )}
        {step === "model" && agent && model && (
          <Pane title="Set your default" lead="New requests start with this. You can change it on any request." next={{ label: "Continue", run: next }}>
            <ModelChoice picked={picked} agent={agent} model={model} effort={effort?.id ?? ""}
              onAgent={setFirst} onModel={(id) => setModels({ ...models, [agent.id]: id })} onEffort={(id) => setEfforts({ ...efforts, [agent.id]: id })} />
          </Pane>
        )}
        {step === "signIn" && (
          <div className="ob-in flex h-full justify-center overflow-y-auto px-6 py-12" style={{ "--base": "140ms" } as CSSProperties}>
            <div className="my-auto">
              <SignInForm ports={ports} onSignedIn={(address) => { setEmail(address); ports.entered(); go("ready"); }} onLocal={() => { setEmail(null); go("ready"); }} />
            </div>
          </div>
        )}
        {step === "ready" && <Ready start={agent && [agent.name, model?.id ? model.name : "", effort?.id ? `${effort.name.toLowerCase()} effort` : ""].filter(Boolean).join(", ")} email={email} onStart={finish} onSignIn={() => go("signIn")} />}
      </div>
    </div>
  );
}

function leadFor(agents: readonly SetupAgent[] | null): string {
  if (!agents) return "Looking for the coding agents on this Mac.";
  if (!agents.length) return "No coding agent was found on this Mac. Install one, such as Claude Code or Codex, then check again.";
  return `${agents.length === 1 ? "This one is" : "These are"} on this Mac. Each keeps its own sign-in and plan.`;
}

function Welcome({ onNext, onSkip }: { onNext: () => void; onSkip: () => void }) {
  return (
    <div data-tauri-drag-region className="flex h-full flex-col items-center justify-center px-8 pb-6 text-center">
      <Cube on={ALL_ON} assemble className="h-[84px]! w-[84px]! shrink-0" />
      <div className="ob-in mt-7 flex flex-col items-center" style={{ "--base": "620ms" } as CSSProperties}>
        <h1 className="ob-display ob-hero">Multiplayer coding agents,<br />in one conversation.</h1>
        <p className="ob-lead mt-6 text-[19px]! leading-7!">Your agents and your team. On your Mac.</p>
        <div className="mt-10 flex items-center gap-2">
          <button type="button" className="ob-button ob-primary h-12! px-6!" onClick={onNext}>Set up Vix Code<ArrowRight aria-hidden size={17} /></button>
        </div>
        <button type="button" className="ob-button ob-plain mt-2" onClick={onSkip}>Skip setup</button>
      </div>
    </div>
  );
}

/** A choosing step: words and choices on the left, the mark being built on the right. */
/** One step. Its choices scroll by themselves when there are many or the window is small; the button stays in view. */
function Pane({ title, lead, note, next, children }: {
  title: string; lead: string; note?: string; next: { label: string; disabled?: boolean; run: () => void }; children: ReactNode;
}) {
  return (
    <form className="ob-in flex h-full w-[min(536px,86cqw)] ob-pane flex-col [margin-left:7cqw]" style={{ "--base": "140ms" } as CSSProperties}
      onSubmit={(event) => { event.preventDefault(); if (!next.disabled) next.run(); }}>
      <h1 data-title tabIndex={-1} className="ob-display ob-title outline-none">{title}</h1>
      <p className="ob-lead mt-3">{lead}</p>
      <div className="ob-scroll">{children}</div>
      <div className="flex shrink-0 items-center gap-4">
        <button type="submit" className="ob-button ob-primary min-w-32" disabled={next.disabled}>{next.label}</button>
        {note && <p className="text-fg-secondary">{note}</p>}
      </div>
    </form>
  );
}

/** The list's own shape while the engine looks. */
function Looking() {
  return <div aria-hidden className="grid grid-cols-2 gap-2.5">{[0, 1, 2, 3].map((each) => <div key={each} className="ob-looking h-[68px] rounded-[10px]" />)}</div>;
}

function AgentList({ agents, chosen, toggle }: { agents: readonly SetupAgent[]; chosen: readonly string[]; toggle: (id: string) => void }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <div className="grid grid-cols-2 gap-2.5" role="group" aria-label="Agents">
        {(all ? agents : agents.slice(0, SHORT_LIST)).map((agent) => (
          <button key={agent.id} type="button" role="checkbox" aria-checked={chosen.includes(agent.id)} className="ob-choice h-[68px]" onClick={() => toggle(agent.id)}>
            <ProductMark kind={agent.id} size={24} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[15px] font-medium tracking-[-0.01em]">{agent.name}</span>
              <span className="truncate text-fg-secondary">{agent.state === "signIn" ? "Not signed in yet" : agent.version ?? "Ready"}</span>
            </span>
            <span className="ob-tick"><Check aria-hidden size={14} strokeWidth={3} /></span>
          </button>
        ))}
      </div>
      {agents.length > SHORT_LIST && (
        <button type="button" className="ob-link mt-4 self-start text-fg-secondary!" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${agents.length} agents`}</button>
      )}
    </>
  );
}

function ModelChoice({ picked, agent, model, effort, onAgent, onModel, onEffort }: {
  picked: readonly SetupAgent[]; agent: SetupAgent; model: SetupModel; effort: string; onAgent: (id: string) => void; onModel: (id: string) => void; onEffort: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const many = agent.models.length > SHORT_MODELS;
  // The chosen one is always there to be seen.
  const shown = all || !many ? agent.models : agent.models.filter((each, index) => index < SHORT_MODELS || each.id === model.id);
  return (
    <div className="flex flex-col gap-5">
      {picked.length > 1 && (
        <Row label="Agent">
          <div role="radiogroup" aria-label="Agent" className="flex flex-wrap gap-2">
            {picked.map((each) => (
              <button key={each.id} type="button" role="radio" aria-checked={each.id === agent.id} className="ob-choice h-11 w-auto! gap-2.5! text-[15px] font-medium" onClick={() => onAgent(each.id)}>
                <ProductMark kind={each.id} size={18} />{each.name}
              </button>
            ))}
          </div>
        </Row>
      )}
      <Row label="Model">
        <div key={agent.id} role="radiogroup" aria-label="Model" className="ob-swap-in grid grid-cols-2 gap-2">
          {shown.map((each, index) => (
            <button key={each.id} type="button" role="radio" aria-checked={each.id === model.id} className={`ob-choice ${index ? "h-12" : "col-span-2 h-[62px]"}`} onClick={() => onModel(each.id)}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[15px] font-medium tracking-[-0.01em]">{each.name}</span>
                {each.detail && <span className="truncate text-fg-secondary">{each.detail}</span>}
              </span>
              <span className="ob-tick" data-round><Check aria-hidden size={13} strokeWidth={3} /></span>
            </button>
          ))}
        </div>
        {many && <button type="button" className="ob-link mt-3 text-fg-secondary!" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${agent.models.length} models`}</button>}
      </Row>
      {model.efforts.length > 0 && (
        <Row label="Effort">
          <div role="radiogroup" aria-label="Effort" className="flex flex-wrap gap-2">
            {model.efforts.map((each) => (
              <button key={each.id} type="button" role="radio" aria-checked={(effort || model.efforts[0]!.id) === each.id} className="ob-choice h-9 w-auto! px-3.5!" onClick={() => onEffort(each.id)}>{each.name}</button>
            ))}
          </div>
        </Row>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div><p className="mb-2 text-[13px] font-medium">{label}</p>{children}</div>;
}

function Ready({ start, email, onStart, onSignIn }: { start: string | null; email: string | null; onStart: (start: StartWith) => void; onSignIn: () => void }) {
  return (
    <div className="flex h-full flex-col items-center px-8 text-center [padding-top:37cqh]">
      <div className="ob-in flex flex-col items-center" style={{ "--base": "380ms" } as CSSProperties}>
        <h1 data-title tabIndex={-1} className="ob-display ob-hero outline-none">Open a project.</h1>
        <p className="ob-lead mt-5 text-[17px]! leading-7!">{start && <>New requests start with {start}.<br /></>}
          {email !== null ? <>{email ? `Signed in as ${email}.` : "You’re signed in."}</> : <>You’re using Vix Code without an account. <button type="button" className="ob-link" onClick={onSignIn}>Sign in</button></>}
        </p>
        <div className="mt-10 flex flex-wrap items-center justify-center gap-2.5">
          <button type="button" className="ob-button ob-primary h-12! px-6!" onClick={() => onStart("folder")}><FolderOpen aria-hidden size={18} />Open a folder</button>
          <button type="button" className="ob-button ob-secondary h-12!" onClick={() => onStart("clone")}><GitBranch aria-hidden size={18} />Clone a repository</button>
          <button type="button" className="ob-button ob-secondary h-12!" onClick={() => onStart("new")}><Plus aria-hidden size={18} />New project</button>
        </div>
        <button type="button" className="ob-button ob-plain mt-3" onClick={() => onStart("look")}>Look around first</button>
      </div>
    </div>
  );
}
