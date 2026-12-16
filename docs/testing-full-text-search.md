# Full-text search validation

Feature commit: `67d4c4c` on `feature/full-text-search`.

## Automated checks

Local JavaScript tests, 106 Rust tests (104 unit and two CLI), frontend build,
Clippy, formatting and version checks passed. Hosted
[Checks](https://github.com/wulfalpha/textgate/actions/runs/49630416228)
passed on Linux, macOS and Windows for the feature commit.

The [test-package workflow](https://github.com/wulfalpha/textgate/actions/runs/49630415310)
produced Apple Silicon Mac, Linux and Windows packages. The Intel Mac job was
cancelled; the overall workflow was therefore not successful. These are branch
artifacts, not a published release.

## User smoke tests

- **macOS:** Quick Note Search via Vim Normal-mode `/` worked. Search Folder
  also worked after the user downloaded the Apple Silicon test package.
- **Linux:** the user reported Search Folder working as it did on macOS while
  testing a local Tauri build. The exact built commit was not independently
  confirmed.
- **Windows:** the user confirmed both the Search Folder menu command and
  Ctrl+Shift+F worked.

These reports establish basic native operation. They do not individually verify
unsaved-buffer precedence, deleted open notes, stale matches, scan limits or
byte preservation; automated tests cover those behaviors. Intel Mac runtime
verification remains pending.
