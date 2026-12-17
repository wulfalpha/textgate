# Current backlog

Reviewed against the 0.2.0 source on 2026-12-15. This is a working backlog,
not a release commitment. Package verification and publication status belong in
the [release checklist](docs/release-checklist.md) and
[release notes](docs/releases/0.2.0.md).

## Document contract

The Markdown file is canonical. Preserve untouched bytes and source choices;
changes come from typing or explicit editing commands. Bulk link changes require
a reviewed preview. Indexes and navigation views are derived, rebuildable data;
private recovery checkpoints must not silently overwrite source files.
See [contributor guidance](CONTRIBUTING.md) for the preservation requirements.

## Suggested next work

These suggestions need their own scope and acceptance criteria before implementation.

1. **Workspace performance measurements.** Measure search and backlink refresh
   on large folders before changing scan or cache behavior. Quick search currently
   scans the shared inventory per query. Measure desktop startup before treating
   the frontend bundle-size warning as an optimization requirement.

## Existing follow-ups

These remain candidates rather than a promise to fit everything into 0.2.1:

- Tags derived from document text, graph view, optional source-file autosave,
  and per-image remote loading: see the [0.2.0 scope decisions](docs/plans/0.2.0.md).
  Autosave needs explicit conflict, deletion and recovery behavior; remote images
  remain blocked by default.
- Live table row/column commands, image paste/drop and editing, and external
  web-link opening. Source edits must remain deliberate and localized.
- Windows spell checking remains a known issue. Continue package/runtime
  validation, including Intel Mac and DEB/RPM installation; track exact coverage
  in the release checklist rather than treating a successful build as a smoke test.

## In development after 0.2.0

**Full-text workspace search** is implemented in the working source: literal,
case-insensitive matches, line context, unsaved named-buffer precedence and
match selection. It uses a read-only scan with explicit limits and no persistent
index. See [Search Folder](README.md#search-folder-development) for behavior.
User smoke testing confirmed Search Folder works on macOS and Linux, and both
the menu command and Ctrl+Shift+F work on Windows. These confirmations cover
opening and using search, not every conflict, refresh or recovery edge case.
See the [validation record](docs/testing-full-text-search.md). This is not in
published 0.2.0 packages.

**Read-only link health** is implemented in the working source: missing note
links, ambiguous IDs, duplicate-ID files and explicit incomplete-scan warnings.
Issue clicks navigate to source without repairs. See [Link Health](README.md#link-health-development).
User smoke testing confirmed Link Health works on Linux, macOS and Windows.
See the [validation record](docs/testing-link-health.md) for the exact scope.

**Document-preservation coverage** now includes fixed-seed edit, normalization,
undo/redo and targeted-link-patch sequences. They exposed a CR-only rename
scanner issue; parsing an LF view with original-source offset mapping fixes it
without rewriting documents. See the [test design and replay guide](docs/testing-document-preservation.md).

## Already implemented

Do not reopen these as missing features from the old review: atomic saves and
outside-change detection; crash recovery and restored tabs; file browsing and
multi-file opening; viewport-limited Live rendering and background analysis;
zoom, system theme, RTL support and relative line numbers; ID-named notes,
confirmed missing-note creation, backlinks, reviewed rename link updates and
filename/ID search. CI runs checks on Linux, macOS and Windows.

The [historical review and follow-ups](docs/reviews/2026-10-27.md) retain the
original findings and user notes. Their proposed fixes, file locations and
completion claims are historical; verify against current source before acting.
