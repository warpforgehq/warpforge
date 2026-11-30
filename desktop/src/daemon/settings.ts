import type { DesktopPrefs } from "@/lib/settingsBundle/desktopPrefs";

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
  };
}
