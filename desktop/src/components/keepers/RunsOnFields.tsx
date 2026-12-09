import { type KeeperRunsOn, runsOnOptions } from "@/lib/keeperRunsOn";
import { usePickerAgents, usePickerOptions } from "@/lib/pickerPreferences";
import type { AgentConfig, ConfigOption } from "@/protocol";

export const SELECT =
  "bg-deep-surface h-7 w-full rounded-md border px-2 text-[13px] outline-none focus:ring-1 focus:ring-ring disabled:opacity-50";

function Choice({
  label,
  value,
  unset,
  option,
  onChange,
}: {
  label: string;
  value: string | undefined;
  unset: string;
  option: ConfigOption | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const choices = option?.options ?? [];
  const extra = value && !choices.some((choice) => choice.value === value) ? [value] : [];
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <select
        aria-label={label}
        className={SELECT}
        value={value ?? ""}
        disabled={choices.length === 0 && extra.length === 0}
        onChange={(event) => onChange(event.target.value || undefined)}
      >
        <option value="">{unset}</option>
        {extra.map((raw) => (
          <option key={raw} value={raw}>
            {raw}
          </option>
        ))}
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The harness, model and effort selects for a keeper; the model and effort
 * lists follow the picked harness.
 * @param agents The configured agents.
 * @param value The values picked so far.
 * @param onChange Called with the next values.
 * @returns The selects.
 */
export function RunsOnFields({
  agents,
  value,
  onChange,
}: {
  agents: readonly AgentConfig[];
  value: KeeperRunsOn;
  onChange: (next: KeeperRunsOn) => void;
}) {
  const enabled = usePickerAgents(agents);
  const unknown = value.agent && !enabled.some((agent) => agent.id === value.agent);
  const configured = agents.find((agent) => agent.id === value.agent);
  const modelOptions = usePickerOptions(value.agent, configured?.models);
  const options = runsOnOptions(
    configured ? [{ ...configured, models: modelOptions }] : [],
    value.agent,
  );
  return (
    <>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Harness
        <select
          aria-label="Harness"
          className={SELECT}
          value={value.agent ?? ""}
          onChange={(event) => onChange({ agent: event.target.value || undefined })}
        >
          <option value="">Task's agent</option>
          {unknown && (
            <option disabled value={value.agent}>
              {value.agent}
            </option>
          )}
          {enabled.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.displayName}
            </option>
          ))}
        </select>
      </label>
      {value.agent && (
        <Choice
          label="Model"
          unset="Default"
          value={value.model}
          option={options.model}
          onChange={(model) => onChange({ ...value, model })}
        />
      )}
      {value.agent && !options.model && (
        <p className="text-xs text-muted-foreground">Start this harness once to load its models.</p>
      )}
      {value.agent && (options.effort || value.effort) && (
        <Choice
          label="Effort"
          unset="Default"
          value={value.effort}
          option={options.effort}
          onChange={(effort) => onChange({ ...value, effort })}
        />
      )}
    </>
  );
}
