# Link Health testing

Open a disposable notes folder with View → Link Health (or the Health sidebar tab).
This feature reports problems; clicking a result opens its source and never
creates the missing target.

## Native smoke checks

- Add `[[Missing note]]` to a note. The panel should list the missing target.
  Click the issue: the source tab opens at that link, and no new file appears.
- Remove the link without saving. The issue should disappear. Undo should bring
  it back; opening the issue must preserve the unsaved text and undo history.
- Create two files named `202611071530 A.md` and `202611071530 B.md` in the folder.
  Both should be listed as sharing an ID. A third note containing
  `[[202611071530]]` should also show an ambiguous-link issue. Remove one duplicate
  and refresh; the duplicate and ambiguity reports should clear.
- Switch folders while a scan runs. Results from the old folder must not appear
  in the new folder. Refresh after an external edit should show current results.
- Narrow the sidebar and use its arrow keys to navigate all four views.

## User confirmations

The user confirmed Link Health works on Linux and macOS on 2026-12-16,
and on Windows on 2026-12-17. These are basic native functionality confirmations;
the individual smoke-check cases above were not separately reported as passed.
The exact locally tested build revisions were not independently checked.

Feature commit `72dce56` passed hosted Checks on Linux, macOS and Windows
([CI run](https://github.com/wulfalpha/textgate/actions/runs/49713673564)).
Local validation passed the JavaScript suite, 112 Rust tests (110 unit and two
CLI), production build, Clippy, formatting and version checks.

## Automated coverage

Rust tests cover Markdown/wiki links, relative/root fallback, duplicate IDs,
Unicode source locations, unsaved/deleted sources, invalid UTF-8, partial scans,
result limits, symlink aliases, granted external targets and no source writes.
Existing search tests also exercise the shared source scan.
JavaScript tests cover safe result rendering, stale actions, source navigation,
unchanged editor contents and sidebar wiring. Existing snapshot/controller tests
cover stale buffers, workspace changes and refresh serialization.
