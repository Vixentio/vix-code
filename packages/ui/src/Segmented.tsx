import type { KeyboardEvent, ReactNode } from "react";
import { segmentStep } from "./segmentedKeys.ts";

// A choice between two or three views or places (This turn | This agent, This Mac | Cloud): a 28 px track with the
// chosen segment raised, the same look as the Split | Grid switch. It is a radio group: one Tab stop (the chosen
// segment), the arrows move and choose (segmentedKeys.ts), and a disabled segment can still say why in its title.

export interface Segment<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
}

export function Segmented<T extends string>({ options, value, onChange, label, className = "" }: {
  options: readonly Segment<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  const usable = options.map((option) => !!option.disabled);
  const chosen = options.findIndex((option) => option.value === value && !option.disabled);
  const stop = chosen >= 0 ? chosen : usable.indexOf(false);
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const at = options.findIndex((option) => option.value === value);
    const next = segmentStep(usable, at >= 0 ? at : stop, event.key);
    if (next === null || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
    if (options[next]!.value !== value) onChange(options[next]!.value);
  }
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown}
      className={`inline-flex shrink-0 items-center gap-0.5 rounded-control bg-surface-chrome p-0.5 shadow-[inset_0_0_0_1px_var(--vx-hairline)] ${className}`}>
      {options.map((option, index) => (
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value} tabIndex={index === stop ? 0 : -1}
          disabled={option.disabled} title={option.title}
          onClick={() => onChange(option.value)}
          className="flex h-6 items-center gap-1 rounded-[calc(var(--radius-control)-2px)] px-2 text-xs whitespace-nowrap text-fg-secondary transition-colors duration-150 enabled:hover:text-fg disabled:opacity-45 aria-checked:bg-surface-raised aria-checked:text-fg aria-checked:shadow-[inset_0_0_0_1px_var(--vx-fill-edge)] dark:aria-checked:bg-selection dark:aria-checked:shadow-none">
          {option.icon}{option.label}
        </button>
      ))}
    </div>
  );
}
