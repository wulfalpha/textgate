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
their module (`web/x.js` → `web/x.test.js`). Rust tests are inline `mod tests` in
small files; larger modules keep them in `tests.rs` (`src/x.rs` →
`src/x/tests.rs`, or inside a folder module).

| Feature | Rust (`src/`) | Web (`web/`) |
|---|---|---|
| App entry, command registration | `main.rs` | `main.js` (wiring; see below), `app-keys.js` (F6, tab and Ctrl/Cmd shortcuts) |
| Open, save, conflict checks, atomic writes | `documents/` | `document-store.js`, `document-format.js` (BOM, line endings), `document-opener.js` |
| CLI args, OS open requests, startup queue | `launch.rs` | `external-open.js`, `action-runner.js` |
| Workspace folder, scoped file listing | `workspace.rs`, `workspace_scan.rs` | `file-tree.js`, `workspace-actions.js` (open folder, new, rename, trash, tree menu), `sidebar.js` (panel switcher), `sidebar-width.js` |
| Disk change detection | `watching.rs` | `disk-monitor.js` (polling), `disk-sync.js` (warning, reloads) |
| Session recovery checkpoints | `recovery.rs` | `session-recovery.js` (checkpoint timing), `session.js` (capture, restore) |
| Preview rendering | `markdown.rs` (comrak) | `markdown.js` (sanitize, outline), `markdown-structure.js` |
| Live preview, editing | — | `live-preview.js`, `live-table.js` (cell editing), `table-edits.js` (row/column edits), `table-menu.js` (table context menu and alignment), `markdown-commands.js`, `toolbar.js` (formatting toolbar and link dialog), `line-endings.js`, `line-numbers.js`, `text-direction.js`, `source-language.js` (code fence highlighting) |
| Word count, outline (background) | — | `document-analysis.js`, `document-worker.js`, `document-details.js` |
| Tabs | — | `tabs.js` (model only, no DOM), `tab-bar.js` (tab bar and switching keys) |
| Local images | `images.rs` (load, paste/drop save) | `images.js`, `image-drop.js` (paste and drag-drop) |
| Zettelkasten notes and IDs | `notes.rs` | `note-ids.js` |
| Open HTTP(S) links in the default browser | `external_links.rs` (validate and launch) | `link-follower.js` |
| Note link navigation | `note_links.rs` | `note-links.js` (parsing), `link-follower.js` (follow, create missing), `wiki-autocomplete.js` (`[[` completion) |
| Create missing linked notes | `missing_notes.rs` | `missing-notes.js` |
| Backlinks | `backlinks.rs` (shared inventory) | `backlinks.js`; panel wiring in `workspace-panels.js` |
| Quick note search (names, IDs) | `quick_search.rs` | `quick-search.js` |
| Full-text search | `full_text_search.rs` | `full-text-search.js` |
| Link health (read-only) | `link_health.rs` | `link-health.js`; panel wiring in `workspace-panels.js` |
| Rename with link updates | `rename_links/` | `note-rename.js` (flow), `rename-links.js`, `rename-worker.js`, `rename-dialog.js`; `name-dialog.js` asks for names |
| Spell checking | `spelling.rs` (WebKitGTK) | `spellcheck.js` |
| Themes | `themes.rs` | `themes.js`; starter CSS in `/themes`, optional examples in `/examples/themes` |
| Menus, shortcuts | — | `menus.js`; DHD command list and matching in `commands.js`, dialog in `command-palette.js` |
| Vim | — | `vim-commands.js`, `vim-cell.js` (Live table buffer and motions), `vim-cursor.js`, `vim-messages.js` (search/substitution messages), `vim-preference.js` |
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
- `src/workspace.rs` (~625 lines) and `src/backlinks.rs` (~585 lines); their
  tests, and `src/recovery.rs`'s, are in `src/<module>/tests.rs`.
- `web/main.js` (~835 lines): start-up wiring and shared editor state.
  Editor state, preview and quit (~65–290) → tab open/close (~290–370) →
  wiring of the tab bar, file tree, workspace, rename, sidebar and disk modules
  (~370–430) → editor extensions, open, search and save (~430–560) → toggles,
  keys and toolbar (~560–790) → session and start-up (~790–end).
  Features live in their own modules, each a `create…` factory that receives
  what it uses; values defined later in `main.js` are passed as functions.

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
