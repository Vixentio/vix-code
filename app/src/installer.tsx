// The window shown when Vix Code is opened from its disk image (src-tauri/src/self_install.rs). Its own page: nothing of
// the app is loaded, and the only things it can ask for are the three commands below.
import "@fontsource-variable/inter";
import "@fontsource-variable/inter-tight";
import "./app.css";

import { invoke } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";

import { InstallWindow } from "./ui/onboarding/Installer.tsx";

interface InstallState { applications: string | null; version: string; installed: string | null; current: boolean }

const dark = matchMedia("(prefers-color-scheme: dark)");
const theme = () => { document.documentElement.dataset.theme = dark.matches ? "dark" : "light"; };
theme();
dark.addEventListener("change", theme);

const refusal = (error: unknown) => (typeof error === "string" ? error : "Something went wrong. Drag Vix Code into Applications instead.");

const state = await invoke<InstallState>("install_state");
createRoot(document.getElementById("root")!).render(
  <InstallWindow applications={state.applications} installed={state.installed} current={state.current}
    move={async () => { try { await invoke("install_move"); return null; } catch (error) { return refusal(error); } }}
    open={async () => { try { await invoke("install_open"); return null; } catch (error) { return refusal(error); } }} />,
);
