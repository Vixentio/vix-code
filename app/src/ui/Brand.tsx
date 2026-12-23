import appIcon from "../../../src-tauri/icons/128x128.png";

/** The bundle's own short description (src-tauri/tauri.conf.json): the one line that says what the product is. */
export const TAGLINE = "Run your coding agents side by side";

/** The product's mark and name, for the screens before the window has anything of its own (sign-in, start-up). The
 *  mark is the app's own icon, so the window and the Dock say the same thing. With `tagline`, the line sits under the
 *  name, beside the mark. */
export function Brand({ tagline = false }: { tagline?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <img src={appIcon} alt="" draggable={false} className={`${tagline ? "size-11" : "size-9"} shrink-0 select-none`} />
      <div className="min-w-0">
        <p className="font-display text-[19px] leading-6 font-semibold tracking-tight text-fg">Vix Code</p>
        {tagline && <p className="text-fg-secondary">{TAGLINE}</p>}
      </div>
    </div>
  );
}
