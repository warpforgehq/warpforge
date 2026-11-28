import { Plus, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DICTATION_LANGUAGES, nativeLanguageName } from "@/lib/dictation";
import { useVoice } from "@/store/voice";

import { settingsControl, SettingsRow } from "../primitives";

const LANGUAGES = DICTATION_LANGUAGES.filter(({ code }) => code !== "auto").map((language) => {
  const native = nativeLanguageName(language.code);
  return {
    ...language,
    option: native === language.label ? native : `${native} — ${language.label}`,
  };
});

function labelOf(code: string): string {
  return LANGUAGES.find((l) => l.code === code)?.label ?? code;
}

/**
 * The dictation language: Auto or one of the languages spoken.
 * @returns the settings row
 */
export function DictationLanguage() {
  const language = useVoice((s) => s.language);
  const languages = useVoice((s) => s.languages);
  const setLanguage = useVoice((s) => s.setLanguage);
  return (
    <SettingsRow
      id="dictation-language"
      title="Language"
      description="Auto picks one of your languages for each dictation."
      control={
        <select
          value={language}
          onChange={(e) => setLanguage(e.target.value)}
          className={`${settingsControl} max-w-56`}
          aria-label="Dictation language"
        >
          <option value="auto">Auto (among my languages)</option>
          {languages.map((code) => (
            <option key={code} value={code}>
              {labelOf(code)}
            </option>
          ))}
        </select>
      }
    />
  );
}

function AddLanguage({ selected, toggle }: { selected: string[]; toggle: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const needle = search.trim().toLowerCase();
  const visible = needle
    ? LANGUAGES.filter((l) => `${l.option} ${l.code}`.toLowerCase().includes(needle))
    : LANGUAGES;

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSearch("");
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-6 gap-1 px-2 text-[0.75rem]">
          <Plus className="size-3" aria-hidden />
          Add language
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 p-0">
        <label className="flex items-center gap-2 border-b px-2 py-1.5">
          <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            // Typed letters would otherwise jump focus to a matching item.
            onKeyDown={(e) => {
              if (e.key !== "Escape") e.stopPropagation();
            }}
            placeholder="Search languages"
            aria-label="Search languages"
            className="min-w-0 flex-1 bg-transparent text-[0.8125rem] outline-none placeholder:text-muted-foreground"
          />
        </label>
        <div className="max-h-64 overflow-y-auto p-1">
          {visible.length === 0 && (
            <p className="px-2 py-1.5 text-[0.8125rem] text-muted-foreground">No matches</p>
          )}
          {visible.map(({ code, option }) => {
            const checked = selected.includes(code);
            return (
              <DropdownMenuCheckboxItem
                key={code}
                checked={checked}
                disabled={checked && selected.length === 1}
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={() => toggle(code)}
              >
                {option}
              </DropdownMenuCheckboxItem>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The languages you speak, as removable chips with an add menu. One always stays.
 * @returns the settings row
 */
export function SpokenLanguages() {
  const selected = useVoice((s) => s.languages);
  const setLanguages = useVoice((s) => s.setLanguages);
  const last = selected.length === 1;
  const toggle = (code: string) =>
    setLanguages(
      selected.includes(code) ? selected.filter((item) => item !== code) : [...selected, code],
    );

  return (
    <SettingsRow
      id="spoken-languages"
      title="Languages I speak"
      description="Used for Auto and to grade models below."
      control={
        <div className="flex max-w-[22rem] flex-wrap items-center justify-end gap-1.5">
          {selected.map((code) => (
            <span
              key={code}
              className="inline-flex h-6 items-center gap-0.5 rounded-full border border-border bg-foreground/[0.04] pl-2 pr-0.5 text-[0.75rem] text-foreground"
            >
              {labelOf(code)}
              <button
                type="button"
                aria-label={`Remove ${labelOf(code)}`}
                title={last ? "Keep at least one language" : undefined}
                disabled={last}
                onClick={() => toggle(code)}
                className="flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground disabled:cursor-default disabled:opacity-40"
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          ))}
          <AddLanguage selected={selected} toggle={toggle} />
        </div>
      }
    />
  );
}
