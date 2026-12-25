// Per-computer comfort settings: theme, zoom, code/terminal font size, sounds, shortcuts and agent presets.
// Pure, versioned, defensive: any damaged file or unknown version falls back cleanly to defaults.

import { agentKindOf, DEFAULT_AGENT } from "./agentRegistry.ts";
import { parsePresets, parseProjectPresets, type AgentPreset } from "./presets.ts";
import { DEFAULT_SOUNDS, parseSounds, type SoundSettings } from "./sounds.ts";
import type { LimitView } from "./limits.ts";
import { parseShortcutOverrides, type ShortcutBinding, type ShortcutId } from "../ui/shortcuts.ts";

export const COMFORT_VERSION = 1;

export type ThemeId = "system" | "light" | "paper" | "dark" | "graphite" | "warm-dark";

export interface ThemeOption {
  id: ThemeId;
  label: string;
  description: string;
  /** Which base appearance (`light` or `dark`) this theme uses, or `system` to follow macOS. */
  scheme: "system" | "light" | "dark";
  /** `data-palette` value on `<html>`, or null for the default light/dark palette. */
  palette: "paper" | "graphite" | "warm-dark" | null;
}

export const THEMES: readonly ThemeOption[] = [
  { id: "system", label: "Follow system", description: "Matches macOS Light or Dark.", scheme: "system", palette: null },
  { id: "light", label: "Light", description: "Crisp white work area and neutral grey chrome.", scheme: "light", palette: null },
  { id: "paper", label: "Paper", description: "Warm, low-glare paper light theme.", scheme: "light", palette: "paper" },
  { id: "dark", label: "Dark", description: "True black work area and dark neutral chrome.", scheme: "dark", palette: null },
  { id: "graphite", label: "Graphite", description: "Softer charcoal dark theme for long sessions.", scheme: "dark", palette: "graphite" },
  { id: "warm-dark", label: "Warm dark", description: "Warm stone dark theme with bone text.", scheme: "dark", palette: "warm-dark" },
];

const THEME_IDS: ReadonlySet<string> = new Set(THEMES.map((t) => t.id));

export const ZOOM_LEVELS = [80, 90, 100, 110, 120, 130, 140, 150] as const;
export type ZoomLevel = (typeof ZOOM_LEVELS)[number];

export const CODE_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20] as const;
export type CodeSize = (typeof CODE_SIZES)[number];

/** Vix Code's own code font, then what stands in where a font has no such letter (packages/ui/src/base.css). */
const CODE_FONTS = '"Geist Mono Variable", "Geist Mono", ui-monospace, "SF Mono", Menlo, monospace';

/** A font family's name as macOS lists it, or null. No quotes or backslashes: it goes into a CSS font list. */
export const fontName = (value: unknown): string | null =>
  typeof value === "string" && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'()&+-]{0,79}$/u.test(value) ? value : null;

/** The font list for code and terminals: the chosen font first, so one that's gone falls back quietly. */
export const codeFontFamily = (font: string | null): string => font === null ? CODE_FONTS : `"${font}", ${CODE_FONTS}`;

/** The choices in Settings: Vix Code's own, this computer's, and a chosen one that isn't here any more. */
export function codeFontOptions(here: readonly string[], chosen: string | null): { value: string; label: string }[] {
  const names = [...new Set(here.map(fontName).filter((name): name is string => name !== null))].sort((a, b) => a.localeCompare(b));
  return [
    { value: "", label: "Geist Mono" },
    ...names.filter((name) => name !== "Geist Mono").map((name) => ({ value: name, label: name })),
    ...(chosen !== null && !names.includes(chosen) ? [{ value: chosen, label: `${chosen} (not on this computer)` }] : []),
  ];
}

export interface AgentDefault { model: string; effort: string | null }

export interface ComfortSettings {
  version: typeof COMFORT_VERSION;
  theme: ThemeId;
  zoom: ZoomLevel;
  codeSize: CodeSize;
  /** The font for code and terminals; null: Vix Code's own. */
  codeFont: string | null;
  /** The agent New request starts with, while it can run here. */
  defaultAgent: string;
  /** The agents picked in setup, offered first wherever one is chosen; null: every one here alike. */
  agents: string[] | null;
  /** What a new request with an agent starts with, until one is picked for it. An agent that isn't here uses its own. */
  agentDefaults: Record<string, AgentDefault>;
  /** Whether the agents' usage limits read as what's used or what's left, everywhere they show. */
  limitView: LimitView;
  sounds: SoundSettings;
  shortcuts: Partial<Record<ShortcutId, ShortcutBinding>>;
  presets: AgentPreset[];
  /** Default preset id per project id. */
  projectPresets: Record<string, string>;
}

const MAX_AGENTS = 200;

export const DEFAULT_COMFORT: ComfortSettings = {
  version: COMFORT_VERSION,
  theme: "system",
  zoom: 100,
  codeSize: 12,
  codeFont: null,
  defaultAgent: DEFAULT_AGENT,
  agents: null,
  agentDefaults: {},
  limitView: "used",
  sounds: { ...DEFAULT_SOUNDS },
  shortcuts: {},
  presets: [],
  projectPresets: {},
};

export function clampZoom(value: number): ZoomLevel {
  if (!Number.isFinite(value)) return 100;
  let best: ZoomLevel = 100;
  let dist = Infinity;
  for (const level of ZOOM_LEVELS) {
    const d = Math.abs(level - value);
    if (d < dist) {
      dist = d;
      best = level;
    }
  }
  return best;
}

export function stepZoom(current: ZoomLevel, direction: -1 | 1): ZoomLevel {
  const index = ZOOM_LEVELS.indexOf(current);
  const next = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, (index < 0 ? 2 : index) + direction));
  return ZOOM_LEVELS[next]!;
}

export function clampCodeSize(value: number): CodeSize {
  if (!Number.isFinite(value)) return 12;
  let best: CodeSize = 12;
  let dist = Infinity;
  for (const size of CODE_SIZES) {
    const d = Math.abs(size - value);
    if (d < dist) {
      dist = d;
      best = size;
    }
  }
  return best;
}

export function themeOption(id: ThemeId): ThemeOption {
  return THEMES.find((t) => t.id === id) ?? THEMES[0]!;
}

/** Resolves the `data-theme` and `data-palette` attributes for `<html>`. */
export function resolveThemeAttributes(theme: ThemeId, systemDark: boolean): { dataTheme: "light" | "dark"; dataPalette: string | null } {
  const option = themeOption(theme);
  if (option.scheme === "system") {
    return { dataTheme: systemDark ? "dark" : "light", dataPalette: null };
  }
  return { dataTheme: option.scheme, dataPalette: option.palette };
}

/** Parses a versioned comfort JSON string; any damaged JSON, wrong version or malformed field falls back safely to defaults. */
export function parseComfort(raw: string | null | undefined): ComfortSettings {
  if (typeof raw !== "string" || !raw.trim()) return { ...DEFAULT_COMFORT, sounds: { ...DEFAULT_SOUNDS }, shortcuts: {}, presets: [], projectPresets: {}, agentDefaults: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_COMFORT, sounds: { ...DEFAULT_SOUNDS }, shortcuts: {}, presets: [], projectPresets: {}, agentDefaults: {} };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ...DEFAULT_COMFORT, sounds: { ...DEFAULT_SOUNDS }, shortcuts: {}, presets: [], projectPresets: {}, agentDefaults: {} };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== COMFORT_VERSION) {
    return { ...DEFAULT_COMFORT, sounds: { ...DEFAULT_SOUNDS }, shortcuts: {}, presets: [], projectPresets: {}, agentDefaults: {} };
  }

  const theme: ThemeId = typeof obj.theme === "string" && THEME_IDS.has(obj.theme) ? (obj.theme as ThemeId) : DEFAULT_COMFORT.theme;
  const zoom: ZoomLevel = typeof obj.zoom === "number" && (ZOOM_LEVELS as readonly number[]).includes(obj.zoom)
    ? (obj.zoom as ZoomLevel)
    : DEFAULT_COMFORT.zoom;
  const codeSize: CodeSize = typeof obj.codeSize === "number" && (CODE_SIZES as readonly number[]).includes(obj.codeSize)
    ? (obj.codeSize as CodeSize)
    : DEFAULT_COMFORT.codeSize;
  const sounds = parseSounds(obj.sounds);
  const shortcuts = parseShortcutOverrides(obj.shortcuts);
  const presets = parsePresets(obj.presets);
  const projectPresets = parseProjectPresets(obj.projectPresets, presets);

  return {
    version: COMFORT_VERSION,
    theme,
    zoom,
    codeSize,
    codeFont: fontName(obj.codeFont),
    defaultAgent: agentKindOf(obj.defaultAgent) ?? DEFAULT_AGENT,
    agents: parseAgents(obj.agents),
    agentDefaults: parseAgentDefaults(obj.agentDefaults),
    limitView: obj.limitView === "left" ? "left" : "used",
    sounds,
    shortcuts,
    presets,
    projectPresets,
  };
}

function parseAgents(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const kinds = [...new Set(raw.slice(0, MAX_AGENTS).flatMap((item) => agentKindOf(item) ?? []))];
  return kinds.length ? kinds : null;
}

function parseAgentDefaults(raw: unknown): Record<string, AgentDefault> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).slice(0, MAX_AGENTS).flatMap(([kind, value]) => {
    const item = value && typeof value === "object" ? value as Record<string, unknown> : null;
    if (!item || !agentKindOf(kind)) return [];
    const model = typeof item.model === "string" && item.model.length <= 200 && !/[\p{Cc}]/u.test(item.model) ? item.model : "";
    const effort = typeof item.effort === "string" && /^[a-z]{1,16}$/.test(item.effort) ? item.effort : null;
    return model || effort ? [[kind, { model, effort }]] : [];
  }));
}

export function serializeComfort(settings: ComfortSettings): string {
  return JSON.stringify({ ...settings, version: COMFORT_VERSION });
}
