import { create } from "zustand";

/** Release shown in the "What's new" view. */
export interface WhatsNewRelease {
  version: string;
  /** Version the user ran before this one, so the whole range can be shown. */
  fromVersion?: string;
  notes?: string;
  /** Shown after restarting into this version; dismissing marks it seen. */
  afterUpdate?: boolean;
}

interface WhatsNewState {
  release: WhatsNewRelease | null;
  show: (release: WhatsNewRelease) => void;
  close: () => void;
}

/** Session-only: which release the "What's new" view is open on, if any. */
export const useWhatsNew = create<WhatsNewState>()((set) => ({
  release: null,
  show: (release) => set({ release }),
  close: () => set({ release: null }),
}));
