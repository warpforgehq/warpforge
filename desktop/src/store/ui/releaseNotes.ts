import type { UiSlice } from "./types";

/** An update about to be installed, kept so its notes can be shown offline after the restart. */
export interface PendingRelease {
  version: string;
  /** Version that was running when the update was installed. */
  fromVersion?: string;
  notes: string;
}

export interface ReleaseNotesState {
  /** Last version whose "What's new" was shown after a restart into it. */
  lastSeenReleaseVersion: string | null;
  pendingRelease: PendingRelease | null;
  setPendingRelease: (release: PendingRelease) => void;
  markReleaseSeen: (version: string) => void;
}

export const createReleaseNotesSlice: UiSlice<ReleaseNotesState> = (set) => ({
  lastSeenReleaseVersion: null,
  pendingRelease: null,
  setPendingRelease: (pendingRelease) => set({ pendingRelease }),
  markReleaseSeen: (version) => set({ lastSeenReleaseVersion: version, pendingRelease: null }),
});
