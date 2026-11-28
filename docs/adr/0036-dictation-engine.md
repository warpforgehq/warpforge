# 0036 — Dictation runs every model through one GGUF engine

**Status:** accepted (2026-11-28) · supersedes the whisper-rs dictation engine

## Context

Voice input ran whisper.cpp through `whisper-rs` 0.14. Whisper confuses
Ukrainian and Russian, hallucinates on silence, and needs a GPU to be quick at
large sizes. Working around that took an energy VAD, a per-dictation uk/ru
lock, per-window language switching and a prompt-token budget — all specific to
one model family.

`transcribe-cpp` (Rust bindings for transcribe.cpp, on ggml) loads Whisper,
Parakeet, Silero VAD and a VoxLingua107 language-ID model from GGUF files
behind one API: a `Session` per model, `CancelToken` for abort, capability
probes (`Feature::Vocabulary`, `Feature::ContextPrompt`), and VAD / language-ID
sessions. A spike on Apple silicon transcribed a 38 s Ukrainian clip with
Parakeet Ultra Q8_0 in 0.45 s on Metal (1.3 s on CPU), more accurately than
Whisper Large v3 Turbo; language ID took about 80 ms on CPU and ranked uk 0.83
over ru 0.17 when restricted to uk/ru/en.

## Decisions

**One engine for every model.** `transcribe-cpp` `=0.5.0` with
`transcribe-cpp-sys` pinned to `=0.5.0` replaces `whisper-rs`. Speech, voice
activity and language ID all load through it. *Rejected:* keeping `whisper-rs`
next to it for Whisper models — both statically link their own ggml and the
symbols clash at link time. *Rejected:* ONNX Runtime — a second large native
runtime, per-model glue code, and no shared Metal path with ggml.

**Parakeet Ultra is the default.** It leads on the 25 European languages the
catalog benchmarks cover, Ukrainian and Russian included, and is fast on CPU.
Whisper GGUFs stay in the catalog for other languages. The catalog is bundled
JSON (`dictation/catalog.json`) pinned by repository revision, size and
SHA-256; URLs are built as `resolve/<revision>/<file>` so a download can never
change under a pinned checksum. Earlier `ggml-*.bin` Whisper files are left on
disk but no longer listed; a stored setting naming one migrates to Parakeet
Ultra and Voice settings offer the download.

**Language ID is restricted to the languages the user speaks.** With
Auto-detect, the first ~5 s of speech go to the language-ID model with
`allowed` set to "Languages I speak"; the winner is passed to the speech model
when the model lists it, otherwise the model detects on its own. One spoken
language skips detection. A missing language-ID model falls back to the speech
model's own detection.

**Silero VAD finds speech; long audio is cut at pauses.** The decoded span runs
from just before the first speech to a short tail after the last. Spans up to
40 s decode in one run; longer ones are cut at pause midpoints targeting 30 s.
No speech means no transcription.

**Metal on Apple silicon only.** The `metal` feature is enabled only for
`aarch64-apple-darwin` (ggml-metal init can hang on Intel Macs with AMD GPUs).
A device or memory error on Metal retries once on CPU; the CPU choice sticks
to that model load. Helper models always run on CPU.

## Invariants

- Do not add `whisper-rs` or any other ggml-linking crate to the desktop shell.
- `transcribe-cpp-sys` stays pinned to the exact version the wrapper was
  generated against; 0.5.1 fails the wrapper's load-time version check.
- macOS builds link `libclang_rt.osx.a` (`build.rs`): ggml-metal's
  `@available` checks need `__isPlatformVersionAtLeast` and rustc links with
  `-nodefaultlibs`.
- Native logs go through our own `transcribe_log_set` callback that keeps
  warnings and errors. The crate's `init_logging` forwards to `log`, and the
  app's `env_logger` default drops warnings.
- A language code the speech model does not list must not reach `RunOptions`;
  it fails the run instead of falling back.
- Cancellation only interrupts a run on model families that report
  `Feature::Cancellation`; otherwise the run finishes and its result is
  discarded.
