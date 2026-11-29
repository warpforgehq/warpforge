import { useEffect, useSyncExternalStore } from "react";

import { ReleaseNotes } from "@/components/ReleaseNotes";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { updater } from "@/lib/updater";
import { useReleaseHistory } from "@/lib/useReleaseHistory";
import { useUi } from "@/store/ui";
import { useWhatsNew } from "@/store/whatsNew";

/**
 * The "What's new in X.Y.Z" view. Mount once; it also opens itself on the first
 * launch after an update, using the notes saved before installing.
 * @returns The dialog, closed unless a release is being shown.
 */
export function WhatsNewDialog() {
  const release = useWhatsNew((s) => s.release);
  const show = useWhatsNew((s) => s.show);
  const close = useWhatsNew((s) => s.close);
  const markReleaseSeen = useUi((s) => s.markReleaseSeen);
  const { currentVersion, status } = useSyncExternalStore(updater.subscribe, updater.getState);

  useEffect(() => {
    if (status === "unsupported" || currentVersion === "dev") return;
    const { pendingRelease, lastSeenReleaseVersion } = useUi.getState();
    if (pendingRelease?.version !== currentVersion || lastSeenReleaseVersion === currentVersion) {
      return;
    }
    show({
      version: currentVersion,
      fromVersion: pendingRelease.fromVersion ?? lastSeenReleaseVersion ?? undefined,
      notes: pendingRelease.notes,
      afterUpdate: true,
    });
  }, [currentVersion, status, show]);

  const dismiss = () => {
    if (release?.afterUpdate) markReleaseSeen(release.version);
    close();
  };

  const fromVersion = release
    ? (release.fromVersion ?? (release.afterUpdate ? undefined : currentVersion))
    : undefined;
  const history = useReleaseHistory(fromVersion, release?.version ?? "", release?.notes);

  return (
    <Dialog open={release !== null} onOpenChange={(open) => !open && dismiss()}>
      <DialogContent className="flex max-h-[80vh] max-w-2xl flex-col gap-0 p-0">
        {release && (
          <>
            <DialogHeader className="border-b px-6 pb-4 pt-6">
              <DialogTitle>What's new in {release.version}</DialogTitle>
              <DialogDescription>
                {release.afterUpdate
                  ? `Warpforge is now on version ${release.version}.`
                  : `Version ${release.version} is available to install.`}
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-6 py-5">
              <ReleaseNotes version={release.version} notes={release.notes} history={history} />
            </div>
            <DialogFooter className="border-t px-6 py-4">
              <Button onClick={dismiss}>{release.afterUpdate ? "Got it" : "Close"}</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
