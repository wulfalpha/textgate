# Textgate

A lightweight desktop Markdown editor built with Rust, Tauri 2, CodeMirror 6, and comrak.

**Early release.** Textgate v0.2.7 adds `[[` wiki-link autocomplete, local
PNG/JPEG/GIF/WebP image paste and drag-and-drop, blockquote Live table editing,
workspace parse caching, and recovery/trust-boundary hardening, building on
in-place Live table cell editing (v0.2.6) and the DHD command palette
(**Ctrl/Cmd+P**; **Quick Note Search uses Ctrl/Cmd+Shift+P**).

Download [v0.2.7 for Linux, Windows or macOS](https://github.com/wulfalpha/textgate/releases/tag/v0.2.7)
and review the [0.2.7 candidate checksums](docs/releases/0.2.7-candidate.md).
See the [0.2.7 release notes](docs/releases/0.2.7.md),
[release checklist](docs/release-checklist.md),
[package testing guide](docs/testing-0.1.4.md) and
[contributor guide](CONTRIBUTING.md).

![Textgate in Live mode: headings, task list, link, and table rendered in place](docs/screenshots/live.png)

The [Textgate logo](docs/branding/README.md) combines a segmented omega
with code-bracket feet, with a vector master and desktop icon exports.

**Your Markdown file is the document.** Textgate never re-serializes it: the only
changes saved are the ones you type, formatting commands you run, or link updates
you explicitly approve in a rename preview. These touch only the affected markup.
Opening and saving an unedited UTF-8
file preserves its bytes, including mixed LF, CRLF and CR line endings, a UTF-8
byte order mark, whitespace, and the presence or absence of a final newline.
Existing line breaks retain their spelling during edits; newly inserted breaks
use the file's most frequent style (LF for new documents; ties prefer CRLF, then
LF, then CR). Undo and redo restore line endings along with text.

To standardize a file deliberately, choose **Edit → Normalize line endings…**,
select LF, CRLF or CR, then save. Normalization is undoable and marks the document
as changed without rewriting its Markdown text. If an edit brings a CR directly
next to an LF, Textgate spells the second break as CRLF so two logical line breaks
do not collapse into one when the file is reopened. Files that are not valid UTF-8 are
refused rather than opened lossily. The app uses vanilla JavaScript and CSS with
Vite; no UI framework is required.

> **Windows status.** The 0.1.7 Windows package was tested by hand: it
> installs and launches, and links and local images work. For 0.1.6, Windows
> MSI testing confirmed tab switching, close and quit
> dialogs, file creation/rename/trash, and CLI/Explorer multi-file opening.
> Ctrl+S, Ctrl+Shift+S and Ctrl+W also passed with the expected prompts in the
> rebuilt MSI. Explorer Open With required adding Textgate manually.
> Spell checking does not work on Windows yet (see
> [Spell checking](docs/guide/editing.md#spell-checking)). Windows support may trail Linux and macOS
> for now; reports are welcome.

## Documentation

- [Editing and saving](docs/guide/editing.md): Live and Source modes, saving, large documents, spell checking and themes.
- [Theme starters](themes/README.md) for customizing Abydos, Naquda or Tokyo Night.
- [Notes, tabs and folders](docs/guide/workspace.md): tabs, the file browser, quick note search, folder search and link health.
- [Opening files](docs/guide/opening-files.md): command-line and file-manager opening.
- [Keyboard shortcuts](docs/guide/keyboard-shortcuts.md).
- [Architecture](docs/ARCHITECTURE.md) and [contributor guide](CONTRIBUTING.md) for development.

## Install a release

Packages appear on the [GitHub Releases page](https://github.com/wulfalpha/textgate/releases)
after a release is published. Draft downloads are visible only to repository
collaborators with access.

| Platform | Download |
| --- | --- |
| Linux x86-64 | `.AppImage`, `.deb` for Debian/Ubuntu, or `.rpm` for RPM-based distributions |
| macOS Apple Silicon | `aarch64.dmg` |
| macOS Intel | `x64.dmg` |
| Windows x64 | `x64-setup.exe` or `x64_en-US.msi` |

For the Linux AppImage, make the downloaded file executable and run it:

```sh
chmod +x Textgate_0.2.7_amd64.AppImage
./Textgate_0.2.7_amd64.AppImage
```

Open the macOS DMG and copy Textgate to Applications. Mac builds from the current
source are explicitly ad-hoc signed in Tauri and their bundle signature is
verified by the release workflow. They are not Developer ID signed or notarized,
so Gatekeeper can still block a downloaded copy.

For a trusted Textgate download blocked by macOS, open **System Settings →
Privacy & Security → Open Anyway**, then approve the launch prompt. This was
verified on M4 with the downloaded 0.1.4 app and no manual re-signing.

Alternatively, after copying to Applications, remove only its quarantine attribute:

```sh
xattr -dr com.apple.quarantine "/Applications/Textgate.app"
```

These are interim installation options; they do not notarize the app. Manual
re-signing is not part of installation. A fresh M1 installation and native Intel
launch remain unverified. Existing 0.1.3 release files are unchanged.
See [Tauri's ad-hoc signing guidance](https://tauri.app/distribute/sign/macos/#ad-hoc-signing).

On Windows, run either installer. Windows installers are unsigned; if SmartScreen
warns for a download you trust, choose **More info → Run anyway**. The MSI installs
to `C:\Program Files\Textgate` by default; approve its UAC prompt to complete
installation. Linux packages still need compatible system libraries; an AppImage is not a guarantee of
compatibility with every distribution.

## Build and run from source

Install a current stable Rust toolchain, Node.js 24 (used in CI), and the
[Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).
On Linux these include GTK 3 and WebKitGTK 4.1 development packages.

```sh
npm ci
npm run tauri dev
```

The Rust crate and Tauri configuration live at the repository root. `npm run dev`
runs only the browser UI; native file operations require the desktop app.

```sh
npm run check:version
npm test
npm run build
cargo fmt --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
npm run tauri build
```

The last command builds the executable in `target/release/` and installers in
`target/release/bundle/`: `.deb` and `.rpm` on Linux, `.app` and `.dmg` on macOS,
and NSIS and MSI installers on Windows. Mac bundles are ad-hoc signed without
notarization; Windows installers are unsigned.

The default local build does not produce an AppImage. The release workflow
explicitly requests one and builds Linux packages on Ubuntu 22.04 to reduce the
minimum glibc requirement. Building successfully on a newer local distribution
does not establish that an AppImage will run on older distributions.

Pushing a `v*` tag builds Linux x86-64, Windows x64, and both Mac architectures,
checks manifest/lockfile versions against the tag, runs JavaScript and Rust
tests on each runner, and attaches packages to a draft GitHub
Release. Running the release workflow manually produces workflow artifacts
without creating a release. The separate push/PR Checks workflow runs the full
JavaScript, Rust, formatting, and Clippy checks on Linux, macOS, and Windows.

## Scope and next steps

See the [current backlog](docs/improvements.md) for suggested priorities, existing
follow-ups and links to historical reviews. See the [keyboard guide](docs/guide/keyboard-shortcuts.md)
for the command palette and Vim shortcuts.
The Markdown file remains the source of truth. Planned features may change.

Textgate has one window, with a tab for each open document. Closing a tab or
quitting asks before discarding unsaved changes. Textgate keeps private
recovery checkpoints for unsaved buffers and restores named
tabs after a normal quit; it does not autosave over Markdown files. See the
[recovery milestone](docs/plans/0.1.7-recovery.md) for behavior and limits.
File permissions are
restricted to paths granted through native file dialogs or native launch/file-open
requests, the one workspace folder chosen the same way (checked after resolving
symbolic links, so a link inside it cannot reach outside), plus the dedicated
Textgate theme configuration handled by the Rust backend.

## License

Textgate is licensed under the [MIT License](LICENSE).

Textgate bundles the iA Writer Quattro S and iA Writer Mono S typefaces, unmodified,
for document text and code. They are © 2018 Information Architects Inc., based on
IBM Plex (© 2017 IBM Corp.), and licensed under the
[SIL Open Font License 1.1](web/fonts/LICENSE.md).
