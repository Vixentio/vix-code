import { Button, ICON_TRIGGER_SM, Menu, MenuItem, Segmented } from "@vixentio/ui";
import { Bot, Check, Ellipsis, SlidersHorizontal } from "lucide-react";
import { useId } from "react";

import { reviewNote, type AiReviewTarget } from "./AiReview.tsx";

// The right of the diff's one toolbar row: how the change is read (Files or Walkthrough), Review with AI and its
// preferences. As the panel narrows they fold into the row's … menu, Preferences first and the reading last, so the
// scopes at the left always have their room.

export type Reading = "files" | "walkthrough";
/** What stands at the left, which decides when the tools beside it run out of room: a lane's panel (three scopes and no
 * walkthrough), or Review with three or four scopes. */
export type ToolbarRoom = "panel" | "three" | "four";

/** Per tool, the panel's width under which it's in the menu: `row` hides it in the row, `menu` shows it there. */
const FOLD: Record<ToolbarRoom, Record<"preferences" | "review" | "reading", { row: string; menu: string }>> = {
  panel: {
    preferences: { row: "@max-[510px]:hidden", menu: "hidden @max-[510px]:block" },
    review: { row: "@max-[405px]:hidden", menu: "hidden @max-[405px]:block" },
    reading: { row: "", menu: "hidden" },
  },
  three: {
    preferences: { row: "@max-[650px]:hidden", menu: "hidden @max-[650px]:block" },
    review: { row: "@max-[550px]:hidden", menu: "hidden @max-[550px]:block" },
    reading: { row: "@max-[425px]:hidden", menu: "hidden @max-[425px]:block" },
  },
  four: {
    preferences: { row: "@max-[750px]:hidden", menu: "hidden @max-[750px]:block" },
    review: { row: "@max-[645px]:hidden", menu: "hidden @max-[645px]:block" },
    reading: { row: "@max-[520px]:hidden", menu: "hidden @max-[520px]:block" },
  },
};

export function ReviewTools({ room, reading, review, preferences }: {
  room: ToolbarRoom;
  /** Absent where the change has no walkthrough. */
  reading?: { value: Reading; choose: (value: Reading) => void };
  /** Absent once a review is on its way or shown: its own section has Stop and Review again. `blocked` says why it can't start. */
  review?: { target: AiReviewTarget; blocked: string | null; start: () => void };
  preferences?: { on: boolean; editing: boolean; edit: (editing: boolean) => void };
}) {
  const note = useId();
  const fold = FOLD[room];
  const first = preferences ? fold.preferences : review ? fold.review : reading ? fold.reading : null;
  if (!first) return null;
  const words = review && (review.blocked ?? reviewNote(review.target));
  return (
    <div className="ml-auto flex shrink-0 items-center gap-2">
      {reading && (
        <Segmented className={fold.reading.row} label="Read the change as" value={reading.value} onChange={reading.choose}
          options={[{ value: "files", label: "Files" }, { value: "walkthrough", label: "Walkthrough" }]} />
      )}
      {review && (
        <span className={fold.review.row} title={words}>
          <Button size="sm" variant="quiet" disabled={!!review.blocked} aria-describedby={note} onClick={review.start}>
            <Bot size={13} aria-hidden /> Review with AI
          </Button>
          <span id={note} className="sr-only">{words}</span>
        </span>
      )}
      {preferences && (
        <Button size="sm" variant="plain" className={fold.preferences.row} aria-expanded={preferences.editing}
          title="What every AI review in this project should look at" onClick={() => preferences.edit(!preferences.editing)}>
          <SlidersHorizontal size={13} aria-hidden /> Preferences{preferences.on ? " · on" : ""}
        </Button>
      )}
      <Menu className={`shrink-0 ${first.menu}`} label="More for this change" triggerClassName={ICON_TRIGGER_SM} trigger={<Ellipsis size={14} />} place="below-right" width="w-60">
        {reading && (
          <div role="group" aria-label="Read the change as" className={fold.reading.menu}>
            {(["files", "walkthrough"] as const).map((value) => (
              <MenuItem key={value} role="menuitemradio" aria-checked={reading.value === value} onClick={() => reading.choose(value)}>
                <span className="flex-1">{value === "files" ? "Files" : "Walkthrough"}</span>
                {reading.value === value && <Check size={14} aria-hidden className="shrink-0" />}
              </MenuItem>
            ))}
            {(review || preferences) && <div role="separator" className="mx-2 my-1 h-px bg-hairline" />}
          </div>
        )}
        {review && (
          <div className={fold.review.menu}>
            <MenuItem disabled={!!review.blocked} className="items-start!" onClick={review.start}>
              <Bot size={14} aria-hidden className="mt-0.5 shrink-0" />
              <span className="flex min-w-0 flex-col">Review with AI<span className="text-xs text-fg-tertiary">{words}</span></span>
            </MenuItem>
          </div>
        )}
        {preferences && (
          <div className={fold.preferences.menu}>
            <MenuItem aria-expanded={preferences.editing} onClick={() => preferences.edit(!preferences.editing)}>
              <SlidersHorizontal size={14} aria-hidden className="shrink-0" />
              <span className="flex-1">Review preferences</span>
              {preferences.on && <span className="text-xs text-fg-tertiary">On</span>}
            </MenuItem>
          </div>
        )}
      </Menu>
    </div>
  );
}
