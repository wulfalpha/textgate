# Keyboard shortcuts

The desktop app has native **File**, **Edit**, **View**, and **Help** menus.
On macOS, About and Quit appear in the application menu. Browser-only development
uses an in-page menu bar. The Live/Source switch and formatting toolbar
remain visible; View controls the sidebar (Files, Outline, Backlinks, or Link Health), preview pane, Vim bindings, line numbers,
spell checking, and themes.

| Action | Shortcut |
| --- | --- |
| New | Ctrl/Cmd+N |
| New note (ID name) | Ctrl/Cmd+Alt+N |
| Open | Ctrl/Cmd+O |
| Save | Ctrl/Cmd+S |
| Save as | Ctrl/Cmd+Shift+S |
| Close tab | Ctrl/Cmd+W |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PageDown / PageUp (Cmd+Shift+] / [ on macOS) |
| Go to tab 1–8 / last tab | Ctrl/Cmd+1–8 / Ctrl/Cmd+9 |
| Quit | Ctrl/Cmd+Q |
| Zoom in / out / actual size | Ctrl/Cmd+= / - / 0 |
| Bold / italic | Ctrl/Cmd+B / Ctrl/Cmd+I |
| Follow note or web link at cursor | Ctrl/Cmd+Enter (or Ctrl/Cmd+click) |
| Check or uncheck tasks on the selected lines | Ctrl/Cmd+Shift+X |
| Reset theme to Default | Ctrl/Cmd+Alt+0 |
| Move between tabs, sidebar, editor and preview | F6 / Shift+F6 |
| Rename / move to trash (file browser) | F2 / Delete (Cmd+Backspace on macOS) |
| Command Palette (DHD) | Ctrl/Cmd+P |
| Quick note search | Ctrl/Cmd+Shift+P |
| Search folder contents | Ctrl/Cmd+Shift+F |
| File browser menu | Menu key or Shift+F10 |

## Command Palette (DHD)

Press **Ctrl/Cmd+P** or choose **View → Command Palette (DHD)…**.
Type a command name or a related word. For example, type `colors` and press
**Enter** to open Themes. Use **↑** and **↓** to move between available
commands, click a result to run it, or press **Esc** to cancel.

A checkmark shows an active setting. Disabled commands stay visible with
a reason. To find a note instead, use **Ctrl/Cmd+Shift+P** for
[Quick Note Search](workspace.md#quick-note-search).

## Vim bindings

Choose **View → Vim bindings** to enable Vim editing in either mode. The status
bar shows the current Vim mode. Vim is off by default; turning it on or off is
remembered across sessions.

In Normal mode, use `/` to search forward or `?` to search backward in the
current note. Press Enter, then use `n` for the next match or `N` for the previous
one. Insert mode types a literal slash. Quick Note Search uses **Ctrl/Cmd+Shift+P**.

Vim bindings use Vim regex syntax by default. For example, `/cat[0-9]` finds
`cat1`, and `:%s/cat\([0-9]\)/dog-\1/g` changes every such match in the note,
keeping the digit. Omit `%` to change only the current line. Use `:set pcre`
for JavaScript regex syntax and `:set nopcre` to switch back.

The file commands use the same save checks as the menus: `:w` saves, `:sav` chooses a new file, `:wq` and `:x` save and close
the tab, `:q` closes it (refusing with E37 if there are unsaved changes, as Vim
does), and `:q!` closes without saving; closing the last tab closes the window.
`:qa` closes every tab, refusing with E37 if any has unsaved changes; `:qa!`
discards them. `gt` / `gT` move between tabs (`3gt` goes to tab 3), as do
`:tabnext` and `:tabprevious`; `:tabnew` opens an empty tab and `:tabclose` is
`:q`. File names after `:w`, `:wq` and `:tabedit` are not supported; use `:sav`
or File → Open. **View → Relative line numbers** shows the
cursor line's number and every other line's distance from it, as Vim's
`number` plus `relativenumber` does; it also shows the numbers in Live mode.
**View → Zoom In/Out** scales the whole window and is remembered on this device.
Lines in right-to-left scripts such as Arabic and Hebrew read right to left
in the editor and the preview.
Standard CodeMirror editing,
undo, search, and selection shortcuts are available otherwise.
Fenced code blocks use their language label (such as `python`, `py`, or `rust`)
for syntax highlighting; language parsers load on demand from bundled assets.
Unknown or unlabeled fences remain plain code. Tab indents and
Shift+Tab unindents the current line or selected lines. To move keyboard focus
out of the editor, press Escape followed by Tab.
