import { Check, Search } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export interface SearchMenuRow<T> {
  key: string;
  label: string;
  hint?: string;
  value: T;
  disabled?: boolean;
}

/**
 * A dropdown of rows with a search box that matches labels and hints.
 * @param props.trigger The button that opens the menu.
 * @param props.rows Every row, before the search filter.
 * @param props.isSelected Whether a row's value is the current pick.
 * @param props.onSelect Receives the picked row's value.
 * @param props.placeholder The search box's placeholder.
 * @param props.empty The text shown without rows, given whether a search is active.
 * @param props.renderHeader Content above the search box; `resetSearch` clears and refocuses it.
 * @param props.onOpenChange Called when the menu opens or closes.
 * @returns The trigger and its menu.
 */
export function SearchMenu<T>({
  trigger,
  rows,
  isSelected,
  onSelect,
  placeholder,
  empty,
  renderHeader,
  onOpenChange,
}: {
  trigger: ReactElement;
  rows: SearchMenuRow<T>[];
  isSelected: (value: T) => boolean;
  onSelect: (value: T) => void;
  placeholder: string;
  empty: (searching: boolean) => string;
  renderHeader?: (resetSearch: () => void) => ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    // The menu focuses itself on open; the search box has to win after that.
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const resetSearch = () => {
    setSearch("");
    inputRef.current?.focus();
  };

  const needle = search.trim().toLowerCase();
  const visible = needle
    ? rows.filter((row) => (row.label + " " + (row.hint ?? "")).toLowerCase().includes(needle))
    : rows;

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSearch("");
        onOpenChange?.(next);
      }}
    >
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80 p-0">
        {renderHeader?.(resetSearch)}
        <label className="flex items-center gap-2 border-b px-2 py-1.5">
          <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            // Typed letters would otherwise jump focus to a matching item.
            onKeyDown={(event) => {
              if (event.key !== "Escape") event.stopPropagation();
            }}
            placeholder={placeholder}
            aria-label="Search"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
          />
        </label>
        <div className="max-h-72 overflow-y-auto p-1">
          {visible.length === 0 ? (
            <p className="px-2 py-1.5 text-[13px] text-muted-foreground">{empty(!!needle)}</p>
          ) : (
            visible.map((row) => (
              <DropdownMenuItem
                key={row.key}
                disabled={row.disabled}
                className="text-[13px]"
                onSelect={() => onSelect(row.value)}
              >
                <Check
                  aria-hidden
                  className={cn("size-3.5 shrink-0", isSelected(row.value) ? "" : "opacity-0")}
                />
                <span className="min-w-0 flex-1 truncate">{row.label}</span>
                {row.hint && (
                  <span className="max-w-32 shrink-0 truncate text-[11px] text-muted-foreground">
                    {row.hint}
                  </span>
                )}
              </DropdownMenuItem>
            ))
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
