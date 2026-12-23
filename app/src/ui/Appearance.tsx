// Settings › General › Appearance, in pictures: each theme as a small window in its own colours, and code in the chosen
// font and size as it will look in a diff and a terminal.

import { comfortStore, useComfort } from "../comfortStore.ts";
import { THEMES } from "../model/comfort.ts";
import { THEME_SAMPLES, type ThemeSample } from "../model/themeSamples.ts";
import { ChoiceCards, useShown } from "./SettingsRows.tsx";

/** A window at a glance: the sidebar with one request chosen, a message, the agent's lines and the composer. */
function WindowParts({ colours: c }: { colours: ThemeSample }) {
  return <>
    <rect width="180" height="96" fill={c.content} />
    <rect width="48" height="96" fill={c.chrome} />
    <path d="M48.5 0V96" stroke={c.hairline} />
    <rect x="5" y="22" width="38" height="12" rx="3" fill={c.selection} />
    <path d="M10 14H30M10 28H36M10 42H32M10 54H27" stroke={c.secondary} strokeWidth="2.5" strokeLinecap="round" />
    <rect x="102.5" y="11.5" width="66" height="17" rx="5" fill={c.raised} stroke={c.edge} />
    <path d="M110 20H156" stroke={c.text} strokeWidth="2.5" strokeLinecap="round" />
    <path d="M62 41H128" stroke={c.text} strokeWidth="2.5" strokeLinecap="round" />
    <path d="M62 50H148M62 59H112" stroke={c.secondary} strokeWidth="2.5" strokeLinecap="round" />
    <rect x="60.5" y="71.5" width="108" height="16" rx="5" fill={c.raised} stroke={c.edge} />
  </>;
}

function ThemePicture({ theme }: { theme: (typeof THEMES)[number]["id"] }) {
  return (
    <svg viewBox="0 0 180 96" className="block w-full">
      <WindowParts colours={THEME_SAMPLES[theme === "system" ? "light" : theme]} />
      {/* Follow system: the same window, dark from its middle on. */}
      {theme === "system" && <svg x="90" width="90" height="96" viewBox="90 0 90 96"><WindowParts colours={THEME_SAMPLES.dark} /></svg>}
    </svg>
  );
}

const CHOICES = THEMES.map((theme) => ({
  value: theme.id, label: theme.label, description: theme.description, picture: <ThemePicture theme={theme.id} />,
}));

export function ThemeRow() {
  const { settings, highContrast } = useComfort();
  if (!useShown("Theme Appearance Light Paper Dark Graphite Warm dark High contrast")) return null;
  return (
    <div className="px-4 pt-3 pb-4">
      <h3 className="mb-2.5 font-medium text-fg">Theme</h3>
      <ChoiceCards label="Theme" value={settings.theme} choices={CHOICES} onChange={(next) => comfortStore.setTheme(next)} />
      {highContrast && <p className="mt-3 text-xs text-fg-secondary">High contrast is on from System Settings.</p>}
    </div>
  );
}

/** Code as it will look, with the letters that fonts make alike. It follows the font and size at once: both are the
 *  window's own variables. */
export function CodeSample() {
  return (
    <div role="img" aria-label="A sample of code in this font and size"
      className="mx-4 mb-4 overflow-hidden rounded-control border border-hairline bg-surface-content px-3 py-2.5 font-mono text-[length:var(--vx-code-size,12px)] leading-[1.6] whitespace-pre text-fg">
      <div className="text-danger">- const total = subtotal;</div>
      <div className="text-success">+ const total = subtotal + tax; <span className="text-fg-tertiary">{"// 0O 1lI => !="}</span></div>
      <div><span className="text-fg-tertiary">$</span> npm test</div>
    </div>
  );
}
