// A bot's picture: its character (model/avatars.ts) as a rounded square at 22 % corners, the picture's own transparent
// edge, at any size from 16 pt, with the state ring (working, waiting on the person, failed) just outside it so the
// layout never moves. In light a hairline darkens the picture's own edge (multiplied, so it never greys a colour), as
// the palest tiles (the bunny's, the sheep's) would otherwise melt into white; dark needs none. Without a label it is
// decorative; with one, a screen reader says the label.

import { AvatarRing, type AvatarRingState } from "@vixentio/ui";

import { characterFor, pictureAt, pictureWidth, type Character } from "../model/avatars.ts";
import { templateCharacter, type TemplateID } from "../model/localBots.ts";
import { pictureURL } from "./avatarImages.ts";

export function BotAvatar({ character, size, ring = null, label, className = "" }: {
  character: Character;
  /** Points: 16, 18, 24, 28, 32, 40, 48, 56 and 96 are the sizes the window uses. */
  size: number;
  ring?: AvatarRingState | null;
  label?: string;
  className?: string;
}) {
  const picture = pictureAt(character.id, size);
  return (
    <span className={`relative inline-flex size-fit shrink-0 ${className}`}>
      <img src={pictureURL(picture, pictureWidth(size))} width={size} height={size} alt={label ?? ""} draggable={false}
        className="block select-none" />
      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[22%] shadow-[inset_0_0_0_1px_var(--vx-edge)] mix-blend-multiply dark:hidden" />
      {ring && <AvatarRing ring={ring} size={size} />}
    </span>
  );
}

/** A template's own character, as its row, its preview and the bot it makes show it. */
export function TemplateAvatar({ id, size }: { id: TemplateID; size: number }) {
  return <BotAvatar character={templateCharacter(id) ?? characterFor(id)} size={size} />;
}
