// Preview states for comfort settings: themes, zoom, code size, sounds, customizable shortcuts, agent presets and
// project instruction files. Driven by URL params (&theme=, &zoom=, &codesize=, &comfort=, &instructions=1).

import { comfortStore } from "../comfortStore.ts";
import { clampCodeSize, clampZoom, THEMES, type ComfortSettings, type ThemeId } from "../model/comfort.ts";
import type { AgentPreset } from "../model/presets.ts";
import type { Store } from "../store.ts";
import { captureBinding } from "../ui/shortcuts.ts";

let savedComfort: string | null = null;
export const playedSounds: string[] = [];
export const exported = new Map<string, string>();

export function handleComfortIpc(command: string, args: Record<string, unknown>): { handled: true; value: unknown } | { handled: false } {
  if (command === "comfort_load") return { handled: true, value: savedComfort };
  if (command === "comfort_save") {
    savedComfort = typeof args.raw === "string" ? args.raw : null;
    return { handled: true, value: null };
  }
  if (command === "code_fonts") return { handled: true, value: ["Courier New", "Menlo", "Monaco", "SF Mono"] };
  if (command === "export_begin") return { handled: true, value: `Vix Code export ${String(args.day)}` };
  if (command === "export_write") {
    exported.set(String(args.name), String(args.text));
    return { handled: true, value: null };
  }
  if (command === "comfort_play_sound") {
    if (typeof args.name === "string") playedSounds.push(args.name);
    return { handled: true, value: null };
  }
  if (command === "menu_accelerators") {
    return { handled: true, value: null };
  }
  return { handled: false };
}

const SAMPLE_PRESETS: AgentPreset[] = [
  {
    id: "preset-review",
    name: "Deep Claude review",
    agent: "claudeCode",
    model: "claude-opus-5-5",
    effort: "high",
    mode: "alwaysAsk",
  },
  {
    id: "preset-fast",
    name: "Fast Codex",
    agent: "codex",
    model: null,
    effort: "medium",
    mode: "auto",
  },
  {
    id: "preset-bypass",
    name: "Unattended refactor",
    agent: "claudeCode",
    model: "claude-sonnet-5-5",
    effort: "high",
    mode: "bypassPermissions",
  },
];

export function seedComfort(store: Store): void {
  const params = new URLSearchParams(location.search);
  const partial: Partial<ComfortSettings> = {};

  const theme = params.get("theme");
  if (theme && THEMES.some((t) => t.id === theme)) {
    partial.theme = theme as ThemeId;
  }

  const zoom = params.get("zoom");
  if (zoom) partial.zoom = clampZoom(Number(zoom));

  const codeSize = params.get("codesize");
  if (codeSize) partial.codeSize = clampCodeSize(Number(codeSize));

  const comfortParam = params.get("comfort");
  if (comfortParam === "custom" || params.get("section") === "shortcuts") {
    const cmdShiftP = captureBinding({ key: "P", code: "KeyP", metaKey: true, shiftKey: true });
    const ctrlJ = captureBinding({ key: "j", code: "KeyJ", ctrlKey: true });
    if (cmdShiftP && ctrlJ) {
      partial.shortcuts = { palette: cmdShiftP, terminal: ctrlJ };
    }
  }
  if (comfortParam === "sounds" || params.get("section") === "general") {
    partial.sounds = { enabled: true, needsYou: "Glass", finished: "Pop" };
  }

  const presetsParam = params.get("presets");
  const projects = store.get().projects;
  if (presetsParam === "missing") {
    const missingPreset: AgentPreset = {
      id: "preset-missing",
      name: "Retired model runner",
      agent: "claudeCode",
      model: "claude-retired-1",
      effort: "high",
      mode: "auto",
    };
    partial.presets = [missingPreset, ...SAMPLE_PRESETS];
    if (projects[0]) partial.projectPresets = { [projects[0].id]: missingPreset.id };
  } else if (presetsParam === "bypass") {
    partial.presets = SAMPLE_PRESETS;
    if (projects[0]) partial.projectPresets = { [projects[0].id]: "preset-bypass" };
  } else if (params.get("section") === "agents" || params.get("section") === "projects" || presetsParam === "1") {
    partial.presets = SAMPLE_PRESETS;
    if (projects[0]) partial.projectPresets = { [projects[0].id]: "preset-review" };
  }

  if (Object.keys(partial).length > 0) {
    comfortStore.seed(partial);
  }

  // Optionally open the first project's setup in Settings › Projects for screenshot inspection.
  if (params.get("section") === "projects" && params.get("instructions") === "1") {
    const targetFile = params.get("file");
    const open = () => {
      const btn = document.querySelector<HTMLButtonElement>('button[aria-label^="Set up "]');
      if (btn && btn.getAttribute("aria-expanded") !== "true") {
        btn.click();
        if (targetFile === "AGENTS.md") {
          setTimeout(() => {
            const tab = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "AGENTS.md");
            tab?.click();
          }, 120);
        }
      }
    };
    setTimeout(open, 180);
  }
}
