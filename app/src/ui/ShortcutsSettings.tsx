// Settings › Shortcuts: searchable list of every command with its keys. Press a command's key chip to record a new
// combination; clashes name the other command and are refused until resolved; macOS and typing keys can't be taken.
// Reset restores one command or all commands to their defaults.

import { Button, FIELD } from "@vixentio/ui";
import { RotateCcw, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { comfortStore, useComfort } from "../comfortStore.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import {
  captureBinding,
  isCustomized,
  SCOPE_LABELS,
  shortcutBinding,
  shortcutLabel,
  shortcutsOf,
  shortcutText,
  shortcutWhere,
  type ShortcutId,
  type ShortcutScope,
} from "./shortcuts.ts";
import { SettingsGroup, SettingsPage } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

const SCOPES: readonly ShortcutScope[] = ["app", "lanes", "terminal", "needsYou", "composer", "diff", "grid"];

export function ShortcutsSettings({ initialClash }: { initialClash?: { id: ShortcutId; message: string } | null }) {
  const [{ engine }] = useStore();
  const { settings } = useComfort();
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [feedback, setFeedback] = useState<{ id: ShortcutId; tone: "error" | "ok"; text: string } | null>(
    initialClash ? { id: initialClash.id, tone: "error", text: initialClash.message } : null,
  );
  const keyEngine = useMemo(() => ({ pause: laneFeature(engine, "pause") }), [engine]);
  const customizedCount = Object.keys(settings.shortcuts).length;

  // Cancel recording if the window loses focus.
  useEffect(() => {
    if (!recording) return;
    const cancel = () => setRecording(null);
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [recording]);

  const needle = query.trim().toLowerCase();
  const groups = useMemo(() => {
    return SCOPES.map((scope) => {
      const scopeLabel = SCOPE_LABELS[scope];
      const items = shortcutsOf(scope).filter((id) => {
        if (!needle) return true;
        const label = shortcutLabel(id, keyEngine).toLowerCase();
        const where = (shortcutWhere(id, keyEngine) ?? "").toLowerCase();
        const keys = shortcutText(id, settings.shortcuts).toLowerCase();
        return label.includes(needle) || where.includes(needle) || keys.includes(needle) || scopeLabel.toLowerCase().includes(needle);
      });
      return { scope, label: scopeLabel, items };
    }).filter((group) => group.items.length > 0);
  }, [needle, keyEngine, settings.shortcuts]);

  function onRecordKey(id: ShortcutId, event: KeyboardEvent<HTMLButtonElement>) {
    if (recording !== id) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      setRecording(null);
      setFeedback(null);
      return;
    }
    const binding = captureBinding(event);
    if (!binding) return;
    const result = comfortStore.setShortcut(id, binding, keyEngine);
    if (result.ok) {
      setRecording(null);
      setFeedback({ id, tone: "ok", text: `Changed to ${shortcutText(id)}.` });
    } else {
      setFeedback({ id, tone: "error", text: result.message });
    }
  }

  function onResetOne(id: ShortcutId) {
    const result = comfortStore.resetShortcut(id, keyEngine);
    if (result.ok) {
      setRecording(null);
      setFeedback({ id, tone: "ok", text: "Reset to default." });
    } else {
      setFeedback({ id, tone: "error", text: result.message });
    }
  }

  function onResetAll() {
    comfortStore.resetAllShortcuts();
    setRecording(null);
    setFeedback(null);
  }

  return (
    <SettingsPage
      title="Shortcuts"
      description="Select one, then press new keys. It changes everywhere."
      aside={
        <Button size="sm" disabled={customizedCount === 0} onClick={onResetAll}>
          <RotateCcw size={13} aria-hidden />Reset all
        </Button>
      }
    >
      <div className="mt-5">
        <label className="relative block">
          <Search aria-hidden size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-tertiary" />
          <input
            type="search"
            aria-label="Filter shortcuts"
            placeholder="Filter commands or keys"
            value={query}
            spellCheck={false}
            autoComplete="off"
            className={`${FIELD} h-8! w-full bg-surface-raised! pl-8`}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
        </label>
      </div>
      {groups.map((group) => (
        <SettingsGroup key={group.scope} title={group.label} note={group.items.length}>
          {group.items.map((id) => (
            <ShortcutEditRow
              key={id}
              id={id}
              label={shortcutLabel(id, keyEngine)}
              where={shortcutWhere(id, keyEngine)}
              customized={isCustomized(id, settings.shortcuts)}
              recording={recording === id}
              feedback={feedback?.id === id ? feedback : null}
              onStartRecord={() => {
                setRecording(id);
                setFeedback(null);
              }}
              onCancelRecord={() => {
                setRecording(null);
                setFeedback(null);
              }}
              onRecordKey={(event) => onRecordKey(id, event)}
              onReset={() => onResetOne(id)}
            />
          ))}
        </SettingsGroup>
      ))}
      {groups.length === 0 && (
        <p role="status" className="mt-6 text-xs text-fg-secondary">No shortcuts match “{query.trim()}”.</p>
      )}
    </SettingsPage>
  );
}

function ShortcutEditRow({
  id,
  label,
  where,
  customized,
  recording,
  feedback,
  onStartRecord,
  onCancelRecord,
  onRecordKey,
  onReset,
}: {
  id: ShortcutId;
  label: string;
  where: string | undefined;
  customized: boolean;
  recording: boolean;
  feedback: { tone: "error" | "ok"; text: string } | null;
  onStartRecord: () => void;
  onCancelRecord: () => void;
  onRecordKey: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onReset: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const binding = shortcutBinding(id);

  useEffect(() => {
    if (recording) button.current?.focus();
  }, [recording]);

  return (
    <div data-setting={label} className="px-4 py-1.5">
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-40">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium text-fg">{label}</span>
            {customized && <span className="text-[11px] text-accent">Changed</span>}
          </div>
          {where && <p className="mt-0.5 text-xs text-fg-tertiary">{where}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            ref={button}
            type="button"
            aria-label={recording ? `Recording shortcut for ${label}. Press new keys or Escape to cancel.` : `Change shortcut for ${label}, currently ${shortcutText(id)}`}
            aria-pressed={recording}
            onClick={() => (recording ? onCancelRecord() : onStartRecord())}
            onKeyDown={onRecordKey}
            onBlur={() => { if (recording) onCancelRecord(); }}
            className={`flex h-7 min-w-16 items-center justify-center gap-1 rounded-control text-xs transition-colors ${
              recording
                ? "border border-focus bg-selection px-2 text-fg"
                : "bg-fill px-[9px] text-fg-secondary hover:bg-fill-hover hover:text-fg"
            }`}
          >
            {recording ? (
              <span className="whitespace-nowrap">Press keys…</span>
            ) : binding.after ? (
              <span className="flex items-center gap-1">
                <kbd>{binding.keys[0]}</kbd>
                <span className="text-fg-tertiary">then</span>
                <kbd>{binding.keys[1]}</kbd>
              </span>
            ) : (
              <span className="flex items-center gap-0.5">
                {binding.keys.map((cap, index) => <kbd key={index}>{cap}</kbd>)}
              </span>
            )}
          </button>
          {customized && (
            <Button
              size="sm"
              variant="plain"
              aria-label={`Reset ${label} to default`}
              title="Reset to default"
              onClick={onReset}
            >
              Reset
            </Button>
          )}
        </div>
      </div>
      {feedback && (
        <p
          role={feedback.tone === "error" ? "alert" : "status"}
          className={`mt-1.5 text-xs ${feedback.tone === "error" ? "text-danger" : "text-fg-secondary"}`}
        >
          {feedback.text}
        </p>
      )}
    </div>
  );
}
