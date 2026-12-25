// Reactive store for per-computer comfort settings: theme, zoom, code/terminal size, sounds, custom shortcuts, and
// agent presets. Persists via Rust (`comfort.json`) with a localStorage fallback in browser preview mode.
// Applies theme, zoom, code size and shortcuts immediately on every change.

import { useSyncExternalStore } from "react";

import { comfort as comfortIpc } from "./ipc.ts";
import {
  clampCodeSize,
  clampZoom,
  codeFontFamily,
  COMFORT_VERSION,
  DEFAULT_COMFORT,
  parseComfort,
  resolveThemeAttributes,
  serializeComfort,
  stepZoom,
  type CodeSize,
  type ComfortSettings,
  type ThemeId,
  type ZoomLevel,
  type AgentDefault,
} from "./model/comfort.ts";
import { cleanPresetName, MAX_PRESETS, type AgentPreset } from "./model/presets.ts";
import type { SoundSettings, SystemSound } from "./model/sounds.ts";
import { nativeMenu } from "./ui/palette/nativeMenu.ts";
import {
  defaultBinding,
  menuAccelerators,
  setShortcutOverrides,
  validateShortcutChange,
  type ShortcutBinding,
  type ShortcutId,
  type ShortcutValidation,
} from "./ui/shortcuts.ts";

const STORAGE_KEY = "vix-code:comfort";

export interface ComfortPorts {
  load(): Promise<string | null>;
  save(raw: string): Promise<void>;
  playSound(sound: SystemSound): Promise<void>;
  setMenuAccelerators(bindings: Record<string, string | null>): Promise<void>;
  systemDark?(): boolean;
  highContrast?(): boolean;
  applyDom?(settings: ComfortSettings, systemDark: boolean): void;
  newId?(): string;
}

function defaultApplyDom(settings: ComfortSettings, systemDark: boolean): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const { dataTheme, dataPalette } = resolveThemeAttributes(settings.theme, systemDark);
  root.dataset.theme = dataTheme;
  if (dataPalette) root.dataset.palette = dataPalette;
  else delete root.dataset.palette;
  root.dataset.zoom = String(settings.zoom);
  root.dataset.codeSize = String(settings.codeSize);
  if (settings.codeFont) root.style.setProperty("--font-mono", codeFontFamily(settings.codeFont));
  else root.style.removeProperty("--font-mono");
}

function defaultSystemDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
}

function defaultHighContrast(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-contrast: more)").matches
    : false;
}

function readStorage(): string | null {
  try {
    return typeof window !== "undefined" && typeof window.localStorage !== "undefined" ? window.localStorage.getItem(STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

function writeStorage(raw: string): void {
  try {
    if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") window.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Kept in memory for this session.
  }
}

const defaultPorts: ComfortPorts = {
  async load() {
    try {
      const file = await comfortIpc.load();
      if (file !== null) return file;
    } catch {
      // Browser preview or unavailable core: fall back to localStorage.
    }
    return readStorage();
  },
  async save(raw) {
    writeStorage(raw);
    try {
      await comfortIpc.save(raw);
    } catch {
      // Browser preview: localStorage kept it.
    }
  },
  async playSound(sound) {
    try {
      await comfortIpc.playSound(sound);
    } catch {
      // Non-macOS or preview: quiet no-op.
    }
  },
  setMenuAccelerators: (bindings) => nativeMenu.setAccelerators(bindings),
};

export interface ComfortSnapshot {
  settings: ComfortSettings;
  loaded: boolean;
  systemDark: boolean;
  highContrast: boolean;
}

/** The agent's own default isn't kept: there's nothing to remember. */
function withDefault(all: Record<string, AgentDefault>, agent: string, choice: AgentDefault): Record<string, AgentDefault> {
  const { [agent]: _, ...rest } = all;
  return choice.model || choice.effort ? { ...rest, [agent]: choice } : rest;
}

export function createComfortStore(ports: ComfortPorts = defaultPorts, applyGlobals = true) {
  const getSystemDark = ports.systemDark ?? defaultSystemDark;
  const getHighContrast = ports.highContrast ?? defaultHighContrast;
  const applyDom = ports.applyDom ?? defaultApplyDom;
  const newId = ports.newId ?? (() => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `preset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`));

  let snapshot: ComfortSnapshot = {
    settings: parseComfort(applyGlobals ? readStorage() : null),
    loaded: false,
    systemDark: getSystemDark(),
    highContrast: getHighContrast(),
  };

  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };

  function applySideEffects(settings: ComfortSettings, syncMenu = true) {
    applyDom(settings, snapshot.systemDark);
    if (applyGlobals) setShortcutOverrides(settings.shortcuts);
    if (syncMenu) void ports.setMenuAccelerators(menuAccelerators(settings.shortcuts));
  }

  function update(next: ComfortSettings, persist = true) {
    snapshot = { ...snapshot, settings: next };
    applySideEffects(next, true);
    emit();
    if (persist) void ports.save(serializeComfort(next));
  }

  // Apply initial state (from localStorage if available) immediately before first paint.
  applySideEffects(snapshot.settings, false);

  return {
    get: (): ComfortSnapshot => snapshot,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async load(): Promise<ComfortSettings> {
      const raw = await ports.load();
      const parsed = parseComfort(raw);
      snapshot = {
        settings: parsed,
        loaded: true,
        systemDark: getSystemDark(),
        highContrast: getHighContrast(),
      };
      applySideEffects(parsed, true);
      emit();
      return parsed;
    },
    /** Used by preview scenarios to seed deterministic comfort state without touching disk. */
    seed(partial: Partial<ComfortSettings>): void {
      const next: ComfortSettings = {
        ...DEFAULT_COMFORT,
        ...partial,
        version: COMFORT_VERSION,
        sounds: { ...DEFAULT_COMFORT.sounds, ...(partial.sounds ?? {}) },
        shortcuts: { ...(partial.shortcuts ?? {}) },
        presets: [...(partial.presets ?? [])],
        projectPresets: { ...(partial.projectPresets ?? {}) },
      };
      snapshot = { ...snapshot, settings: next, loaded: true };
      applySideEffects(next, false);
      emit();
    },
    refreshSystemMedia(): void {
      const systemDark = getSystemDark();
      const highContrast = getHighContrast();
      if (systemDark === snapshot.systemDark && highContrast === snapshot.highContrast) return;
      snapshot = { ...snapshot, systemDark, highContrast };
      applyDom(snapshot.settings, systemDark);
      emit();
    },
    setTheme(theme: ThemeId): void {
      update({ ...snapshot.settings, theme });
    },
    setZoom(zoom: number): void {
      const clamped: ZoomLevel = clampZoom(zoom);
      if (clamped === snapshot.settings.zoom) return;
      update({ ...snapshot.settings, zoom: clamped });
    },
    zoomIn(): void {
      const next = stepZoom(snapshot.settings.zoom, 1);
      if (next !== snapshot.settings.zoom) update({ ...snapshot.settings, zoom: next });
    },
    zoomOut(): void {
      const next = stepZoom(snapshot.settings.zoom, -1);
      if (next !== snapshot.settings.zoom) update({ ...snapshot.settings, zoom: next });
    },
    zoomReset(): void {
      if (snapshot.settings.zoom !== 100) update({ ...snapshot.settings, zoom: 100 });
    },
    setCodeSize(size: number): void {
      const clamped: CodeSize = clampCodeSize(size);
      if (clamped === snapshot.settings.codeSize) return;
      update({ ...snapshot.settings, codeSize: clamped });
    },
    setCodeFont(font: string | null): void {
      if (font === snapshot.settings.codeFont) return;
      update({ ...snapshot.settings, codeFont: font });
    },
    setDefaultAgent(defaultAgent: string): void {
      if (defaultAgent !== snapshot.settings.defaultAgent) update({ ...snapshot.settings, defaultAgent });
    },
    /** What setup chose, in one save. */
    setUp({ agents, agent, model, effort }: { agents: string[]; agent: string; model: string; effort: string | null }): void {
      update({ ...snapshot.settings, agents: agents.length ? agents : null, defaultAgent: agent, agentDefaults: withDefault(snapshot.settings.agentDefaults, agent, { model, effort }) });
    },
    setAgentDefault(agent: string, choice: AgentDefault): void {
      update({ ...snapshot.settings, agentDefaults: withDefault(snapshot.settings.agentDefaults, agent, choice) });
    },
    setLimitView(limitView: ComfortSettings["limitView"]): void {
      if (limitView !== snapshot.settings.limitView) update({ ...snapshot.settings, limitView });
    },
    setSounds(patch: Partial<SoundSettings>): void {
      update({ ...snapshot.settings, sounds: { ...snapshot.settings.sounds, ...patch } });
    },
    playSound(sound: SystemSound): Promise<void> {
      return ports.playSound(sound);
    },
    setShortcut(id: ShortcutId, binding: ShortcutBinding, engine?: { pause?: boolean }): ShortcutValidation {
      const check = validateShortcutChange(id, binding, snapshot.settings.shortcuts, engine);
      if (!check.ok) return check;
      const nextOverrides = { ...snapshot.settings.shortcuts, [id]: binding };
      update({ ...snapshot.settings, shortcuts: nextOverrides });
      return { ok: true };
    },
    resetShortcut(id: ShortcutId, engine?: { pause?: boolean }): ShortcutValidation {
      if (!snapshot.settings.shortcuts[id]) return { ok: true };
      const rest = { ...snapshot.settings.shortcuts };
      delete rest[id];
      const def = defaultBinding(id);
      // Only check for clashes with another command that took this command's default key.
      const check = validateShortcutChange(id, def, rest, engine);
      if (!check.ok && check.reason === "clash") return check;
      update({ ...snapshot.settings, shortcuts: rest });
      return { ok: true };
    },
    resetAllShortcuts(): void {
      if (!Object.keys(snapshot.settings.shortcuts).length) return;
      update({ ...snapshot.settings, shortcuts: {} });
    },
    savePreset(input: Omit<AgentPreset, "id"> & { id?: string }): AgentPreset | null {
      const name = cleanPresetName(input.name);
      if (!name) return null;
      const existing = input.id ? snapshot.settings.presets.find((p) => p.id === input.id) : undefined;
      if (!existing && snapshot.settings.presets.length >= MAX_PRESETS) return null;
      const saved: AgentPreset = {
        id: existing ? existing.id : newId(),
        name,
        agent: input.agent,
        model: input.model?.trim() || null,
        effort: input.effort?.trim() || null,
        mode: input.mode,
      };
      const presets = existing
        ? snapshot.settings.presets.map((p) => (p.id === saved.id ? saved : p))
        : [...snapshot.settings.presets, saved];
      update({ ...snapshot.settings, presets });
      return saved;
    },
    deletePreset(id: string): void {
      const presets = snapshot.settings.presets.filter((p) => p.id !== id);
      const projectPresets = Object.fromEntries(
        Object.entries(snapshot.settings.projectPresets).filter(([, presetId]) => presetId !== id),
      );
      update({ ...snapshot.settings, presets, projectPresets });
    },
    setProjectPreset(projectId: string, presetId: string | null): void {
      const projectPresets = { ...snapshot.settings.projectPresets };
      if (!presetId) {
        delete projectPresets[projectId];
      } else if (snapshot.settings.presets.some((p) => p.id === presetId)) {
        projectPresets[projectId] = presetId;
      } else {
        return;
      }
      update({ ...snapshot.settings, projectPresets });
    },
  };
}

export type ComfortStore = ReturnType<typeof createComfortStore>;

export const comfortStore = createComfortStore();

// Follow macOS Light/Dark and Increase Contrast changes live.
if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  const onChange = () => comfortStore.refreshSystemMedia();
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", onChange);
  window.matchMedia("(prefers-contrast: more)").addEventListener("change", onChange);
}

export function useComfort(): ComfortSnapshot {
  return useSyncExternalStore(comfortStore.subscribe, comfortStore.get);
}
