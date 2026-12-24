// Settings › Account: the person's picture, name and password, signing out, and the way to the website's page where an
// account is deleted. The name and the picture are what their teams see.

import { Button, FIELD } from "@vixentio/ui";
import { ArrowUpRight, Camera, LogIn, LogOut } from "lucide-react";
import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from "react";

import { THIS_HOST } from "../model/words.ts";
import { NAME_CHARS, PASSWORD_CHARS, passwordProblem } from "../profileStore.ts";
import { signedOutNote } from "./firstRun.ts";
import { OwnFace } from "./Voice.tsx";
import { ownPicture } from "./ownPicture.ts";
import { selfFaceName } from "./selectors.ts";
import { Setting, SettingsGroup, SettingsPage } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

const NOT_A_PICTURE = "That picture can’t be used. Choose a PNG, JPEG or WebP image.";

export function SignedOutAccount() {
  const [, store] = useStore();
  return (
    <SettingsGroup title="Vixentio account" terms={["Not signed in", "Sign in"]}>
      <Setting label="Not signed in" detail={`Agents on ${THIS_HOST.inSentence} work the same without an account. ${signedOutNote}`}>
        <Button onClick={() => store.showSignIn()}><LogIn size={14} />Sign in to Vixentio</Button>
      </Setting>
    </SettingsGroup>
  );
}

export function AccountSettings() {
  const [{ account, localOnly }, store] = useStore();
  const signedIn = !!account?.signedIn && !localOnly;
  useEffect(() => { if (signedIn) void store.profile.load(); }, [store, signedIn]);
  return (
    <SettingsPage title="Account" description="Who you are to your teams, and how you sign in.">
      {signedIn ? (
        <>
          <You />
          <Password />
          <SettingsGroup title="Vixentio account" terms={["Signed in", "Sign out", "Delete account", account.email ?? ""]}>
            <Setting label="Signed in" search={`Signed in Sign out ${account.email ?? ""}`} detail={<span className="selectable block truncate">{account.email}</span>}>
              <Button onClick={() => void store.signOut()}><LogOut size={14} />Sign out</Button>
            </Setting>
            <Setting label="Delete account" detail="You delete it on vixentio.ai, where you confirm it’s you. Your projects on this computer stay.">
              <Button variant="plain" onClick={() => void store.profile.openWeb()}>Open on the web<ArrowUpRight size={13} aria-hidden /></Button>
            </Setting>
          </SettingsGroup>
        </>
      ) : <SignedOutAccount />}
    </SettingsPage>
  );
}

function You() {
  const [{ account, profile, team }, store] = useStore();
  const [busy, setBusy] = useState<"picture" | "name" | null>(null);
  const [problem, setProblem] = useState<{ of: "picture" | "name"; words: string } | null>(null);
  const [over, setOver] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const field = useId();
  const own = profile.picture.image;
  const name = typed ?? profile.name ?? "";
  const changed = typed !== null && typed.trim() !== (profile.name ?? "");

  const run = async (of: "picture" | "name", work: () => Promise<string | null>) => {
    setBusy(of);
    setProblem(null);
    const words = await work();
    setBusy(null);
    if (words) setProblem({ of, words });
    return !words;
  };
  const choose = (chosen: File | undefined) => chosen && void run("picture", async () => {
    const bytes = await ownPicture(chosen, file.current!.ownerDocument);
    return bytes ? store.profile.setPicture("image/jpeg", bytes) : NOT_A_PICTURE;
  });
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    choose(event.dataTransfer.files[0]);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (changed && await run("name", () => store.profile.setName(name))) {
      setTyped(null);
      setSaved(true);
    }
  };
  return (
    <SettingsGroup title="You" terms={["Picture", "Name", "Avatar", "Display name", "Photo"]}
      footer={profile.problem ?? "Your teams see your name and picture, here and on vixentio.ai."}>
      <Setting label="Picture" search="Picture Avatar Photo"
        detail={problem?.of === "picture" ? <span role="alert" className="text-danger">{problem.words}</span>
          : own ? "Shown beside your messages. Drop another one on it to change it." : "Your initial shows until you add one."}>
        <div className="flex items-center gap-2">
          {profile.picture.source !== "initials" && (
            <Button variant="plain" disabled={!!busy} onClick={() => void run("picture", store.profile.clearPicture)}>Remove</Button>
          )}
          <Button disabled={!!busy || !profile.loaded} onClick={() => file.current?.click()}>{busy === "picture" ? "Saving…" : own ? "Change picture" : "Add picture"}</Button>
          <button type="button" aria-label="Choose a picture" disabled={!!busy || !profile.loaded} onClick={() => file.current?.click()}
            onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}
            className={`group relative ml-1 size-12 shrink-0 overflow-hidden rounded-full ${over ? "outline-2 outline-offset-2 outline-fg" : ""}`}>
            <OwnFace size="large" name={selfFaceName(account, team?.members)} />
            <span aria-hidden className="absolute inset-0 grid place-items-center bg-black/50 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 group-disabled:opacity-0"><Camera size={16} /></span>
          </button>
          <input ref={file} type="file" hidden accept="image/png,image/jpeg,image/webp,image/heic"
            onChange={(event) => { const chosen = event.target.files?.[0]; event.target.value = ""; choose(chosen); }} />
        </div>
      </Setting>
      <Setting label="Name" search="Name Display name"
        detail={problem?.of === "name" ? <span role="alert" className="text-danger">{problem.words}</span> : "The name your teammates see."}>
        <form className="flex items-center gap-2" onSubmit={(event) => void save(event)}>
          <input id={field} aria-label="Name" autoComplete="name" className={`${FIELD} w-56`} maxLength={NAME_CHARS} placeholder="Your name" disabled={!profile.loaded}
            value={name} onChange={(event) => { setTyped(event.target.value); setSaved(false); }} />
          <Button type="submit" disabled={!changed || !!busy}>{busy === "name" ? "Saving…" : saved && !changed ? "Saved" : "Save"}</Button>
        </form>
      </Setting>
    </SettingsGroup>
  );
}

function Password() {
  const [, store] = useStore();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ words: string; bad: boolean } | null>(null);
  const field = useId();
  const problem = passwordProblem(password, again);
  const close = () => { setOpen(false); setPassword(""); setAgain(""); };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    const refused = await store.profile.setPassword(password);
    setBusy(false);
    if (refused) return setSaid({ words: refused, bad: true });
    close();
    setSaid({ words: "Password changed. Other places you’re signed in may ask you to sign in again.", bad: false });
  };
  return (
    <SettingsGroup title="Password" terms={["Change password", "New password"]}>
      <Setting label="Change password" search="Change password New password"
        detail={said ? <span role={said.bad ? "alert" : "status"} className={said.bad ? "text-danger" : ""}>{said.words}</span> : `At least ${PASSWORD_CHARS} characters. You can set one if you signed up with Google too.`}>
        {!open && <Button onClick={() => { setOpen(true); setSaid(null); }}>Change password</Button>}
        {open && (
          <form className="mt-1 grid w-full gap-3 sm:grid-cols-2" onSubmit={(event) => void save(event)}>
            <label htmlFor={`${field}-new`} className="grid gap-1 text-xs text-fg-secondary">New password
              <input id={`${field}-new`} type="password" autoComplete="new-password" autoFocus className={`${FIELD} w-full`} value={password} onChange={(event) => { setPassword(event.target.value); setSaid(null); }} />
            </label>
            <label htmlFor={`${field}-again`} className="grid gap-1 text-xs text-fg-secondary">New password again
              <input id={`${field}-again`} type="password" autoComplete="new-password" className={`${FIELD} w-full`} value={again} onChange={(event) => { setAgain(event.target.value); setSaid(null); }} />
            </label>
            <div className="col-span-full flex items-center justify-end gap-2">
              <p role="status" className="mr-auto text-xs text-fg-tertiary">{password && again && problem}</p>
              <Button variant="plain" onClick={close}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={!!problem || busy}>{busy ? "Changing…" : "Change password"}</Button>
            </div>
          </form>
        )}
      </Setting>
    </SettingsGroup>
  );
}
