// The setup preview: the installer, the first open and the sign-in page in a drawn Mac window, to walk through in a
// browser before anything is built. Only the dev server serves it (onboarding.html isn't in the build).
import "@fontsource-variable/inter";
import "@fontsource-variable/inter-tight";
import "@fontsource-variable/geist-mono";
import "../../app.css";
import "./shell.css";

import { Moon, RotateCcw, Sun } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import appIcon from "../../../../src-tauri/icons/128x128@2x.png";
import { Backdrop } from "../../ui/onboarding/Backdrop.tsx";
import { DiskArtwork, InstallWindow } from "../../ui/onboarding/Installer.tsx";
import { Onboarding } from "../../ui/onboarding/Onboarding.tsx";
import { SignInForm } from "../../ui/onboarding/SignInForm.tsx";
import { AGENTS, signIn, wait } from "./data.ts";

const APPLICATIONS = "/_local/applications.png";
type Scene = "disk" | "install" | "setup" | "signIn" | "app";
const SCENES: { id: Scene; name: string }[] = [
  { id: "disk", name: "Disk image" }, { id: "install", name: "Self-install" }, { id: "setup", name: "First open" }, { id: "signIn", name: "Sign in" }, { id: "app", name: "App" },
];

function MacWindow({ size, title, children }: { size: "app" | "disk" | "install"; title?: string; children: ReactNode }) {
  return (
    <section className={`pv-window pv-${size}`} aria-label={title ?? "Vix Code"}>
      <div className="pv-lights" aria-hidden><i /><i /><i /></div>
      {title && <p className="pv-title">{title}</p>}
      <div className="pv-content">{children}</div>
    </section>
  );
}

/** Finder's window on the disk image, with its two icons: the app's can be dragged onto Applications. */
function Disk({ onInstalled }: { onInstalled: () => void }) {
  const app = useRef<HTMLButtonElement>(null), folder = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false), [gone, setGone] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const hit = (event: ReactPointerEvent) => {
    const box = folder.current!.getBoundingClientRect();
    return event.clientX > box.left - 10 && event.clientX < box.right + 10 && event.clientY > box.top - 10 && event.clientY < box.bottom + 10;
  };
  const drop = () => { setGone(true); setTimeout(onInstalled, 650); };
  return (
    <div className="relative h-full">
      <DiskArtwork />
      <button ref={app} type="button" className={`pv-icon pv-icon-app ${gone ? "pv-gone" : ""}`} aria-label="Vix Code, drag to Applications" onKeyDown={(e) => { if (e.key === "Enter") drop(); }}
        onPointerDown={(e) => { start.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.dataset.held = ""; }}
        onPointerMove={(e) => {
          if (!start.current) return;
          e.currentTarget.style.transform = `translate(${e.clientX - start.current.x}px, ${e.clientY - start.current.y}px)`;
          setOver(hit(e));
        }}
        onPointerUp={(e) => {
          if (!start.current) return;
          start.current = null;
          delete e.currentTarget.dataset.held;
          setOver(false);
          if (hit(e)) return drop();
          e.currentTarget.style.transform = "";
        }}>
        <img src={appIcon} alt="" draggable={false} /><span>Vix Code</span>
      </button>
      <div ref={folder} className="pv-icon pv-icon-folder" data-over={over || undefined}><img src={APPLICATIONS} alt="" draggable={false} /><span>Applications</span></div>
    </div>
  );
}

function Preview() {
  const query = new URLSearchParams(location.search);
  const [scene, setScene] = useState<Scene>((query.get("scene") as Scene) || "disk");
  const [dark, setDark] = useState(query.has("theme") ? query.get("theme") === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
  const [run, setRun] = useState(0);
  const [project, setProject] = useState(false);
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; }, [dark]);
  const show = (next: Scene) => { setScene(next); setRun((n) => n + 1); };
  return (
    <main className="pv-desk">
      <div className="pv-stage" key={`${scene}-${run}`}>
        {scene === "disk" && <MacWindow size="disk" title="Vix Code"><Disk onInstalled={() => show("setup")} /></MacWindow>}
        {scene === "install" && <MacWindow size="install"><InstallWindow applications={APPLICATIONS} installed={query.get("installed")} current={query.has("current")}
          move={async () => { await wait(1700); return query.get("refuse"); }} open={async () => { show("setup"); return null; }} /></MacWindow>}
        {scene === "setup" && (
          <MacWindow size="app">
            <Onboarding agents={query.get("agents") === "none" ? [] : query.get("agents") === "looking" ? null : AGENTS} account={null} ports={{
              ...signIn, entered() {}, check() {},
              finish(result) { setProject(result.start !== "look"); show("app"); },
            }} />
          </MacWindow>
        )}
        {scene === "signIn" && (
          <MacWindow size="app">
            <Backdrop><div className="ob-in flex h-full justify-center overflow-y-auto px-6 py-12"><div className="my-auto"><SignInForm ports={signIn} onSignedIn={() => show("app")} onLocal={() => show("app")} /></div></div></Backdrop>
          </MacWindow>
        )}
        {scene === "app" && <MacWindow size="app"><iframe title="Vix Code" className="pv-app-frame" src={`/?preview=firstrun${project ? "&projects=1" : ""}&theme=${dark ? "dark" : "light"}`} /></MacWindow>}
      </div>
      <nav className="pv-bar" aria-label="Preview">
        {SCENES.map((each) => <button key={each.id} type="button" aria-current={each.id === scene || undefined} onClick={() => show(each.id)}>{each.name}</button>)}
        <span className="pv-gap" />
        <button type="button" title="Play again" aria-label="Play again" onClick={() => show(scene)}><RotateCcw aria-hidden size={15} /></button>
        <button type="button" title={dark ? "Light" : "Dark"} aria-label={dark ? "Light" : "Dark"} onClick={() => setDark(!dark)}>{dark ? <Sun aria-hidden size={15} /> : <Moon aria-hidden size={15} />}</button>
      </nav>
    </main>
  );
}

// ?art=1 is the disk image's picture alone, 660 by 420: what scripts/dmg/background.tiff was taken from.
createRoot(document.getElementById("root")!).render(new URLSearchParams(location.search).has("art")
  ? <div className="relative h-[420px] w-[660px] overflow-hidden"><DiskArtwork /></div> : <Preview />);
