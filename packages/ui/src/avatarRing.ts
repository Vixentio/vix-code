// The state ring around a bot's picture (working, waiting on the person, failed), drawn just outside the picture's
// rounded square so it never changes the layout. Pure geometry in a 100-unit view box (100 units = the picture's size);
// AvatarRing.tsx draws it and avatarRing.css colours it. The pictures' corners are 22 % of their side.

export type AvatarRingState = "working" | "waiting" | "failed";

export const TILE_RADIUS = 22;

/** The ring's gap from the picture and its width, in px by size, then in view-box units. */
export function ringGeometry(size: number): { gap: number; width: number } {
  const [gap, width] = size <= 20 ? [1.5, 1.5] : size <= 32 ? [1.5, 2] : size <= 64 ? [2, 2] : [3, 3];
  const unit = 100 / size;
  return { gap: gap * unit, width: width * unit };
}

export function roundedRect(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x + r},${y} H${x + w - r} A${r},${r} 0 0 1 ${x + w},${y + r} V${y + h - r} A${r},${r} 0 0 1 ${x + w - r},${y + h} H${x + r} A${r},${r} 0 0 1 ${x},${y + h - r} V${y + r} A${r},${r} 0 0 1 ${x + r},${y} Z`;
}

/** The picture's outline, grown outward by `grow` units around the same corners (the ring's path). */
export const tilePath = (grow = 0) => roundedRect(-grow, -grow, 100 + grow * 2, 100 + grow * 2, TILE_RADIUS + grow);
