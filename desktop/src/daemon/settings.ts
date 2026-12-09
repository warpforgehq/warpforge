import type { DesktopPrefs } from "@/lib/settingsBundle/desktopPrefs";

import type { KeepAwakeSettings } from "../protocol";
import type { CoreClient } from "./client";
import type { Constructor } from "./types";

export function SettingsMethods<T extends Constructor<CoreClient>>(Base: T) {
  return class extends Base {
    get usesDemoSettings(): boolean {
      return this.demoDiff !== null;
    }

    async getDesktopSettings(): Promise<DesktopPrefs> {
      return (await this.request("settings.get", {})) as DesktopPrefs;
    }

    async patchDesktopSettings(desktop: DesktopPrefs, migrateLocalStorage = false): Promise<void> {
      await this.request("settings.patch", { desktop, migrate_local_storage: migrateLocalStorage });
    }

    async subscribeDesktopSettings(): Promise<void> {
      await this.request("settings.subscribe", {});
    }

    async keepAwakeSettings(): Promise<KeepAwakeSettings> {
      return (await this.request("keepAwake.getSettings", {})) as KeepAwakeSettings;
    }

    async setKeepAwake(enabled: boolean): Promise<KeepAwakeSettings> {
      return (await this.request("keepAwake.setSettings", { enabled })) as KeepAwakeSettings;
    }
  };
}
