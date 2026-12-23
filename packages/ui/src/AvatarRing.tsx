// The state ring over a bot's picture (avatarRing.ts): a quiet arc travelling round it while it works (a still, whole
// ring under Reduce Motion), a whole ring in the needs-you or failed tone otherwise. It sits over the picture's box with
// its view box's overflow visible, so the picture keeps its size and place. Colours come only from classes.

import "./avatarRing.css";
import { ringGeometry, tilePath, type AvatarRingState } from "./avatarRing.ts";

export type { AvatarRingState } from "./avatarRing.ts";

export function AvatarRing({ ring, size }: { ring: AvatarRingState; size: number }) {
  const { gap, width } = ringGeometry(size);
  const d = tilePath(gap + width / 2);
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 100 100" overflow="visible" className="pointer-events-none absolute inset-0">
      {ring === "working" ? (
        <>
          <path className="vx-avatar-ring vx-avatar-ring-track" d={d} strokeWidth={width} />
          <path className="vx-avatar-ring vx-avatar-ring-working" d={d} strokeWidth={width} pathLength={100} />
        </>
      ) : <path className={`vx-avatar-ring vx-avatar-ring-${ring}`} d={d} strokeWidth={width} />}
    </svg>
  );
}
