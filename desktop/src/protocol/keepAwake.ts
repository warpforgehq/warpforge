/** Keeping the Mac awake while agents work (mirrors Rust). */
export interface KeepAwakeSettings {
  /** Prevent idle sleep while any agent is running a turn. */
  enabled: boolean;
}
