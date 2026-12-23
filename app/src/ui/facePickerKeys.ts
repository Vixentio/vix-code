// The picture picker's keys, as a grid's: the arrows move between pictures (Left and Right run on across rows, Up and
// Down move a whole row), Home and End go to the first and last, Enter and Space choose.

export type GridMove = { focus: number } | { choose: number } | null;

export function gridKey(key: string, at: { index: number; count: number; columns: number }): GridMove {
  const { index, count, columns } = at;
  if (count === 0 || index < 0 || index >= count) return null;
  switch (key) {
    case "ArrowRight": return index + 1 < count ? { focus: index + 1 } : null;
    case "ArrowLeft": return index > 0 ? { focus: index - 1 } : null;
    case "ArrowDown": return index + columns < count ? { focus: index + columns } : null;
    case "ArrowUp": return index - columns >= 0 ? { focus: index - columns } : null;
    case "Home": return { focus: 0 };
    case "End": return { focus: count - 1 };
    case "Enter": case " ": return { choose: index };
    default: return null;
  }
}
