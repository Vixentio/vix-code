// The track and knob of an on/off switch: one size (36 x 20) everywhere. The button around it (role="switch", its
// label, its On / Off word) belongs to the view. Off draws a control border, so the track reads at 3:1. The knob slides
// (transform, 150 ms, design § 9) and stays still under Reduce Motion (base.css). Off and on differ without colour too: off is
// an outline with a small knob at the left, on a filled track with a full one at the right.
export function SwitchTrack({ on }: { on: boolean }) {
  return (
    <span aria-hidden className={`flex h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors duration-150 ${on ? "bg-accent-fill" : "bg-fill shadow-[inset_0_0_0_1px_var(--vx-border-control)]"}`}>
      <span className={`size-4 rounded-full transition-[translate,scale,background-color] duration-150 ease-(--ease-out-quart) ${on ? "translate-x-4 scale-100 bg-on-accent" : "translate-x-0 scale-75 bg-fg-secondary"}`} />
    </span>
  );
}
