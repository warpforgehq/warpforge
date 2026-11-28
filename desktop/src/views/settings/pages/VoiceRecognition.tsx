import { useState, useSyncExternalStore } from "react";

import { daemon } from "@/daemon";
import { projectVocabulary, useVoice } from "@/store/voice";

import { settingsControl, SettingsNote, SettingsRow, SettingsSection } from "../primitives";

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
