import { useState, useSyncExternalStore } from "react";

import { daemon } from "@/daemon";
import { DICTATION_LANGUAGES } from "@/lib/dictation";
import { projectVocabulary, useVoice } from "@/store/voice";

import { settingsControl, SettingsNote, SettingsRow, SettingsSection } from "../primitives";

const languages = DICTATION_LANGUAGES.filter(({ code }) => code !== "auto");

export function SpokenLanguages() {
  const selected = useVoice((state) => state.languages);
  const setLanguages = useVoice((state) => state.setLanguages);
  const labels = languages.filter(({ code }) => selected.includes(code)).map(({ label }) => label);

  return (
    <SettingsRow
      id="spoken-languages"
      title="Languages I speak"
      description="Auto-detect chooses from these languages when it detects a clear language change."
      control={
        <details className="w-56 max-w-full">
          <summary
            className={`${settingsControl} cursor-pointer truncate leading-7`}
            aria-label={`Languages I speak: ${labels.join(", ")}`}
          >
            {labels.length > 3 ? `${labels.length} languages` : labels.join(", ")}
          </summary>
          <div className="mt-1 grid max-h-48 gap-1 overflow-y-auto rounded-md border border-input p-2 text-xs">
            {languages.map(({ code, label }) => {
              const checked = selected.includes(code);
              return (
                <label key={code} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={checked}
                    disabled={checked && selected.length === 1}
                    onChange={() =>
                      setLanguages(
                        checked ? selected.filter((item) => item !== code) : [...selected, code],
                      )
                    }
                  />
                  {label}
                </label>
              );
            })}
          </div>
        </details>
      }
    />
  );
}

function VocabularyField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-2 px-3.5 py-3">
      <label className="block text-[0.8125rem] font-medium text-foreground">
        {label}
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={3}
          placeholder={"worktree\ncommit = коміт, комміт"}
          className={`${settingsControl} mt-2 h-auto w-full resize-y py-1.5`}
        />
      </label>
    </div>
  );
}

export function VoiceVocabulary() {
  const { snapshot } = useSyncExternalStore(daemon.subscribe, daemon.getState);
  const [selected, setSelected] = useState("");
  const voice = useVoice();
  const project =
    snapshot.projects.find(({ name }) => name === selected)?.name ?? snapshot.projects[0]?.name;
  return (
    <SettingsSection title="Vocabulary" id="custom-words">
      <SettingsNote>
        Enter one term per line. Use an equals sign to add comma-separated pronunciations or
        spellings, for example “commit = коміт, комміт”.
      </SettingsNote>
      <VocabularyField
        label="Personal words"
        value={voice.customWords}
        onChange={voice.setCustomWords}
      />
      {project && (
        <>
          <SettingsRow
            title="Project"
            description="Project words apply only when dictating in this project."
            control={
              <select
                className={settingsControl}
                aria-label="Vocabulary project"
                value={project}
                onChange={(event) => setSelected(event.target.value)}
              >
                {snapshot.projects.map(({ name }) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            }
          />
          <VocabularyField
            label="Project words"
            value={projectVocabulary(voice.projectWords, project)}
            onChange={(words) => voice.setProjectWords(project, words)}
          />
        </>
      )}
    </SettingsSection>
  );
}
