import { useId, type CSSProperties, type ReactNode } from "react";

import { LANES, VIEW } from "./lanes.ts";

/** The mark's nine lanes. `on` fills a lane along its own length; `content` rides on a filled lane. With `assemble`,
 *  the lanes come in from outside once and lock together. */
export function Cube({ on, content, assemble = false, faint = false, className = "" }: {
  on: (index: number) => boolean;
  content?: (index: number) => { key: string; node: ReactNode } | null;
  assemble?: boolean;
  /** Show the lanes that aren't filled. */
  faint?: boolean;
  className?: string;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg aria-hidden viewBox={VIEW} className={`ob-cube ${assemble ? "ob-assemble" : ""} ${className}`} fill="currentColor">
      <defs>
        {LANES.map((lane, index) => <clipPath key={lane.d} id={`${id}-${index}`}><path d={lane.d} /></clipPath>)}
      </defs>
      {LANES.map((lane, index) => {
        const riding = content?.(index);
        const vars = { "--ox": lane.out[0], "--oy": lane.out[1], "--i": index } as CSSProperties;
        return (
          <g key={lane.d} className="ob-lane" style={vars}>
            {faint && <path d={lane.d} className="ob-lane-faint" />}
            <g clipPath={`url(#${id}-${index})`}>
              <g className="ob-lane-ink" data-on={on(index) || undefined}>
                <path d={lane.d} />
                {riding && <g transform={lane.matrix} className="ob-lane-content"><g key={riding.key} className="ob-lane-swap">{riding.node}</g></g>}
              </g>
            </g>
          </g>
        );
      })}
    </svg>
  );
}

export const ALL_ON = () => true;
export const NONE_ON = () => false;
