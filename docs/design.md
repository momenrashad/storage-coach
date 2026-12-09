# Storage Coach: design

**Why:** people should understand and clean their own computer without buying a cleaner app.
**What:** an assistant skill that opens a local page: see, learn, choose, clean, report.

## Approaches
- A. Own local page, driven by the assistant (chosen): fits sizes, ticks, reports.
- B. Questions and answers only, no dashboard: does not fit sizes and ticks.
- C. Standalone app: far more work, not the experience asked for.

## Version 1 (Mac only)
- Fixed rules decide what can be removed; the assistant only explains.
- Nothing ticked in advance. Clean checks what is in use, then shows one approval card per item.
- Sizes say "up to"; the result is measured free space before and after.
- Anything in use is skipped. If use cannot be checked, nothing is removed.
- Installers go to the Trash. Caches and rebuildable project parts are deleted (no undo, said on screen).
- Your own files: only large items inside personal folders and virtual computers, to the Trash, after a macOS pop-up. Locked (view only) until the user unlocks. Standard folders, passwords, keys and cloud storage never unlock. Administrator rights only hand file ownership back, through the macOS password window.
- Report page after each clean.
- Dashboard with disk split, biggest items and free space over time. Chat window answered by the assistant.
- One-command install, started with /storage-coach.
- Investigate button: sizes measured by the program, explanations by read-only helper agents, only on request. Explained entries can be moved to the Trash where fixed rules allow, with warnings.

**Not in v1:** Windows, per-folder growth history, Arabic.
