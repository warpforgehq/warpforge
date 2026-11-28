import { ChevronRight } from "lucide-react";
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";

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
/** Past this many, a table too narrow for a column per language combines them. */
const MAX_NARROW_GRADE_COLUMNS = 3;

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

const NAME_REM = 9;
const LANGUAGE_REM = 1.75;
const SPEED_REM = 2.5;
const SIZE_REM = 3.5;
const ACTION_REM = 4.25;
const GAP_REM = 1.25;
const PADDING_REM = 1.75;

function gridStyle(columns: number): CSSProperties {
  return {
    gridTemplateColumns: `minmax(${NAME_REM}rem,1fr) repeat(${columns + 3}, auto)`,
    columnGap: `${GAP_REM}rem`,
  };
}

function neededRem(columns: number): number {
  const fixed = NAME_REM + SPEED_REM + SIZE_REM + ACTION_REM + PADDING_REM;
  return fixed + columns * LANGUAGE_REM + (columns + 3) * GAP_REM;
}

const subgrid = "col-span-full grid grid-cols-subgrid items-center";

/**
 * Whether the grade columns collapse into one for this many languages.
 * @param languages how many languages are graded
 * @param widthRem width available to the table, in rem
 * @returns true for one combined column
 */
export function combineGrades(languages: number, widthRem: number): boolean {
  if (languages > MAX_GRADE_COLUMNS) return true;
  return languages > MAX_NARROW_GRADE_COLUMNS && widthRem < neededRem(languages);
}

function useWidthRem() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Infinity);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWidth(element.clientWidth / rem);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

function Row({
  rated,
  languages,
  activeModel,
  renderAction,
  combined,
}: { rated: RatedModel; combined: boolean } & Omit<TableProps, "groups">) {
  const { model } = rated;
  const badges = [
    ...rated.picks.map((pick) => PICK_LABELS[pick]),
    ...(model.installed && model.id === activeModel ? ["In use"] : []),
  ];
  return (
    <div data-model-row={model.id} className={cn(subgrid, "py-2")}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span
          className="min-w-0 max-w-full truncate text-[0.8125rem] font-medium text-foreground"
          title={model.description ? `${model.label}: ${model.description}` : model.label}
        >
          {model.label}
        </span>
        {badges.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {badges.map((badge) => (
              <SettingsBadge key={badge}>{badge}</SettingsBadge>
            ))}
          </div>
        )}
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
      <span className="justify-self-end text-[0.75rem] tabular-nums text-muted-foreground">
        {formatBytes(model.sizeBytes)}
      </span>
      <div className="flex justify-end">{renderAction(rated)}</div>
    </div>
  );
}

function GroupHeading({ children }: { children: ReactNode }) {
  return (
    <div className={cn(cell, "col-span-full pb-1 pt-3 normal-case tracking-normal")}>
      {children}
    </div>
  );
}

/**
 * Speech models graded for the preferred languages, in installed / supported / missing groups.
 * @param props preferred languages, the ranked groups, the model in use and the row action
 * @returns the table rows; the missing group starts collapsed
 */
export function ModelTable({ languages, groups, activeModel, renderAction }: TableProps) {
  const [showMissing, setShowMissing] = useState(false);
  const [ref, widthRem] = useWidthRem();
  const combined = combineGrades(languages.length, widthRem);
  const rows = (list: RatedModel[]) =>
    list.map((rated) => (
      <Row
        key={rated.model.id}
        rated={rated}
        languages={languages}
        activeModel={activeModel}
        renderAction={renderAction}
        combined={combined}
      />
    ));
  const section = (label: string, list: RatedModel[]) =>
    list.length > 0 && (
      <div role="group" aria-label={label} className={subgrid}>
        <GroupHeading>{label}</GroupHeading>
        {rows(list)}
      </div>
    );

  return (
    <div
      ref={ref}
      style={gridStyle(combined ? 1 : languages.length)}
      className="grid items-center px-3.5 py-1"
    >
      <div className={cn(subgrid, "pt-2")} aria-hidden>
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
        <span className={cn(cell, "justify-self-center")}>Speed</span>
        <span className={cn(cell, "justify-self-end")}>Size</span>
        <span />
      </div>
      {section("On this Mac", groups.installed)}
      {section("For your languages", groups.forYou)}
      {groups.missing.length > 0 && (
        <div role="group" aria-label="Missing a language" className={subgrid}>
          <button
            type="button"
            aria-expanded={showMissing}
            onClick={() => setShowMissing((open) => !open)}
            className={cn(
              cell,
              "col-span-full flex items-center gap-1 justify-self-start pb-1 pt-3 normal-case tracking-normal hover:text-foreground",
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
