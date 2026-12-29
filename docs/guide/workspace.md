# Notes, tabs and folders

## Tabs

Each open document has its own tab, with its own undo history, cursor and scroll
position. Live/Source mode, Vim, line numbers and spell checking apply to every
tab. **New** opens an empty tab, and **Open** accepts several files at once. A
file that is already open, even through a symbolic link or linked folder, is
shown in its existing tab rather than opened twice. Opening a file while the
current tab is a blank Untitled one (including the welcome text) replaces it.

Close a tab with **File → Close Tab** (Ctrl/Cmd+W), its × button, a middle-click,
or Delete while the tab has keyboard focus. A tab with unsaved changes asks
**Save / Don't Save / Cancel**; if the save is cancelled or fails, the tab stays
open. Closing the last tab leaves an empty Untitled one. Quitting lists every
tab with unsaved changes. Save As onto a file that is open in another tab is
refused; close that tab first.

Tabs with the same file name show their folder (`notes.md — work`), and hovering
a tab shows its full path. The tab bar is a keyboard tab list: arrow keys, Home
and End move between tabs, and Enter or Escape returns to the editor.

Named tabs reopen from disk after a normal quit. After an interrupted session,
private recovery checkpoints restore unsaved buffers as changed; undo history
and scroll offsets are not restored. See the
[recovery behavior and limits](../plans/0.1.7-recovery.md).

## File browser

**File → Open Folder…** makes one folder the workspace, and the sidebar's
**Files** view lists its folders, Markdown files (`.md`, `.markdown`) and text
files (`.txt`). Hidden entries (starting with `.`, such as `.git`),
`node_modules` and other files are left out; folders come first, then files, in
natural order (`note 2` before `note 10`). A folder with more than 1,000 entries
shows the first 1,000. `textgate ~/notes` opens a folder the same way. The
workspace, and the folders left open in it, are reopened at the next launch;
**File → Close Folder** closes it, and open tabs stay open.

Click a file to open it in a tab with focus left in the list (so F2 and
Delete or Cmd+Backspace act on it), or press Enter to open it and move into it.
The current tab's file is highlighted and its folders open to show it; files
open in other tabs are
marked, and unsaved ones show a dot. The list refreshes when the window regains
focus, after Textgate's own changes, and with the ↻ button.

Right-click (or press the menu key or Shift+F10) for:

- **New File…** and **New Folder…**, inside the folder clicked (or the clicked
  file's folder). New files get `.md` unless named `.md`, `.markdown` or `.txt`,
  are created empty and open in a tab. The **New File** and **New Folder**
  buttons use the selected folder.
- **Rename…** (F2). A file keeps its extension unless a Markdown or text one is
  typed. Open tabs follow the rename, including files inside a renamed folder.
  Note renames preview affected links and offer **Rename and Update Links**,
  **Rename Only**, or **Cancel**. Updated open notes stay unsaved and support
  undo; closed notes are written after conflict checks. Folder renames do not
  update links. Existing note ID prefixes must be retained.
- **Move to Trash…** (Delete, or Cmd+Backspace on macOS), after asking. Items go
  to the system trash, never deleted outright; a trashed file's open tab keeps
  its text, and saving it recreates the file.
- **Show in File Manager** and **Refresh**.

Nothing is ever replaced: creating or renaming onto an existing name is refused.
Names must be valid on every platform (no `/ \ : * ? " < > |`, no leading or
trailing dot, and no reserved Windows device names). Choose **Files**,
**Outline**, **Backlinks**, or **Link Health** at the top of the sidebar or in
the View menu; **View → Sidebar** shows or hides it. Drag the sidebar's edge to
resize it (or focus the edge and use the arrow keys; double-click resets it).
Textgate watches visible folders and open files: clean tabs reload
outside edits, while unsaved tabs keep their text and show a warning. Deleted
files keep their tab contents; Save asks before recreating them. **Reload from
disk…** asks before discarding editor changes. Reload starts a fresh undo
history, preserves line-ending metadata and keeps the primary cursor/selection.
Focus and periodic checks cover missed notifications. See the
[file-watching milestone](../plans/0.1.7-file-watching.md) for limits.

## Quick note search

Choose **File → Quick Note Search…** or press **Ctrl/Cmd+Shift+P** to find notes in
the open folder by filename or timestamp ID. Matching ignores case; words can
also match folder names. Results show relative paths. Use ↑/↓ and Enter, or click
a result, to open it. Escape cancels. Already-open notes keep their existing tab,
unsaved text and undo history. Refresh reconciles outside changes; results also
refresh while the search stays open. Scan limits are marked as partial results.
This searches names and IDs, not note contents.

## Search folder

Added in 0.2.1.

Choose **Edit → Search Folder…** or press **Ctrl/Cmd+Shift+F** to search text
inside the open folder's notes. This searches literal text on one line, ignoring
case, including Markdown markup, code and front matter. It does not support
regular expressions or workspace-wide replacement. Quick Note Search remains
available for filenames and IDs.

Results show relative paths, line numbers and highlighted text. Use arrows and
Enter, or click a result, to open it and select the match. Unsaved named tabs
supply their current text; existing tabs keep their edits and undo history.
Deleted notes still open in a workspace tab can be searched without recreating
them. Untitled tabs and files outside the workspace are excluded.

Search uses the same note inventory as Quick Note Search, including `.md`,
`.markdown` and `.txt` files, without traversing hidden directories or directory
symlinks. Refresh and periodic checks reread disk contents while the dialog is
open. Changed queries, buffers and workspaces invalidate stale results; opening
a result checks its context again before selecting text.

Search is read-only and has no persistent index. Queries are limited to 256
characters, files to 4 MiB, total source data to 64 MiB and results to 200
matches. Inventory scans stop at 100,000 entries. Unreadable or invalid UTF-8
files and limits appear as partial-result warnings. Oversized open buffers stop
the search rather than substituting older disk text.

## Link health

Added in 0.2.1.

Choose **View → Link Health** or the sidebar's **Health** tab to inspect note
links across the open folder. The view lists missing note targets, links with
ambiguous IDs, and the files sharing each duplicate ID. Targets outside granted
folders and targets that cannot be checked are identified separately.

Click an issue to open its source at the link, or open a file sharing an ID.
Existing tabs keep their unsaved text and undo history. This is a read-only
report: it never creates missing notes, changes IDs or repairs links. Named open
buffers take precedence over disk contents, including deleted-but-open sources.

The report uses the same Markdown/wiki-link parsing and path resolution as
navigation and backlinks. Code, front matter, web links, unsupported
file types and heading-only links are outside this report; heading fragments
inside a target note are not checked. A link to a missing note remains missing
even if that target has an unsaved, deleted-but-open tab.

Enable **Check local images** to list broken Markdown images separately.
This option starts off and is remembered on this device. It checks whether
relative PNG, JPEG, GIF and WebP paths resolve to accessible files, including
reference-style images. It does not decode files or contact remote servers.
Select a result to jump to the image markup. The same scan limits apply.

Refresh, focus and periodic checks reconcile disk changes while the panel is
visible. Changed buffers and folders invalidate stale results, and opening a
result checks its source context. Partial scans are labeled explicitly. Limits
are 100,000 inventory entries, 4 MiB per note, 64 MiB of source data, 5,000 links
per note, 100,000 links checked and 500 displayed issues. Incomplete inventories
skip ID-link checks rather than guessing uniqueness. No index is written to the
workspace.
