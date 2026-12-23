// Choosing a bot's picture: the characters as a grid (model/avatars.ts), searchable by name. New bot opens it in a
// popover under the bot's picture; a bot's Settings opens it in place under the name, as wide as the panel. The grid is
// one radio group with one tab stop: the arrows move (facePickerKeys.ts, as many columns as fit), Enter and Space
// choose; Down from the search goes into the grid and Enter there chooses the first match. Choosing closes it and gives
// focus back to the picture. Every picture has its character's name for screen readers. It returns the choice as the
// record stores it, `{ seed: "avatar:<id>" }`, and saves nothing itself.

import { closeMenu, Menu, OBJECT } from "@vixentio/ui";
import { Pencil, Search } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { avatarSeed, searchCharacters, type Character, type CharacterID } from "../model/avatars.ts";
import type { FaceChoice } from "../model/localBots.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { gridKey } from "./facePickerKeys.ts";

const TRIGGER = "group relative block shrink-0 cursor-pointer list-none rounded-card outline-offset-2 [&::-webkit-details-marker]:hidden";

/** The bot's picture with a pencil at its corner: what opens the picker. */
function Pictured({ character, size }: { character: Character; size: number }): ReactNode {
  return (
    <>
      <BotAvatar character={character} size={size} />
      <span aria-hidden className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full border border-edge bg-surface-raised text-fg-secondary group-hover:text-fg">
        <Pencil size={10} />
      </span>
    </>
  );
}

/** New bot's: the picture, opening the picker in a popover beneath it. */
export function AvatarMenu({ character, size, onChoose }: { character: Character; size: number; onChoose: (face: FaceChoice) => void }) {
  return (
    <Menu label="Change its picture" place="below-left" width="w-auto" popover panelClassName="p-3" triggerClassName={TRIGGER}
      trigger={<Pictured character={character} size={size} />}>
      <AvatarPicker value={character.id} className="w-[324px]" onChoose={(id, from) => {
        onChoose({ seed: avatarSeed(id) });
        const details = from.closest("details");
        closeMenu(from);
        details?.querySelector("summary")?.focus();
      }} />
    </Menu>
  );
}

/** A bot's Settings: the picture, and the picker opened in place beneath (`panel`, put where the form wants it). */
export function useAvatarField(character: Character, onChoose: (face: FaceChoice) => void) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panelID = useId();
  return {
    trigger: (
      <button ref={button} type="button" aria-label="Change its picture" aria-expanded={open} aria-controls={open ? panelID : undefined}
        className={TRIGGER} onClick={() => setOpen(!open)}>
        <Pictured character={character} size={40} />
      </button>
    ),
    panel: open ? (
      <div id={panelID} className={`${OBJECT} p-3`}
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); button.current?.focus(); } }}>
        <AvatarPicker value={character.id} className="w-full" autoFocus onChoose={(id) => {
          onChoose({ seed: avatarSeed(id) });
          setOpen(false);
          button.current?.focus();
        }} />
      </div>
    ) : null,
  };
}

export function AvatarPicker({ value, onChoose, className = "", autoFocus = false }: {
  value: CharacterID;
  /** The chosen character, and the control it was chosen from. */
  onChoose: (id: CharacterID, from: HTMLElement) => void;
  className?: string;
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState("");
  const shown = searchCharacters(query);
  const checked = shown.findIndex((c) => c.id === value);
  const grid = useRoving(shown.length, checked);
  const name = useId();

  const searchKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && shown.length) {
      event.preventDefault();
      grid.move(grid.focus);
    } else if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
      // Inside a bot's form: Enter here chooses, it never saves the bot.
      event.preventDefault();
      if (shown[0]) onChoose(shown[0].id, event.currentTarget);
    }
  };

  return (
    <div className={`flex flex-col gap-2.5 ${className}`}>
      <label className={`${OBJECT} flex h-8 items-center gap-2 bg-surface-content px-2.5 focus-within:border-control`}>
        <Search size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
        <input type="search" value={query} autoFocus={autoFocus} onChange={(e) => setQuery(e.target.value)} onKeyDown={searchKeys}
          aria-label="Search pictures" placeholder="Search pictures"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary" />
      </label>
      <span id={name} className="sr-only">Picture</span>
      {shown.length ? (
        <div role="radiogroup" aria-labelledby={name}
          className="-mx-1 grid max-h-[262px] grid-cols-[repeat(auto-fill,36px)] justify-between gap-1 overflow-y-auto px-1 py-0.5">
          {shown.map((character, index) => (
            <button key={character.id} ref={grid.ref(index)} type="button" role="radio" aria-checked={character.id === value}
              aria-label={character.name} title={character.name} tabIndex={index === grid.focus ? 0 : -1}
              onClick={(event) => { grid.set(index); onChoose(character.id, event.currentTarget); }}
              onKeyDown={(event) => grid.key(event, (at) => onChoose(shown[at]!.id, event.currentTarget))}
              className="grid size-9 place-items-center rounded-row transition-colors duration-150 hover:bg-hover aria-checked:bg-selection aria-checked:shadow-[inset_0_0_0_1.5px_var(--vx-accent-text)]">
              <BotAvatar character={character} size={28} />
            </button>
          ))}
        </div>
      ) : (
        <p className="px-1 py-6 text-center text-xs text-fg-tertiary">No picture is called “{query.trim()}”.</p>
      )}
    </div>
  );
}

/**
 * One tab stop for the grid (roving tab index), moved by `gridKey`; it returns to the checked item when that changes.
 * The grid fills its width, so Up and Down move by the columns it draws: the buttons on its first row.
 */
function useRoving(count: number, checked: number) {
  const [roving, setRoving] = useState({ focus: Math.max(0, checked), checked });
  if (roving.checked !== checked) setRoving({ focus: Math.max(0, checked), checked });
  const focus = Math.min(roving.focus, Math.max(0, count - 1));
  const set = (index: number) => setRoving({ focus: index, checked });
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (index: number) => {
    set(index);
    buttons.current[index]?.focus();
  };
  const columns = () => {
    const top = buttons.current[0]?.offsetTop;
    return Math.max(1, buttons.current.slice(0, count).filter((b) => b?.offsetTop === top).length);
  };
  return {
    focus,
    set,
    move,
    ref: (index: number) => (element: HTMLButtonElement | null) => { buttons.current[index] = element; },
    key(event: KeyboardEvent, choose: (index: number) => void) {
      const step = gridKey(event.key, { index: focus, count, columns: columns() });
      if (!step) return;
      event.preventDefault();
      if ("choose" in step) return choose(step.choose);
      move(step.focus);
    },
  };
}
