import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { daemon } from "@/daemon";

import { SettingsRow, SettingsSection, Toggle } from "../../primitives";

const QUERY_KEY = ["keepAwake", "settings"];

/** The macOS-only "Keep the Mac awake while agents work" switch. */
export function KeepAwakeSection() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: () => daemon.keepAwakeSettings() });
  const apply = useMutation({
    mutationFn: (enabled: boolean) => daemon.setKeepAwake(enabled),
    onSuccess: (next) => queryClient.setQueryData(QUERY_KEY, next),
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  });

  return (
    <SettingsSection title="Power">
      <SettingsRow
        id="keep-awake"
        title="Keep the Mac awake while agents work"
        description="Prevents idle sleep while an agent works. Closing the lid still puts the Mac to sleep."
        hint="Stays on for a minute after the last agent finishes, so the Mac does not doze off between turns."
        control={
          <Toggle
            id="keep-awake-switch"
            label="Keep the Mac awake while agents work"
            checked={apply.isPending ? apply.variables : (settings.data?.enabled ?? false)}
            disabled={settings.isLoading || apply.isPending}
            onChange={(enabled) => apply.mutate(enabled)}
          />
        }
      />
    </SettingsSection>
  );
}
