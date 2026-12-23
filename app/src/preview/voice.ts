// Development only: voice input over any preview with a message box, by address, with no microphone. The core's voice
// commands answer as Rust would (src-tauri/src/voice.rs), and a made-up helper "hears" a sentence.
// &voice=ready      the microphone button, waiting for a press (a press then listens and hears the sentence)
//        listening  pressed, with some words settled and more being heard; &voicelanguages=1 adds a second language
//        asking     macOS's own question is open
//        denied|noMicrophone|restricted|time|sleep|device|failed   pressed, and it ended that way
//        language   the person's first language isn't on this Mac, another one is
//        older      macOS before 26

import { emit } from "@tauri-apps/api/event";

import type { VoiceLanguage } from "../model/voice.ts";

const word = () => new URLSearchParams(location.search).get("voice");
const ENGLISH: VoiceLanguage = { id: "en-US", name: "English (United States)", state: "ready" };
const GERMAN: VoiceLanguage = { id: "de-DE", name: "German (Germany)", state: "ready" };
const TURKISH: VoiceLanguage = { id: "tr-TR", name: "Turkish (Türkiye)", state: "missing" };
const ENDS = ["denied", "noMicrophone", "restricted", "time", "sleep", "device", "failed"];

let session = 0;
let timers: ReturnType<typeof setTimeout>[] = [];
const say = (more: object) => void emit("voice://said", { session, ...more });
const at = (ms: number, more: object) => timers.push(setTimeout(() => say(more), ms));

function hears() {
  at(40, { event: "listening" });
  at(80, { event: "heard", text: "the save button" });
  at(120, { event: "words", text: "The save button does nothing on the profile page." });
  at(160, { event: "heard", text: "it should save the name and" });
  at(200, { event: "heard", text: "it should save the name and say that it did" });
}

/** The core's voice commands, or undefined for any other command. */
export function previewVoice(command: string, a: Record<string, unknown>): unknown {
  switch (command) {
    case "voice_support":
      return word() === null ? "none" : word() === "older" ? "system" : "ready";
    case "voice_languages":
      return word() === "language" ? [TURKISH, ENGLISH] : new URLSearchParams(location.search).has("voicelanguages") ? [ENGLISH, GERMAN] : [ENGLISH];
    case "voice_start": {
      session += 1;
      timers = [];
      const how = word() ?? "";
      if (how === "asking") at(20, { event: "asking" });
      else if (ENDS.includes(how)) at(40, { event: "ended", why: how });
      else hears();
      return session;
    }
    case "voice_stop":
      timers.forEach(clearTimeout);
      if (a.settle) {
        at(60, { event: "words", text: "It should save the name and say that it did." });
        at(80, { event: "ended", why: "stopped" });
      }
      return null;
    case "voice_here":
      return true;
    case "voice_open_settings":
      return null;
    default:
      return undefined;
  }
}

/** Presses the microphone for every state that follows a press. */
export async function seedVoice() {
  const how = word();
  if (how === null || how === "ready") return;
  for (let tries = 0; tries < 80; tries += 1) {
    const button = document.querySelector<HTMLButtonElement>("button[aria-label='Speak instead of typing']");
    if (button) { button.click(); return; }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
}
