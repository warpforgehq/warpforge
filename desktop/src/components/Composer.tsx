import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { dictationCanFinish, useDictation } from "@/hooks/useDictation";
import { useDictationShortcut } from "@/hooks/useDictationShortcut";
import { type DictationContext, isDesktopShell } from "@/lib/dictation";
import { cn } from "@/lib/utils";

import {
  extractFileReferences,
  findMentionAtCaret,
  rankFiles,
  replaceMention,
  splitFileReference,
} from "../lib/composerMentions";
import type { ContextUsage } from "../lib/sessionUsage";
import type {
  CommandInfo,
  FileDiff as FileDiffType,
  ProjectFile,
  PromptSubmission,
} from "../protocol";
import { AttachButton } from "./composer/AttachButton";
import { AttachmentBar } from "./composer/AttachmentBar";
import { ComposerActionButton } from "./composer/ComposerActionButton";
import { ContextUsageIndicator } from "./composer/ContextUsageIndicator";
import { DictationButton } from "./composer/DictationButton";
import { diffAttachment } from "./composer/diffAttachment";
import { FileMentionMenu } from "./composer/FileMentionMenu";
import { SlashCommandMenu } from "./composer/SlashCommandMenu";
import { useComposerAttachments } from "./composer/useComposerAttachments";
import { useComposerDictation } from "./composer/useComposerDictation";
import { useComposerDrop } from "./composer/useComposerDrop";
import { useDraftState } from "./composer/useDraftState";

export interface ComposerAttachment {
  id: string;
  filePath: string;
  status: FileDiffType["status"];
  content: string;
  addedLines: number;
  removedLines: number;
}
/** A pre-formatted block shown as a chip and appended to the message on send —
 *  the composer stays generic and never learns what the context is about. An
 *  optional image rides inside the same chip and is sent as an attachment. */
export interface ContextChip {
  id: string;
  label: string;
  body: string;
  image?: { name: string; base64: string };
}
export interface ComposerHandle {
  attachDiff: (file: FileDiffType, formattedContent: string) => void;
  attachContext: (chip: ContextChip) => void;
  setContextImage: (id: string, image: { name: string; base64: string }) => void;
  appendDraft: (text: string) => void;
  /** Insert text at the caret, replacing any selection. */
  insertText: (text: string) => void;
  submit: () => void;
}
const EMPTY_COMMANDS: CommandInfo[] = [];
const EMPTY_FILES: ProjectFile[] = [];

export const Composer = forwardRef<
  ComposerHandle,
  {
    onSend: (submission: PromptSubmission) => void | Promise<void>;
    onCancel?: () => void | Promise<void>;
    commands?: CommandInfo[];
    files?: ProjectFile[];
    filesLoading?: boolean;
    imageSupported?: boolean;
    placeholder?: string;
    disabled?: boolean;
    toolbar?: React.ReactNode;
    initialValue?: string;
    /** Persists unsent text under this key across unmount and reload. */
    draftKey?: string;
    onDraftChange?: (text: string) => void;
    hideSendButton?: boolean;
    voice?: DictationContext;
    onDictationPendingChange?: (pending: boolean) => void;
    compact?: boolean;
    contextUsage?: ContextUsage;
    className?: string;
  }
>(
  (
    {
      onSend,
      onCancel,
      commands = EMPTY_COMMANDS,
      files = EMPTY_FILES,
      filesLoading = false,
      imageSupported = false,
      placeholder = "Message or steer the agent…",
      disabled = false,
      toolbar,
      initialValue = "",
      draftKey,
      onDraftChange,
      hideSendButton = false,
      voice,
      onDictationPendingChange,
      compact = false,
      contextUsage,
      className,
    },
    ref,
  ) => {
    const [value, setValue] = useDraftState(draftKey, initialValue);
    const [caret, setCaret] = useState(0);
    const [menuIndex, setMenuIndex] = useState(0);
    const [diffs, setDiffs] = useState<ComposerAttachment[]>([]);
    const [contexts, setContexts] = useState<ContextChip[]>([]);
    const [sending, setSending] = useState(false);
    const [stopping, setStopping] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const textRef = useRef<HTMLTextAreaElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const sendActionRef = useRef<(dictatedDraft?: string) => void>(() => {});
    // One error line, one owner: attaching a file, sending and stopping all
    // report through the same state, so neither can leave the other's message
    // stranded under an unrelated action.
    const {
      addFiles,
      attachments,
      clear: clearAttachments,
      error,
      remove: removeAttachment,
      setError,
    } = useComposerAttachments();

    const removeDiff = useCallback((id: string) => {
      setDiffs((prev) => prev.filter((diff) => diff.id !== id));
    }, []);

    const removeContext = useCallback((id: string) => {
      setContexts((prev) => prev.filter((c) => c.id !== id));
    }, []);

    const attach = useCallback(
      (incoming: File[]) => void addFiles(incoming, { imageSupported }),
      [addFiles, imageSupported],
    );

    const openFilePicker = useCallback(() => {
      inputRef.current?.click();
    }, []);

    const insertText = useComposerDictation({ textRef, value, setValue, setCaret, onDraftChange });

    const voiceEnabled = !!voice && isDesktopShell();
    const dictation = useDictation(
      (text, submit) => {
        if (!voiceEnabled || disabled) return;
        const next = text.trim() ? insertText(text) : (textRef.current?.value ?? value);
        if (submit) sendActionRef.current(next);
      },
      voice,
      onDictationPendingChange,
    );
    useDictationShortcut(dictation, voiceEnabled && !disabled && !sending, rootRef);
    const cancelDictation = dictation.cancel;
    useLayoutEffect(() => {
      if (!voiceEnabled || disabled) void cancelDictation("navigation");
    }, [cancelDictation, disabled, voiceEnabled]);
    const dictationPending = dictationCanFinish(dictation.phase);
    const dictationBusy = dictation.phase.kind === "cancelling";
    useImperativeHandle(ref, () => ({
      attachDiff(file, formattedContent) {
        setDiffs((prev) => [...prev, diffAttachment(file, formattedContent)]);
        textRef.current?.focus();
      },
      attachContext(chip) {
        setContexts((prev) => [...prev, chip]);
        textRef.current?.focus();
      },
      setContextImage(id, image) {
        // A screenshot only helps an agent that reads images; a text-only agent
        // keeps the chip without one.
        if (!imageSupported) return;
        setContexts((prev) => prev.map((c) => (c.id === id ? { ...c, image } : c)));
      },
      appendDraft(text) {
        setValue((prev) => {
          const sep = prev.length > 0 ? "\n\n" : "";
          return `${prev}${sep}${text}`;
        });
        requestAnimationFrame(() => {
          const el = textRef.current;
          if (!el) return;
          el.focus();
          const pos = el.value.length;
          el.setSelectionRange(pos, pos);
        });
      },
      insertText,
      submit() {
        sendActionRef.current();
      },
    }));

    useLayoutEffect(() => {
      const el = textRef.current;
      if (!el) return;
      const fit = () => {
        el.style.height = "auto";
        el.style.height = `${Math.min(el.scrollHeight, compact ? 180 : 220)}px`;
      };
      fit();
      // The resizable pane around the composer takes its width in its own
      // layout effect, which runs after this one — the first measurement here
      // happens at zero width and wraps every word onto its own line.
      let measured = el.clientWidth;
      const watch = new ResizeObserver(() => {
        if (el.clientWidth === measured) return;
        measured = el.clientWidth;
        fit();
      });
      watch.observe(el);
      return () => watch.disconnect();
    }, [compact, value]);

    const mention = findMentionAtCaret(value, caret);
    const mentionMatches = mention ? rankFiles(files, mention.query).slice(0, 30) : [];
    const mentionOpen = !!mention && !value.startsWith("/");
    const slash =
      !mentionOpen && value.startsWith("/") && !value.includes(" ")
        ? value.slice(1).toLowerCase()
        : null;
    const commandMatches =
      slash !== null ? commands.filter((c) => c.name.toLowerCase().startsWith(slash)) : [];
    const slashOpen = commandMatches.length > 0;
    useEffect(() => setMenuIndex(0), [value]);

    const fileSet = useMemo(() => new Set(files.map((file) => file.path)), [files]);
    const drop = useComposerDrop({ textRef, value, setValue, setCaret, fileSet, attach });

    async function send(dictatedDraft?: string) {
      if (disabled || sending) return;
      if (dictatedDraft === undefined && dictation.finishForSend()) return;
      const draft = dictatedDraft ?? value;
      const text = draft.trim();
      if (!text && diffs.length === 0 && attachments.length === 0 && contexts.length === 0) return;
      const fileAttachments = extractFileReferences(draft)
        .map(splitFileReference)
        .filter((fileRef) => fileSet.has(fileRef.path));
      const parts = text ? [text] : [];
      diffs.forEach((diff) => parts.push(`\`\`\`diff\n${diff.content}\n\`\`\``));
      contexts.forEach((c) => parts.push(c.body));
      setSending(true);
      setError(null);
      try {
        await onSend({
          text: parts.join("\n\n"),
          attachments: [
            ...fileAttachments.map((fileRef) => ({
              type: "file" as const,
              path: fileRef.path,
              ...(fileRef.range ? { range: fileRef.range } : {}),
            })),
            ...attachments.map((attachment) => attachment.attachment),
            ...contexts
              .filter((c) => c.image)
              .map((c) => ({
                type: "image" as const,
                name: c.image!.name,
                mimeType: "image/png" as const,
                data: c.image!.base64,
              })),
          ],
        });
        setValue("");
        setDiffs([]);
        setContexts([]);
        clearAttachments();
        setCaret(0);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Message could not be sent.");
      } finally {
        setSending(false);
      }
    }

    async function stop() {
      if (!onCancel || stopping) return;
      setStopping(true);
      setError(null);
      try {
        await onCancel();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Task could not be stopped.");
      } finally {
        setStopping(false);
      }
    }

    useLayoutEffect(() => {
      sendActionRef.current = (draft) => void send(draft);
    });

    const pickFile = (path: string) => {
      if (!mention) return;
      const result = replaceMention(value, mention, path);
      setValue(result.value);
      setCaret(result.caret);
      requestAnimationFrame(() => {
        textRef.current?.focus();
        textRef.current?.setSelectionRange(result.caret, result.caret);
      });
    };
    const pickCommand = (command: CommandInfo) => {
      const next = `/${command.name} `;
      setValue(next);
      setCaret(next.length);
      textRef.current?.focus();
    };

    const onKeyDown = (event: React.KeyboardEvent) => {
      // ⌘⇧I predates the general attach button; keep it as an alias.
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        ["a", "i"].includes(event.key.toLowerCase())
      ) {
        event.preventDefault();
        openFilePicker();
        return;
      }
      const open = mentionOpen || slashOpen;
      const length = mentionOpen ? mentionMatches.length : commandMatches.length;
      if (open) {
        if (event.key === "Escape") {
          event.preventDefault();
          setCaret(-1);
          return;
        }
        if (length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          setMenuIndex((i) => (i + (event.key === "ArrowDown" ? 1 : length - 1)) % length);
          return;
        }
        if (
          length &&
          (event.key === "Tab" || (event.key === "Enter" && !event.metaKey && !event.ctrlKey))
        ) {
          event.preventDefault();
          if (mentionOpen) {
            pickFile(mentionMatches[menuIndex].path);
          } else {
            pickCommand(commandMatches[menuIndex]);
          }
          return;
        }
      }
      if (
        !hideSendButton &&
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        event.preventDefault();
        void send();
      }
    };

    const hasSubmission = !!(value.trim() || diffs.length || attachments.length || contexts.length);
    const canSend = (hasSubmission || dictationPending) && !disabled && !sending && !dictationBusy;
    const action =
      onCancel && !hasSubmission && !dictationPending && !dictationBusy ? "stop" : "send";
    return (
      <div
        ref={rootRef}
        className={cn("relative", compact ? "p-1.5" : "p-2", className)}
        {...drop.handlers}
      >
        {mentionOpen && (
          <FileMentionMenu
            files={mentionMatches}
            activeIndex={Math.min(menuIndex, Math.max(mentionMatches.length - 1, 0))}
            loading={filesLoading}
            onActive={setMenuIndex}
            onPick={(file) => pickFile(file.path)}
          />
        )}
        {slashOpen && (
          <SlashCommandMenu
            commands={commandMatches}
            menuIndex={menuIndex}
            onPick={pickCommand}
            onHover={setMenuIndex}
          />
        )}
        <div className="bg-deep-surface relative flex flex-col rounded-lg border border-input transition-colors focus-within:border-ring">
          {drop.dragging && (
            <div className="absolute inset-0 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background/90 text-sm font-medium">
              {drop.refDrag ? "Drop to attach file as context" : "Drop files to attach"}
            </div>
          )}
          {(diffs.length > 0 || attachments.length > 0 || contexts.length > 0) && (
            <AttachmentBar
              diffs={diffs}
              attachments={attachments}
              contexts={contexts}
              onRemoveDiff={removeDiff}
              onRemoveAttachment={removeAttachment}
              onRemoveContext={removeContext}
            />
          )}
          <textarea
            ref={textRef}
            rows={compact ? 1 : 2}
            value={value}
            disabled={disabled || sending}
            onChange={(e) => {
              setValue(e.target.value);
              onDraftChange?.(e.target.value);
              setCaret(e.target.selectionStart);
            }}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            onClick={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyUp={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              const pasted = [...(e.clipboardData?.files ?? [])];
              if (pasted.length === 0) return;
              e.preventDefault();
              attach(pasted);
            }}
            placeholder={diffs.length || attachments.length ? "Add a message…" : placeholder}
            className={cn(
              "resize-none bg-transparent px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-none disabled:opacity-50",
              compact ? "max-h-[180px] min-h-[52px] py-2" : "max-h-[220px] min-h-[76px] py-2.5",
            )}
          />
          {error && (
            <div role="alert" className="px-3 pb-1 text-[13px] text-destructive">
              {error}
            </div>
          )}
          <div className="flex items-center gap-1.5 px-2 pb-2 text-[11px] text-muted-foreground">
            {toolbar && <div className="flex flex-wrap items-center gap-1">{toolbar}</div>}
            <input
              ref={inputRef}
              type="file"
              className="hidden"
              multiple
              onChange={(e) => {
                attach([...(e.currentTarget.files ?? [])]);
                e.currentTarget.value = "";
              }}
            />
            <AttachButton disabled={disabled || sending} onClick={openFilePicker} />
            <div className="ml-auto shrink-0">
              {contextUsage && contextUsage.size > 0 ? (
                <ContextUsageIndicator usage={contextUsage} />
              ) : (
                <span>⇧↵ newline</span>
              )}
            </div>
            {voiceEnabled && (
              <DictationButton dictation={dictation} disabled={disabled || sending} />
            )}
            {!hideSendButton && (
              <ComposerActionButton
                action={action}
                disabled={(action === "send" && !canSend) || stopping}
                sendActionRef={sendActionRef}
                onStop={() => void stop()}
                stopping={stopping}
              />
            )}
          </div>
        </div>
      </div>
    );
  },
);
