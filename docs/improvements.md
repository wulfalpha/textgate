# Current backlog

This is a working backlog,
not a release commitment. Package verification and publication status belong in
the [release checklist](release-checklist.md) and
[release notes](releases/0.2.6.md).

## Document contract

The Markdown file is canonical. Preserve untouched bytes and source choices;
changes come from typing or explicit editing commands. Bulk link changes require
a reviewed preview. Indexes and navigation views are derived, rebuildable data;
private recovery checkpoints must not silently overwrite source files.
See [contributor guidance](../CONTRIBUTING.md) for the preservation requirements.

## Suggested next work

These suggestions need their own scope and acceptance criteria before implementation.

1. **Workspace performance measurements.** Measure search and backlink refresh
   on large folders before changing scan or cache behavior. Quick search currently
   scans the shared inventory per query. Measure desktop startup before treating
   the frontend bundle-size warning as an optimization requirement.

## Existing follow-ups

These remain candidates for a later release, not a promise:

- Tags derived from document text, graph view, optional source-file autosave,
  and per-image remote loading: see the [0.2.0 scope decisions](plans/0.2.0.md).
  Autosave needs explicit conflict, deletion and recovery behavior; remote images
  remain blocked by default.
- Image paste/drop and editing. Source edits must remain deliberate and localized.
- Windows spell checking remains a known issue. Continue package/runtime
  validation, including Intel Mac and DEB/RPM installation; track exact coverage
  in the release checklist rather than treating a successful build as a smoke test.

## Added in 0.2.1

**Full-text workspace search**: literal, case-insensitive matches, line context,
unsaved named-buffer precedence and match selection. It uses a read-only scan with explicit limits and no persistent
index. See [Search Folder](guide/workspace.md#search-folder) for behavior.
User smoke testing confirmed Search Folder works on macOS and Linux, and both
the menu command and Ctrl+Shift+F work on Windows. These confirmations cover
opening and using search, not every conflict, refresh or recovery edge case.
See the [validation record](testing-full-text-search.md).

**Read-only link health**: missing note links, ambiguous IDs, duplicate-ID files
and explicit incomplete-scan warnings. Issue clicks navigate to source without
repairs. See [Link Health](guide/workspace.md#link-health).
User smoke testing confirmed Link Health works on Linux, macOS and Windows.
See the [validation record](testing-link-health.md) for the exact scope.

**Document-preservation coverage** now includes fixed-seed edit, normalization,
undo/redo and targeted-link-patch sequences. They exposed a CR-only rename
scanner issue; parsing an LF view with original-source offset mapping fixes it
without rewriting documents. See the [test design and replay guide](testing-document-preservation.md).

## Already implemented

Do not reopen these as missing features from the old review: atomic saves and
outside-change detection; crash recovery and restored tabs; file browsing and
multi-file opening; viewport-limited Live rendering and background analysis;
zoom, system theme, RTL support and relative line numbers; ID-named notes,
confirmed missing-note creation, backlinks, reviewed rename link updates and
filename/ID search; theme CSS allowlisting, Tokyo Night starter and Link Health
image checks (0.2.2); the DHD command palette (0.2.3); table row/column/alignment
editing and Vim search/replace (0.2.4); desktop web-link opening (0.2.5); and
in-place Live table cell editing with Vim navigation and text objects (0.2.6).
CI runs checks on Linux, macOS and Windows.

The [historical review and follow-ups](reviews/2026-10-27.md) retain the
original findings and user notes. Their proposed fixes, file locations and
completion claims are historical; verify against current source before acting.
