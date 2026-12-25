import { useEffect, useRef, useState } from "react";

import appIcon from "../../../../src-tauri/icons/128x128@2x.png";
import { ALL_ON, Cube } from "./Cube.tsx";
import "./onboarding.css";

/** The mark's own lanes as an arrow: a right-pointing chevron made of two of its bars. */
function Chevron({ x }: { x: number }) {
  return <g transform={`translate(${x} 0)`}><path d="M0 0H15L35 30H20Z" /><path d="M0 64H15L35 34H20Z" /></g>;
}

/** What the disk image's window shows behind Finder's two icons. Finder shows a still picture, so this one is still. */
export function DiskArtwork() {
  return (
    <div data-onboarding className="ob-root ob-disk">
      <Cube on={ALL_ON} className="ob-disk-mark" />
      <h1 className="ob-display absolute inset-x-0 top-[46px] text-center text-[30px] leading-none">Drag to install</h1>
      <svg aria-hidden viewBox="0 0 112 64" fill="currentColor" className="absolute top-[190px] left-1/2 w-[92px] -translate-x-1/2">
        <g opacity=".22"><Chevron x={0} /></g><g opacity=".5"><Chevron x={38} /></g><Chevron x={76} />
      </svg>
    </div>
  );
}

type Phase = "ask" | "moving" | "done" | "refused";

/** Shown when Vix Code is opened straight from the disk image: it moves itself, and the move is what you see. */
export function InstallWindow({ applications, installed = null, current = false, move, open }: {
  /** The system's own picture of the Applications folder. */
  applications: string | null;
  /** The version in Applications already; `current`: it's this one or a newer one. */
  installed?: string | null;
  current?: boolean;
  /** Each answers what went wrong, or null. */
  move: () => Promise<string | null>;
  open: () => Promise<string | null>;
}) {
  const [phase, setPhase] = useState<Phase>("ask");
  const [problem, setProblem] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function refuse(words: string) {
    setProblem(words);
    setPhase("refused");
  }
  async function start() {
    const refusal = await open();
    if (refusal) refuse(refusal);
  }
  async function install() {
    setPhase("moving");
    const refusal = await move();
    if (refusal) return refuse(refusal);
    setPhase("done");
    timer.current = setTimeout(() => void start(), 1100);
  }
  const [title, words] = {
    ask: current ? ["Already installed", `Vix Code ${installed} is in your Applications folder.`]
      : installed ? ["Update Vix Code", `It replaces ${installed} in your Applications folder, then opens.`]
        : ["Install Vix Code", "It moves to your Applications folder, then opens."],
    moving: ["Installing…", "Moving to Applications."],
    done: ["Installed", "Opening Vix Code."],
    refused: ["That didn’t work", problem],
  }[phase] as [string, string];
  return (
    <div data-onboarding data-tauri-drag-region className="ob-root flex flex-col items-center justify-between pt-16 pb-10 text-center" data-phase={phase}>
      <div className="ob-camera" data-at="signIn"><Cube on={ALL_ON} assemble className="ob-watermark" /></div>
      <div className="ob-track" data-phase={phase}>
        {applications && <img src={applications} alt="" draggable={false} className="ob-track-folder" />}
        <div className="ob-track-lanes" aria-hidden>{[0, 1, 2].map((lane) => <i key={lane}><b /></i>)}</div>
        <img src={appIcon} alt="" draggable={false} className="ob-track-app" />
      </div>
      <div key={phase} className="ob-in flex flex-col items-center" role="status">
        <h1 className="ob-display text-[32px] leading-tight">{title}</h1>
        <p className="ob-lead mt-1.5 max-w-[400px] text-balance">{words}</p>
        <div className="mt-6 flex h-11 gap-2">
          {(phase === "ask" || phase === "refused") && (
            <button type="button" className="ob-button ob-primary min-w-36" autoFocus onClick={() => void (current ? start() : install())}>
              {current ? "Open Vix Code" : phase === "refused" ? "Try again" : installed ? "Update" : "Install"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
