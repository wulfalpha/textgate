# Architecture

A one-page map of where things live. Read this before searching the tree.
Textgate is a Tauri app: native Rust in `src/` owns files, permissions and
saving; the webview in `web/` owns the editor (CodeMirror), tabs and UI.

## Ground rules

- **The Markdown file is canonical.** Untouched bytes round-trip exactly; see
  [CONTRIBUTING](../CONTRIBUTING.md) for the preservation contract.
- **Rust owns trust.** Paths are granted only by native dialogs, launches or the
  chosen workspace. Document content, links and the webview never grant paths.
- **Derived data is rebuildable.** Search, backlinks and link health write
  nothing into the workspace. Recovery checkpoints stay private.

## Feature map

Each row lists the native and web halves of one feature. Web tests sit beside
their module (`web/x.js` → `web/x.test.js`); Rust tests are inline `mod tests`,
or `tests.rs` inside a folder module.

| Feature | Rust (`src/`) | Web (`web/`) |
|---|---|---|
| App entry, command registration | `main.rs` | `main.js` (wiring; see below) |
| Open, save, conflict checks, atomic writes | `documents/` | `document-store.js`, `document-format.js` (BOM, line endings), `document-opener.js` |
| CLI args, OS open requests, startup queue | `launch.rs` | `external-open.js`, `action-runner.js` |
| Workspace folder, scoped file listing | `workspace.rs`, `workspace_scan.rs` | `file-tree.js`, `sidebar-width.js` |
| Disk change detection | `watching.rs` | `disk-monitor.js` |
| Session recovery checkpoints | `recovery.rs` | `session-recovery.js` |
| Preview rendering | `markdown.rs` (comrak) | `markdown.js` (sanitize, outline), `markdown-structure.js` |
| Live preview, editing | — | `live-preview.js`, `markdown-commands.js`, `line-endings.js`, `line-numbers.js`, `text-direction.js`, `source-language.js` (code fence highlighting) |
| Word count, outline (background) | — | `document-analysis.js`, `document-worker.js`, `document-details.js` |
| Tabs | — | `tabs.js` (model only, no DOM) |
| Local images | `images.rs` | `images.js` |
| Zettelkasten notes and IDs | `notes.rs` | `note-ids.js` |
| Note link navigation | `note_links.rs` | `note-links.js` |
| Create missing linked notes | `missing_notes.rs` | `missing-notes.js` |
| Backlinks | `backlinks.rs` (shared inventory) | `backlinks.js` |
| Quick note search (names, IDs) | `quick_search.rs` | `quick-search.js` |
| Full-text search | `full_text_search.rs` | `full-text-search.js` |
| Link health (read-only) | `link_health.rs` | `link-health.js` |
| Rename with link updates | `rename_links/` | `rename-links.js`, `rename-worker.js`, `rename-dialog.js` |
| Spell checking | `spelling.rs` (WebKitGTK) | `spellcheck.js` |
| Themes | `themes.rs` | `themes.js`; starter CSS in `/themes` |
| Menus, shortcuts | — | `menus.js` |
| Vim | — | `vim-commands.js`, `vim-cursor.js`, `vim-preference.js` |
| Zoom | — | `zoom.js` |

## Large areas: read by section

These are the largest source areas; reading them whole wastes context. Search for
the function you need, or start from these outlines.

- `src/rename_links/`: `mod.rs` holds the types and Tauri commands;
  `files.rs` (bounded reads, identity, destinations), `spans.rs` (link spans,
  guards, editor patches), `plan.rs` (`prepare`, `classify`, `finalize`,
  `preflight`), `journal.rs` (durable progress, recovery reconciliation),
  `apply.rs` (`begin`, `step`, `outcome`); `tests.rs`, `interruption_tests.rs`.
- `src/documents/`: `mod.rs` holds the types and Tauri commands;
  `saving.rs` (atomic, conflict-checked saves, `rename_new`), `registry.rs`
  (`impl Documents`: slots, grants, baselines); `tests.rs`.
- `src/workspace.rs` (~850 lines, tests from ~579).
- `web/main.js` (~1500 lines): tabs (~60–400) → file tree and workspace
  actions, including rename and trash (~407–800) → disk changes (~804–875) →
  open/save (~908–1005) → keyboard and panes (~1131–1205) → note links and
  preview (~1206–1390) → session capture/restore (~1390–end).

## Other places

- `tests/cli.rs`: binary help/version/error tests, no display needed.
- `scripts/`: version check, icon generation, editor benchmark, save fixtures.
- `examples/markdown-demo.md`: manual editor check document.
- `docs/guide/`: the user guide (editing, notes and folders, opening files,
  keyboard shortcuts). The README keeps install, build and scope.
- `docs/plans/`: per-feature design notes. `docs/releases/`: release notes and
  per-release checklist records; `docs/release-checklist.md` has the process
  and template. `docs/testing-*.md`: manual and seeded test procedures.
- `docs/improvements.md`: current backlog. `docs/project.md`: original goals.
  `docs/regressions.md`: reported regressions by version.
