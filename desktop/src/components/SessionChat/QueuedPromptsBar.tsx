import { Clock3, Pencil, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { PromptAttachmentSummary, QueuedPrompt } from "@/protocol";

import { daemon } from "../../daemon";

const LABEL: Record<QueuedPrompt["initiator"], string> = {
  automation: "Scheduled run",
  keeper: "Keepers",
  peer: "Peer message",
  system: "Warpforge",
  user: "You",
};

/** The daemon's refusal when an edit or remove lost the race with the queue
 *  draining — the message is no longer a queue entry, so there is nothing to
 *  change. Shown as a short "Already sent" rather than the raw sentence. */
function isAlreadySent(cause: unknown): boolean {
  return cause instanceof Error && cause.message.includes("already sent");
}

function summaryLabel(attachment: PromptAttachmentSummary): string {
  switch (attachment.type) {
    case "file":
      return attachment.path;
    case "image":
      return attachment.name;
    case "document":
      return attachment.name;
  }
}

/**
 * Messages the daemon is holding until the agent finishes its turn. They are
 * not in the conversation yet — this stack is the only place they exist, so it
 * shows each one in full rather than a count.
 *
 * The send action interrupts the running turn for the user's queued messages.
 * Keep it separate from each message's edit and remove controls.
 */
export function QueuedPromptsBar({ taskId, queued }: { taskId: string; queued: QueuedPrompt[] }) {
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  // A message that leaves the queue — dispatched, removed here, or removed
  // from another window — must not leave a stale editor open behind it.
  useEffect(() => {
    if (editing && !queued.some((message) => message.id === editing)) {
      setEditing(null);
    }
  }, [editing, queued]);

  const sendNow = useCallback(async () => {
    setSending(true);
    try {
      await daemon.request("session.interrupt", { task_id: taskId });
    } catch (cause) {
      // The daemon refuses when the queue drained first, which is exactly the
      // case where silence would read as a dead button.
      toast.error(cause instanceof Error ? cause.message : "Could not send the waiting messages");
    } finally {
      setSending(false);
    }
  }, [taskId]);

  const requeue = useCallback(
    async (message: QueuedPrompt) => {
      try {
        await daemon.request("session.prompt", {
          task_id: taskId,
          text: message.text,
          attachments: [],
        });
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : "Could not put the message back");
      }
    },
    [taskId],
  );

  const remove = useCallback(
    async (message: QueuedPrompt) => {
      try {
        await daemon.request("session.removeQueued", {
          task_id: taskId,
          queued_id: message.id,
        });
      } catch (cause) {
        if (isAlreadySent(cause)) {
          toast.error("Already sent");
          return;
        }
        toast.error(cause instanceof Error ? cause.message : "Could not remove the message");
        return;
      }
      // Removing a peer message refuses it; re-sending its text as the user's own
      // would misattribute it, so there is no undo.
      toast.success(
        "Queued message removed",
        message.initiator === "peer"
          ? undefined
          : { action: { label: "Undo", onClick: () => void requeue(message) } },
      );
    },
    [requeue, taskId],
  );

  const save = useCallback(
    async (message: QueuedPrompt) => {
      try {
        await daemon.request("session.editQueued", {
          task_id: taskId,
          queued_id: message.id,
          text: draft,
        });
        setEditing(null);
      } catch (cause) {
        if (isAlreadySent(cause)) {
          toast.error("Already sent");
          setEditing(null);
          return;
        }
        toast.error(cause instanceof Error ? cause.message : "Could not save the message");
      }
    },
    [draft, taskId],
  );

  if (queued.length < 1) return null;
  // The daemon only edits and force-sends the user's own messages.
  const canSendNow = queued.some((message) => message.initiator === "user");
  const single = queued.length === 1;
  const inline = single && canSendNow && !queued[0].attachments?.length;

  return (
    <section aria-label="Queued messages" className="@container mx-3 mt-1.5 min-w-0 shrink-0">
      <div
        className={cn(
          "grid grid-cols-[1fr_auto] items-start gap-x-2 gap-y-1 rounded-md border border-border bg-secondary/25 px-2.5 py-1.5 text-[13px]",
          inline && "@min-[28rem]:grid-cols-[auto_minmax(0,1fr)_auto]",
        )}
      >
        <div className="flex h-6 items-center gap-2 font-medium text-warn">
          <Clock3 aria-hidden className="size-3.5 shrink-0" />
          <span>{single ? "Queued" : `${queued.length} queued`}</span>
        </div>
        {canSendNow && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="col-end-[-1] row-start-1 h-6 px-2 text-xs"
            title="Interrupt the current turn and send your queued messages"
            disabled={sending}
            onClick={sendNow}
          >
            {single ? "Send now" : "Send all now"}
          </Button>
        )}
        <ul
          className={cn(
            "col-span-full max-h-[24vh] min-w-0 divide-y divide-rule overflow-y-auto overscroll-contain",
            inline && "@min-[28rem]:col-span-1 @min-[28rem]:col-start-2 @min-[28rem]:row-start-1",
          )}
        >
          {queued.map((message) => {
            const open = editing === message.id;
            return (
              <li key={message.id} className="py-1 first:pt-0 last:pb-0">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    {message.initiator !== "user" && (
                      <div className="pb-0.5 text-xs font-medium text-muted-foreground">
                        {LABEL[message.initiator]}
                      </div>
                    )}
                    {open ? (
                      <Textarea
                        autoFocus
                        aria-label="Edit queued message"
                        className="my-1 ml-1 min-h-0 w-[calc(100%-0.5rem)] resize-none px-2 py-1 text-[13px]"
                        rows={2}
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.preventDefault();
                            setEditing(null);
                          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                            event.preventDefault();
                            void save(message);
                          }
                        }}
                      />
                    ) : (
                      <p className="whitespace-pre-wrap py-0.5 leading-5 [overflow-wrap:anywhere]">
                        {message.text}
                      </p>
                    )}
                    {message.attachments && message.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1">
                        {message.attachments.map((attachment) => (
                          <span
                            key={`${attachment.type}:${summaryLabel(attachment)}`}
                            title={summaryLabel(attachment)}
                            className="max-w-full truncate rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
                          >
                            {summaryLabel(attachment)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground [&_button]:focus-visible:ring-inset [&_button]:focus-visible:ring-offset-0">
                    {open ? (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5 text-xs"
                          onClick={() => void save(message)}
                        >
                          Save
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5 text-xs"
                          onClick={() => setEditing(null)}
                        >
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <>
                        {message.initiator === "user" && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            aria-label="Edit queued message"
                            title="Edit"
                            onClick={() => {
                              setDraft(message.text);
                              setEditing(message.id);
                            }}
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          aria-label="Remove queued message"
                          title="Remove"
                          onClick={() => void remove(message)}
                        >
                          <X className="size-3.5" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
