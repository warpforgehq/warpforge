import { ChevronRight } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";

import { DICTATION_LANGUAGES, formatBytes } from "@/lib/dictation";
import {
  type GradeLetter,
  grade,
  languageError,
  type ModelGroups,
  type Pick,
  type RatedModel,
  speedLevel,
  DICTATION_SECONDS,
} from "@/lib/dictationModels";
import { cn } from "@/lib/utils";

import { SettingsBadge } from "../primitives";

/** Past this many languages the table shows one combined grade column. */
const MAX_GRADE_COLUMNS = 5;

const PICK_LABELS: Record<Pick, string> = {
  recommended: "Recommended",
  faster: "Faster",
  accurate: "More accurate",
};

const GRADE_TONES: Record<GradeLetter, string> = {
  A: "bg-ok/10 text-ok",
  B: "bg-foreground/[0.06] text-foreground/80",
  C: "bg-foreground/[0.04] text-muted-foreground",
  D: "bg-warn/10 text-warn",
  F: "bg-destructive/10 text-destructive",
};

const cell = "text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground/70";

function languageName(code: string): string {
  return DICTATION_LANGUAGES.find((l) => l.code === code)?.label ?? code.toUpperCase();
}

function GradeChip({ error, title }: { error: number | undefined; title: string }) {
  if (error === undefined) {
    return (
      <span title={title} aria-label={title} className="text-[0.75rem] text-muted-foreground/50">
        —
      </span>
    );
  }
  const { letter, label } = grade(error);
  return (
    <span
      title={title}
      aria-label={`${title}: ${label}`}
      className={cn(
        "inline-flex h-[1.125rem] min-w-[1.75rem] items-center justify-center rounded px-1 text-[0.6875rem] font-semibold tabular-nums",
        GRADE_TONES[letter],
      )}
    >
      {label}
    </span>
  );
}

function languageTitle(rated: RatedModel, code: string): string {
  const error = languageError(rated.model, code);
  if (rated.missing.includes(code)) return `${languageName(code)}: not supported`;
  if (error === undefined) return `${languageName(code)}: not rated`;
  return `${languageName(code)}: ${error.toFixed(1)}% word error rate`;
}

function SpeedBars({ wait }: { wait: number | undefined }) {
  if (wait === undefined) return <span className="text-[0.75rem] text-muted-foreground/50">—</span>;
  const level = speedLevel(wait);
  const title = `About ${wait.toFixed(1)} s for ${DICTATION_SECONDS} s of speech`;
  return (
    <span role="img" aria-label={title} title={title} className="flex h-3 items-end gap-0.5">
      {[0.375, 0.5, 0.625, 0.75].map((height, i) => (
        <span
          key={height}
          style={{ height: `${height}rem` }}
          className={cn(
            "w-[0.1875rem] rounded-sm",
            i < level ? "bg-foreground/70" : "bg-foreground/15",
          )}
        />
      ))}
    </span>
  );
}

interface TableProps {
  languages: string[];
  groups: ModelGroups;
  activeModel: string;
  renderAction: (rated: RatedModel) => ReactNode;
}

function gridStyle(columns: number): CSSProperties {
  return { gridTemplateColumns: `minmax(0,1fr) repeat(${columns}, 2.25rem) 3rem 4rem 9.5rem` };
}

function Row({
  rated,
  languages,
  activeModel,
  renderAction,
}: { rated: RatedModel } & Omit<TableProps, "groups">) {
  const combined = languages.length > MAX_GRADE_COLUMNS;
  const { model } = rated;
  return (
    <div
      data-model-row={model.id}
      style={gridStyle(combined ? 1 : languages.length)}
      className="grid items-center gap-x-2 px-3.5 py-2"
    >
      <div
        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
        title={model.description}
      >
        <span className="truncate text-[0.8125rem] font-medium text-foreground">{model.label}</span>
        {rated.picks.map((pick) => (
          <SettingsBadge key={pick}>{PICK_LABELS[pick]}</SettingsBadge>
        ))}
        {model.installed && model.id === activeModel && <SettingsBadge>In use</SettingsBadge>}
      </div>
      {combined ? (
        <span className="flex justify-center">
          <GradeChip
            error={rated.error}
            title={
              rated.missing.length
                ? `Not supported: ${rated.missing.map(languageName).join(", ")}`
                : "All your languages"
            }
          />
        </span>
      ) : (
        languages.map((code) => (
          <span key={code} className="flex justify-center">
            <GradeChip error={languageError(model, code)} title={languageTitle(rated, code)} />
          </span>
        ))
      )}
      <span className="flex justify-center">
        <SpeedBars wait={rated.wait} />
      </span>
      <span className="text-right text-[0.75rem] tabular-nums text-muted-foreground">
        {formatBytes(model.sizeBytes)}
      </span>
      <div className="flex justify-end">{renderAction(rated)}</div>
    </div>
  );
}

function GroupHeading({ children }: { children: ReactNode }) {
  return <div className={cn(cell, "px-3.5 pb-1 pt-3 normal-case tracking-normal")}>{children}</div>;
}

/**
 * Speech models graded for the preferred languages, in installed / supported / missing groups.
 * @param props preferred languages, the ranked groups, the model in use and the row action
 * @returns the table rows; the missing group starts collapsed
 */
export function ModelTable({ languages, groups, activeModel, renderAction }: TableProps) {
  const [showMissing, setShowMissing] = useState(false);
  const combined = languages.length > MAX_GRADE_COLUMNS;
  const rows = (list: RatedModel[]) =>
    list.map((rated) => (
      <Row
        key={rated.model.id}
        rated={rated}
        languages={languages}
        activeModel={activeModel}
        renderAction={renderAction}
      />
    ));
  const section = (label: string, list: RatedModel[]) =>
    list.length > 0 && (
      <div role="group" aria-label={label}>
        <GroupHeading>{label}</GroupHeading>
        {rows(list)}
      </div>
    );

  return (
    <div className="py-1">
      <div
        style={gridStyle(combined ? 1 : languages.length)}
        className="grid items-center gap-x-2 px-3.5 pt-2"
        aria-hidden
      >
        <span className={cell}>Model</span>
        {combined ? (
          <span className={cn(cell, "text-center")}>All</span>
        ) : (
          languages.map((code) => (
            <span key={code} className={cn(cell, "text-center")} title={languageName(code)}>
              {code}
            </span>
          ))
        )}
        <span className={cn(cell, "text-center")}>Speed</span>
        <span className={cn(cell, "text-right")}>Size</span>
        <span />
      </div>
      {section("On this Mac", groups.installed)}
      {section("For your languages", groups.forYou)}
      {groups.missing.length > 0 && (
        <div role="group" aria-label="Missing a language">
          <button
            type="button"
            aria-expanded={showMissing}
            onClick={() => setShowMissing((open) => !open)}
            className={cn(
              cell,
              "flex items-center gap-1 px-3.5 pb-1 pt-3 normal-case tracking-normal hover:text-foreground",
            )}
          >
            <ChevronRight
              className={cn("size-3 transition-transform", showMissing && "rotate-90")}
              aria-hidden
            />
            Missing a language ({groups.missing.length})
          </button>
          {showMissing && rows(groups.missing)}
        </div>
      )}
    </div>
  );
}
