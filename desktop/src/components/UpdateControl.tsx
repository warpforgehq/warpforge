import { Download, ExternalLink, LoaderCircle, RefreshCw, Sparkles } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { externalChangelogUrl, openExternalLink } from "@/lib/externalLinks";
import { updater } from "@/lib/updater";
import { useWhatsNew } from "@/store/whatsNew";

import { WhatsNewDialog } from "./WhatsNewDialog";

interface UpdateControlProps {
  daemonConnected: boolean;
}

export default function UpdateControl({ daemonConnected }: UpdateControlProps) {
  const state = useSyncExternalStore(updater.subscribe, updater.getState);
  const [open, setOpen] = useState(false);
  const showWhatsNew = useWhatsNew((s) => s.show);

  useEffect(() => {
    void updater.initialize();
  }, []);

  // The updater owns the schedule; the only thing the control decides is when
  // it may start, which is once the daemon it has to hand off to is there.
  useEffect(() => {
    if (!daemonConnected) return;
    updater.startAutoCheck();
  }, [daemonConnected]);

  if (state.status === "unsupported") return null;

  const { nextVersion } = state;
  const busy = ["checking", "downloading", "installing"].includes(state.status);
  const updateReady = state.status === "ready" || state.status === "installing";
  const hasUpdate = ["available", "downloading", "ready", "installing"].includes(state.status);

  return (
    <>
      <Button
        aria-label="App updates"
        className="relative size-7"
        onClick={() => setOpen(true)}
        size="icon"
        title="App updates"
        type="button"
        variant="ghost"
      >
        {busy ? <LoaderCircle className="animate-spin" /> : <Download />}
        {hasUpdate && (
          <span className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary" />
        )}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Warpforge updates</DialogTitle>
            <DialogDescription>
              You are running version {state.currentVersion}. Updates include both the desktop app
              and its matching daemon.
            </DialogDescription>
          </DialogHeader>

          {state.status === "upToDate" && <p className="text-sm">Warpforge is up to date.</p>}
          {hasUpdate && (
            <div className="space-y-3 text-sm">
              <p className="font-medium">Version {state.nextVersion} is available.</p>
              {nextVersion && (
                <Button
                  onClick={() => {
                    setOpen(false);
                    showWhatsNew({ version: nextVersion, notes: state.notes });
                  }}
                  variant="outline"
                >
                  <Sparkles /> What's new in {nextVersion}
                </Button>
              )}
              {state.status === "downloading" && (
                <p className="text-muted-foreground">
                  Downloading
                  {state.progress === undefined ? "…" : ` ${Math.round(state.progress)}%`}
                </p>
              )}
              {updateReady && (
                <p className="text-muted-foreground">
                  Ready to install. If agents, terminals or services are running, Warpforge asks
                  before stopping them.
                </p>
              )}
            </div>
          )}
          {state.error && (
            <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
              {state.error}
            </p>
          )}

          <DialogFooter>
            {(state.status === "idle" ||
              state.status === "upToDate" ||
              state.status === "error") && (
              <Button
                disabled={busy || !daemonConnected}
                onClick={() => void updater.check()}
                variant="outline"
              >
                <RefreshCw /> Check for updates
              </Button>
            )}
            {state.status === "available" && (
              <Button onClick={() => void updater.download()}>
                <Download /> Download update
              </Button>
            )}
            {state.status === "ready" && (
              <Button
                onClick={() => {
                  setOpen(false);
                  void updater.installAndRestart();
                }}
              >
                Restart and update
              </Button>
            )}
            {state.status === "installing" && <Button disabled>Preparing safe restart…</Button>}
            <Button onClick={() => void openExternalLink(externalChangelogUrl)} variant="outline">
              <ExternalLink /> View changelog
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <WhatsNewDialog />
    </>
  );
}
