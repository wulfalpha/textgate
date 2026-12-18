# Opening files

## Command-line and file-manager opening

Textgate opens each file in its own tab, in a single editor window:

```sh
textgate notes.md
textgate notes.md todo.md ideas.md
textgate ~/notes
textgate "notes with spaces.md"
textgate ../project/notes.md
textgate -- -notes.md
textgate --help
textgate --version
```

Use the executable's full path if it is not on your PATH. This feature does not
install a shell command or change your PATH. From a source build, use
`./target/release/textgate notes.md`; an AppImage accepts the same arguments.
On Windows, invoke the installed `textgate.exe` (quote its path if needed).

On macOS, existing files can be opened through Launch Services:

```sh
open -a Textgate "/absolute/path/to/notes.md"
```

To use CLI options or prepare a file that does not exist yet, invoke the bundle
executable directly:

```sh
/Applications/Textgate.app/Contents/MacOS/textgate new.md
```

Relative paths are resolved against the invoking process's working directory,
including when Textgate is already running. Local `file://` URLs are accepted.
A missing file opens as an empty named document and is created only when saved;
its parent folder must already exist. If another program creates it first, the
save-conflict prompt protects that new disk version. Non-UTF-8 content is rejected.

Launching again brings the existing window forward and opens the files as new
tabs. A file that is already open is shown in its tab with your edits; it is
not reloaded from disk. Requests received during a save or dialog wait until it
finishes. `--` makes every later argument a filename. No arguments just
launches or focuses the app. Stdin, `--wait`, and opening at a line/column are
not supported. Help/version and invalid-argument errors exit without opening a
window; one invalid argument rejects the whole command, so nothing half-opens.

Bundles register `.md` and `.markdown` file associations. Use your file manager's
**Open With → Textgate** or choose Textgate as the default in OS settings. Finder
uses native file-open events; Windows and Linux pass launch arguments. Installed
DEB/RPM and Windows packages supply the integration; a standalone AppImage still
needs desktop integration to appear in Open With. File-manager behavior must be
verified on each packaged platform before release.
