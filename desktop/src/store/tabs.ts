import { create } from "zustand";
import { persist } from "zustand/middleware";

/** How many closed tabs ⌘⇧T can bring back. */
const CLOSED_LIMIT = 20;

export interface TabsState {
  /** Task ids, in strip order. Pinned tabs always come first. */
  open: string[];
  /** Most recently closed first. */
  closed: string[];
  /** Task ids whose tabs stay put through bulk closes. */
  pinned: string[];
  /** Tab waiting to enter its inline rename, consumed by that tab. */
  renaming: string | null;
  /**
   * Add a tab for `id` unless it has one.
   * @param id task to show
   * @param after tab to place it right of; appended when absent
   */
  ensure: (id: string, after?: string | null) => void;
  /**
   * Close the tab for `id`.
   * @param id task whose tab closes
   * @returns the neighbour to show next (right, else left), or null
   */
  close: (id: string) => string | null;
  /**
   * Close several tabs at once, never touching pinned ones.
   * @param ids tabs to close, most recently closed first
   */
  closeMany: (ids: string[]) => void;
  /**
   * Move a tab to another slot without crossing the pinned boundary.
   * @param id tab to move
   * @param index destination slot in the current order
   */
  move: (id: string, index: number) => void;
  /**
   * Pin a tab to the left of the strip.
   * @param id tab to pin
   */
  pin: (id: string) => void;
  /**
   * Unpin a tab back into the scrollable strip.
   * @param id tab to unpin
   */
  unpin: (id: string) => void;
  /**
   * Ask a tab to start renaming itself; the tab clears it once it does.
   * @param id task whose tab should rename, or null to clear
   */
  requestRename: (id: string | null) => void;
  /**
   * Reopen the most recently closed tab that still has a task.
   * @param exists whether a task id is still on the board
   * @returns the reopened id, or null
   */
  reopen: (exists: (id: string) => boolean) => string | null;
  /**
   * Drop tabs whose task is gone.
   * @param exists whether a task id is still on the board
   */
  prune: (exists: (id: string) => boolean) => void;
}

export const useTabs = create<TabsState>()(
  persist(
    (set, get) => ({
      open: [],
      closed: [],
      pinned: [],
      renaming: null,
      ensure: (id, after) => {
        const { open, pinned } = get();
        if (open.includes(id)) return;
        const next = [...open];
        const pinnedCount = next.filter((tab) => pinned.includes(tab)).length;
        const at = after ? next.indexOf(after) : -1;
        const index = at < 0 ? next.length : at + 1;
        next.splice(Math.max(index, pinnedCount), 0, id);
        set({ open: next });
      },
      close: (id) => {
        const { open, closed, pinned } = get();
        const at = open.indexOf(id);
        if (at < 0) return null;
        const next = open.filter((tab) => tab !== id);
        set({
          open: next,
          closed: [id, ...closed.filter((tab) => tab !== id)].slice(0, CLOSED_LIMIT),
          pinned: pinned.filter((tab) => tab !== id),
        });
        return next[at] ?? next[at - 1] ?? null;
      },
      closeMany: (ids) => {
        const { open, closed, pinned } = get();
        const closedIds = ids.filter((id) => open.includes(id) && !pinned.includes(id));
        if (closedIds.length === 0) return;
        const closes = new Set(closedIds);
        set({
          open: open.filter((tab) => !closes.has(tab)),
          closed: [...closedIds, ...closed.filter((tab) => !closes.has(tab))].slice(
            0,
            CLOSED_LIMIT,
          ),
        });
      },
      move: (id, index) => {
        const { open, pinned } = get();
        const from = open.indexOf(id);
        if (from < 0) return;
        const isPinned = pinned.includes(id);
        const pinnedCount = open.filter((tab) => pinned.includes(tab)).length;
        const rest = open.filter((tab) => tab !== id);
        const pinnedNow = isPinned ? pinnedCount - 1 : pinnedCount;
        const low = isPinned ? 0 : pinnedNow;
        const high = isPinned ? pinnedNow : rest.length;
        rest.splice(Math.max(low, Math.min(index, high)), 0, id);
        set({ open: rest });
      },
      pin: (id) => {
        const { open, pinned } = get();
        if (!open.includes(id) || pinned.includes(id)) return;
        const pinnedCount = open.filter((tab) => pinned.includes(tab)).length;
        const rest = open.filter((tab) => tab !== id);
        rest.splice(pinnedCount, 0, id);
        set({ open: rest, pinned: [...pinned, id] });
      },
      unpin: (id) => {
        const { open, pinned } = get();
        if (!pinned.includes(id)) return;
        const pinnedCount = open.filter((tab) => pinned.includes(tab)).length;
        const rest = open.filter((tab) => tab !== id);
        rest.splice(pinnedCount - 1, 0, id);
        set({ open: rest, pinned: pinned.filter((tab) => tab !== id) });
      },
      requestRename: (id) => set({ renaming: id }),
      reopen: (exists) => {
        const { open, closed } = get();
        const id = closed.find((tab) => exists(tab) && !open.includes(tab)) ?? null;
        if (!id) return null;
        set({ open: [...open, id], closed: closed.filter((tab) => tab !== id) });
        return id;
      },
      prune: (exists) => {
        const { open, closed, pinned } = get();
        const keptOpen = open.filter(exists);
        const keptClosed = closed.filter(exists);
        const keptPinned = pinned.filter(exists);
        if (
          keptOpen.length !== open.length ||
          keptClosed.length !== closed.length ||
          keptPinned.length !== pinned.length
        ) {
          set({ open: keptOpen, closed: keptClosed, pinned: keptPinned });
        }
      },
    }),
    {
      name: "wf-tabs",
      partialize: (state) => ({ open: state.open, closed: state.closed, pinned: state.pinned }),
      version: 2,
      migrate: (persisted, version) => {
        const state = persisted as { open?: string[]; closed?: string[]; pinned?: string[] };
        if (version < 2) {
          return { open: state.open ?? [], closed: state.closed ?? [], pinned: [] };
        }
        return state;
      },
    },
  ),
);
