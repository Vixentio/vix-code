// Development only: the bots' pictures on one sheet (`?preview=faces`), over the app: every character at 16, 24 and 40
// pt with its name, the same at 16 pt on the sidebar and on a selected row, every character at 96, the rings, pictures
// beside names as a list shows them, the 16 pt stand-ins, and the picker. `&theme=light|dark` sets the theme (otherwise
// the system's); `#small`, `#large`, `#rings` or `#picker` scrolls to that part. Nothing here is saved.

import { StatusDot, type Tone } from "@vixentio/ui";
import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { characterById, CHARACTERS, SMALL_STAND_INS, type CharacterID } from "../model/avatars.ts";
import { pictureURL } from "../ui/avatarImages.ts";
import { AvatarPicker } from "../ui/AvatarPicker.tsx";
import { BotAvatar } from "../ui/BotAvatar.tsx";

const ROWS: { name: string; tone: Tone; word: string; ring: "working" | "waiting" | "failed" | null; character: CharacterID }[] = [
  { name: "Morning brief", tone: "running", word: "Working", ring: "working", character: "chick" },
  { name: "CI watch", tone: "needs-you", word: "Needs you", ring: "waiting", character: "lamp-robot" },
  { name: "Release notes", tone: "failed", word: "Failed", ring: "failed", character: "butterfly" },
  { name: "Docs to update", tone: "done", word: "Idle", ring: null, character: "jellyfish" },
];

export function showFaces() {
  const theme = new URLSearchParams(location.search).get("theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  const host = document.createElement("div");
  host.className = "fixed inset-0 z-50 overflow-auto bg-surface-content text-fg selectable";
  document.body.append(host);
  createRoot(host).render(<Sheet />);
  const part = location.hash.slice(1);
  if (part) requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(part)?.scrollIntoView()));
}

function Sheet() {
  const [chosen, setChosen] = useState<CharacterID>("fox");
  return (
    <div className="flex flex-col gap-10 p-8">
      <Section id="small" title="Every character at 16, 24 and 40 pt">
        <div className="grid grid-cols-10 gap-x-2 gap-y-3">
          {CHARACTERS.map((c) => (
            <div key={c.id} className="flex flex-col gap-1.5">
              <div className="flex items-end gap-2">
                {[16, 24, 40].map((size) => <BotAvatar key={size} character={c} size={size} />)}
              </div>
              <span className="truncate font-mono text-[11px] text-fg-tertiary">{c.id}</span>
            </div>
          ))}
        </div>
      </Section>
      <Section id="surfaces" title="16 pt on the sidebar and on a selected row">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap gap-2 rounded-row bg-surface-chrome p-2">
            {CHARACTERS.map((c) => <BotAvatar key={c.id} character={c} size={16} />)}
          </div>
          <div className="flex flex-wrap gap-2 rounded-row bg-selection p-2">
            {CHARACTERS.map((c) => <BotAvatar key={c.id} character={c} size={16} />)}
          </div>
        </div>
      </Section>
      <div className="flex flex-wrap items-start gap-x-12 gap-y-10">
        <Section id="standins" title="At 16 pt only: a busy character and the simpler look it draws there">
          {Object.keys(SMALL_STAND_INS).length ? (
            <div className="flex flex-wrap gap-5">
              {(Object.entries(SMALL_STAND_INS) as [CharacterID, CharacterID][]).map(([busy, simple]) => (
                <div key={busy} className="flex items-center gap-2">
                  <img src={pictureURL(busy, 128)} width={16} height={16} alt="" />
                  <span className="text-xs text-fg-tertiary">→</span>
                  <BotAvatar character={characterById(busy)} size={16} />
                  <span className="font-mono text-[11px] text-fg-tertiary">{busy} → {simple}</span>
                </div>
              ))}
            </div>
          ) : <p className="text-xs text-fg-tertiary">None: every character reads at 16 pt.</p>}
        </Section>
        <Section id="rings" title="Rings">
          <div className="flex items-end gap-6">
            {(["working", "waiting", "failed"] as const).map((ring, n) => (
              <div key={ring} className="flex flex-col items-center gap-3">
                <div className="flex items-end gap-4">
                  {[16, 24, 40, 96].map((size) => <BotAvatar key={size} character={CHARACTERS[n * 7]!} size={size} ring={ring} />)}
                </div>
                <span className="text-xs text-fg-secondary">{ring === "working" ? "Working" : ring === "waiting" ? "Waiting for you" : "Failed"}</span>
              </div>
            ))}
          </div>
        </Section>
        <Section id="rows" title="In a list">
          <div className="flex gap-10">
            {[16, 24].map((size) => (
              <div key={size} className="flex w-60 flex-col">
                {ROWS.map((row) => (
                  <div key={row.name} className="flex h-8 items-center gap-2.5 rounded-row px-2 hover:bg-hover">
                    <BotAvatar character={characterById(row.character)} size={size} ring={row.ring} label={row.name} />
                    <span className="min-w-0 flex-1 truncate">{row.name}</span>
                    <StatusDot tone={row.tone} word={row.word} className="text-xs" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </Section>
      </div>
      <Section id="large" title="Every character at 96 pt">
        <div className="grid grid-cols-12 gap-3">
          {CHARACTERS.map((c) => <BotAvatar key={c.id} character={c} size={96} label={c.name} />)}
        </div>
      </Section>
      <Section id="picker" title="Picker">
        <div className="flex items-start gap-8">
          <div className="rounded-panel border border-edge bg-surface-raised p-3">
            <AvatarPicker value={chosen} className="w-[324px]" onChoose={setChosen} />
          </div>
          <div className="flex flex-col items-center gap-3">
            <BotAvatar character={characterById(chosen)} size={96} label="Chosen picture" />
            <code className="font-mono text-xs text-fg-tertiary">{characterById(chosen).name}</code>
          </div>
        </div>
      </Section>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="flex flex-col gap-4">
      <h2 className="text-xs font-medium text-fg-secondary">{title}</h2>
      {children}
    </section>
  );
}
