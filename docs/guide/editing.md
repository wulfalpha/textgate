# Editing and saving

## Live and Source modes

Both modes are the same editor with one undo history, so switching never changes
the text, and Vim bindings work in both.

- **Live** (default) styles Markdown in place: headings, emphasis, links, quotes,
  lists, code, and rules render as formatted text, and their markup is hidden
  except on the lines you are editing. Task checkboxes are clickable (toggling
  only the `x`). Click a table cell to edit its Markdown while the other cells
  stay rendered. HTML, front matter, and link definitions are shown as source.
- **Source** shows plain Markdown beside a rendered preview.

### Editing tables

In Live mode, click a cell to show its Markdown without the surrounding pipes
or padding. Changes go straight into the note. In the standard editor,
**Enter** and **Escape** finish editing and keep your changes. Use Undo to
reverse an edit.

- **Tab** and **Shift+Tab** move forward and backward across rows.
- At the start of a cell, **Left** and **Up** move to the previous cell or
  the cell above. At the end, **Right** and **Down** move forward or down.
- The cell field escapes literal pipes as `\|` and turns pasted line breaks
  into spaces to keep the row intact.
- To see the entire table source in Live mode, drag across cells, move the
  main cursor into the table, or choose **Edit table as Markdown** from the
  right-click menu or DHD. Move the cursor outside the table to render it again.
  Clicking a missing cell added by the renderer also exposes the table source.

#### Vim in Live tables

The status bar shows **Live · Cell** while Vim is editing one cell. In that
scope, `dw` deletes a word and `dd` clears the cell. Use `i` or `a` to insert
text. Escape returns to Normal mode, then Escape again leaves the cell.
In Normal mode, `h` and `l` cross cell boundaries, and `j` and `k` move between
rows. The command `:w` saves the whole note.

To delete a row with `dd`, choose **Edit table as Markdown** and place the
Normal-mode cursor on the body row. In this scope, ordinary Vim commands
operate on the document, including the header and separator lines.

| Visual keys in a Live table | Selection |
| --- | --- |
| `vic` | Cell content |
| `vac` | Cell content and padding, excluding the pipes |
| `vit` | Body rows without the header and separator |
| `vat` | Entire table, including the header and separator |

Selecting padding or rows reveals the source. Outside tables these keys
retain their usual Vim behavior.

#### Table commands

Right-click a rendered cell in Live or a table cell in the Markdown editor.
You can also place the cursor in a cell, open DHD (Ctrl/Cmd+P) and search for
**table** to see the available commands.

- Align the column left, center or right. **Default alignment** removes the
  colons from its separator.
- Insert an empty row above or below a body row. **Insert row below** on the
  header or separator adds the first body row.
- Insert an empty column to the left or right.
- Delete the current body row or column, including its contents. The header
  and last column are protected. Undo restores the entire edit in one step.

![Source mode with the comrak preview](../screenshots/source.png)

The toolbar (Live mode) sets headings, toggles bold, italic, strikethrough, inline
code, lists, task lists, quotes, and code blocks, inserts tables, and adds, edits,
or removes links. Ctrl/Cmd+B and Ctrl/Cmd+I work in both modes. Enter continues
lists and quotes.

**View → Show line endings** marks physical line endings in Live and Source
mode: `↵` for LF, `␍↵` for CRLF and `␍` for CR. It is off by default and
remembers your choice across sessions. These are editor decorations; they do
not become document text or change the rendered preview. A single newline in
an ordinary Markdown paragraph is a soft break, usually displayed as a space
in Preview; a blank line starts a new paragraph.

The preview is rendered in Rust by [comrak](https://github.com/kivikakk/comrak),
a port of GitHub's cmark-gfm, with tables, task lists, strikethrough, autolinks,
footnotes, GitHub alerts (`> [!NOTE]`), and heading anchors; YAML front matter is
not rendered when enclosed by `---` lines at the start of the document.
Output is sanitized with DOMPurify. Browser-only `npm run dev` has no
Rust backend and falls back to `marked`, which can differ in edge cases.

**New notes with IDs (0.2.0).** **File → New Note…**
(Ctrl/Cmd+Alt+N) or **New Note** in the file browser asks for a title and
creates `202611071530 Title.md` in the open folder: a 12-digit local
timestamp ID, a space and the title, starting with a `# Title` heading. Leave
the title blank for an ID-only name. If a note already uses that minute's ID,
the next free minute is used. Without an open folder, Textgate offers to open
one first. Wiki links naming an ID, such as `[[202611071530]]` or
`[[202611071530 Old title]]`, find that note anywhere in the open folder, so
changing a title does not break them. Two notes sharing an ID are reported
rather than guessed between, even if a matching filename is next to the source.
ID links require an open folder. Use an explicit note extension, such as
`[[202611071530 Title.md]]`, or path, such as `[[./202611071530 Title]]`, to
request filename lookup instead. Symlink aliases of one note count once.

In the desktop app, Ctrl/Cmd+click a Markdown web link or press Ctrl/Cmd+Enter
with the cursor on it to open it in your default browser. In Preview, click
the link directly. This also works inside tables. Only HTTP and HTTPS URLs
with a host and no embedded credentials can launch the browser. Rendering a
note does not fetch web links or remote images.

Textgate opens relative Markdown links such as
`[Next](notes/next.md#heading)` and wiki links such as `[[Next note]]` or
`[[notes/Next note|Label]]` in tabs. Click a link in Preview, or use
Ctrl/Cmd+click or Ctrl/Cmd+Enter on an inline/wiki link in the editor. Existing
tabs are reused. Reference-style Markdown links can be followed in Preview.
Wiki links without an extension use `.md`, checking the current note's folder
first and then the workspace root. There is no recursive basename search.
Linked notes must be in the chosen workspace or already opened through a native
file grant. Missing links offer to create a note inside the open workspace;
nothing is created until you confirm. Simple wiki links default to an ID-named
note and an undoable, unsaved update of that clicked link, preserving its label
and fragment. You can instead keep the link's filename. Explicit filenames
and Markdown links keep their requested path; the parent folder must already
exist. Duplicate IDs, inaccessible paths and existing files do not authorize
creation. See the [missing-note behavior](../plans/0.2.0-missing-notes.md)
and the original [note-links milestone](../plans/0.1.7-note-links.md).

The **Backlinks** sidebar (also available from View) lists notes in the open
folder that link to the active saved note, with source-note/link counts,
workspace-relative paths and line context. Click a result to
open its source at the link. Unsaved open notes are included; outside file
changes reconcile about every five seconds while the panel is visible, or on
Refresh/focus. Scan limits and unreadable notes are shown as partial results.
See [backlink behavior and limits](../plans/0.2.0-backlinks.md).

Renaming a note can update its Markdown and wiki link destinations while keeping
labels, aliases and heading fragments. Stable ID links remain unchanged.
Interrupted operations retain a progress record for review; pending writes never
resume automatically. Undo affects one editor's link changes, not the filesystem
rename or other files. See [rename behavior and validation](../plans/0.2.0-rename-links.md).

Textgate displays PNG, JPEG, GIF and WebP images:

```md
![Description](images/photo.png)
```

Wrap a path containing spaces in angle brackets, without renaming the file:

```md
![Screenshot](<images/My screenshot.png>)
```

Encoding spaces as `%20` also works. Bare spaces inside `(...)` are not valid
Markdown image destinations.

Paths are relative to the saved note, or the open workspace for an Untitled
note. Use Open Folder to grant access to local images in that workspace.
Source Preview displays images; Live mode shows inline images away from the
cursor and exposes their original Markdown when edited. Images are limited to
8 MiB each; unsupported, missing or blocked images show placeholders. Remote
images and SVG are not loaded. Preview → Refresh rereads changed image files.
See [image behavior and limits](../plans/0.1.7-local-images.md).

## Saving documents

Saves write and flush a temporary file in the document's directory before
replacing the original. Existing file permissions are preserved. Before saving,
Textgate compares the disk bytes with the version last opened or saved. If the
file changed or disappeared, you can cancel or explicitly overwrite/recreate it.
Cancel keeps your edits in the editor; Save As lets you keep a separate copy.
If you try another menu file action or close the window while an operation is
running, the status bar asks you to finish or cancel that operation and try again.
Closing is not queued. Incoming command-line/file-manager opens queue until the
current operation finishes, then open in their own tabs.

This detects external changes but does not lock out other editors during the
final replacement. Directory syncing is best effort. Symbolic links and linked folders are followed when opening and saving; the
link itself is kept. Special files and (on Unix) saves to files with multiple
hard links are rejected; use Save As for a separate regular file. Replacement preserves ordinary permissions, but does not promise
to preserve ownership, extended attributes, or every platform's ACL metadata.

## Large documents

Live-mode styling is limited to visible text and a nearby margin. Tables and
multiline markup still reveal their source when selected. Tables larger than
50,000 characters stay as editable source in Live mode to avoid creating a huge
widget; the Source preview can render them on request.

Word counts and complete outlines are computed in a background worker after a
typing pause (120 ms for small documents, 300 ms from 100,000 characters, and
600 ms from 1,000,000). Outdated jobs are cancelled. Outline buttons are reused,
and long outlines initially show 250 headings with a **Show more headings** button.

At 1,000,000 characters or more, the Source preview updates only when you click
**Refresh**. The preview notice identifies when it needs updating. Smaller
documents retain automatic preview updates. These limits count UTF-16 code units,
so they are approximate character counts, not file sizes in bytes.

## Spell checking

**View → Check spelling** underlines misspelled words using the operating
system's spell checker, so right-click suggestions and dictionaries come from
your system. It is on by default and remembered on this device. Code spans,
code blocks, URLs, raw HTML and YAML front matter are not checked.

- **macOS:** works with the system dictionaries.
- **Linux:** needs a Hunspell dictionary for your language, such as
  `hunspell-en_us` on Arch or `hunspell-en-us` on Debian/Ubuntu. Textgate picks
  languages from `LANGUAGE`, `LC_ALL`, `LC_MESSAGES` and `LANG`, falling back to
  US English.
- **Linux AppImage:** 0.1.6 bundles a relocatable spelling library and Hunspell
  provider, removing 0.1.5's fixed Debian/Ubuntu provider path. The Ubuntu
  build-time dictionary check and manual Arch test pass. Downloaded packages
  have not been tested by hand on Fedora or Debian/Ubuntu.
- **Windows: known issue.** Spelling is not underlined on Windows (still the case in 0.1.7),
  although the setting is present. The cause has not been identified yet;
  WebView2, the system component Textgate uses to display the editor, does not
  apply its spell checker to the editor in our testing. Nothing else is
  affected.

## CSS themes

Open **View → Themes…** and use the **Theme** picker. Textgate creates editable
[theme starters](../../themes/README.md) on first use, preserving existing files.
Choose **Abydos** (`light.css`) for light or **Naquda** (`dark.css`) for dark. **Default** always
restores the built-in light appearance, even if you have edited `light.css`.
**System (light or dark)** follows your operating system: the built-in light
appearance, switching to your `dark.css` whenever the system is in dark mode.

Theme files live in:

- Linux: `$XDG_CONFIG_HOME/textgate/themes/`, or `~/.config/textgate/themes/`
  when XDG_CONFIG_HOME is unset/empty (relative XDG paths are ignored).
- macOS: `~/Library/Application Support/textgate/themes/`.
- Windows: `%APPDATA%\textgate\themes\`.

The Themes dialog shows the exact directory used by your installation. Copy a starter
theme to `my-theme.css`, edit it, then press **Reload** to refresh the picker and
apply changes. Reload is manual; no restart is needed. The selected filename is
saved in `textgate/theme.txt` beside the themes directory and restored at startup.
For a dark example, save the [Tokyo Night starter](../../examples/themes/tokyo-night.css)
as `tokyo-night.css` in that directory. Choose **Reload**, then select it.
To experiment, copy it under a new name and edit the grouped color variables.
Use **Default** to return to the built-in light appearance.

Theme files must be UTF-8, regular `.css` files, at most 1 MiB (no symlinks).

Themes set colors and font families in `:root`. Markdown controls table alignment,
emphasis and document structure in Live and Preview. To adapt an older theme,
move its palette and fonts into the variables shown in the starter files.
Textgate ignores unsupported rules and reports them in the status bar. It leaves
your theme file unchanged.

```css
:root {
  --tg-accent: #7651b5;
  --tg-on-accent: white;
  --tg-font-document: Georgia, serif;
}
```

Copy `dark.css` for a complete dark palette, including `color-scheme: dark` for
native form controls. The starter files list all color/font properties. Use named colors,
hex, numeric RGB(A) or HSL(A), and literal font family lists. Selectors other
than `:root`, imports, nested rules, `var()` and `!important` are unsupported.
Check contrast when changing text and background colors.

Choose **Default** or press **Ctrl/Cmd+Alt+0** to reset. Unreadable or missing
saved themes fall back to Default with a status message.
Browser-only `npm run dev` uses Default; config-file themes require the desktop app.
