# Document preservation tests

The Markdown file remains canonical. These tests check exact UTF-8 bytes, not
just equivalent rendered output.

## Reproducible generated cases

`web/document-preservation.test.js` runs 32 fixed seeds. Each seed exercises up
to 96 random actions: insertions, deletions, replacements, multiple edit ranges,
explicit line-ending normalization, undo and redo. The corpus includes optional
BOMs and final newlines, mixed LF/CRLF/CR, whitespace, combining marks, emoji,
right-to-left text and Markdown punctuation. Edits stay on Unicode scalar
boundaries so the inputs remain valid UTF-8.

The expected document is an independent sequence of characters and line breaks
carrying their original byte spellings. It does not use CodeMirror line indexes
or the production line-ending metadata to predict saved content. The model
includes the documented CR-followed-by-LF safeguard so separate logical breaks
cannot collapse on disk.

After each action, tests compare exact serialized bytes, save/reopen the result,
check repeated-save stability and verify the original snapshot is immutable.
They then undo every retained action and redo the complete history, checking
each intermediate state and the original clean baseline.

Another 32 generated cases build Markdown/wiki/reference links with known
source spans, interspersed with Unicode, code, front matter, comments, images
and mixed line endings. The actual rename parser and editor transaction must
change only the generated destinations, preserve all surrounding bytes, undo
exactly and reject stale patches.

Run the suite normally with `npm test`, or run only these cases:

```sh
node --test web/document-preservation.test.js
```

A failing edit sequence reports its seed and action trace. To replay one seed
(on a POSIX shell):

```sh
TEXTGATE_PRESERVATION_SEED=1592590337 node --test web/document-preservation.test.js
```

Set the same environment variable using your shell's syntax on Windows. The
variable selects both generated cases for that seed; use an unsigned nonzero
32-bit integer. No additional test dependency is required.

## CR-only rename regression

These cases exposed the rename scanner's treatment of lone CR as ordinary text
instead of a line break. The scanner now parses an LF view and maps spans back
to the original source, without rewriting document content. A focused JavaScript
regression checks reference definitions and excluded code under CR, CRLF and LF.
A Rust integration test runs preview, confirmed rename and closed-file writing
for all three styles and compares every saved byte, including BOM and trailing
spaces. Existing mixed-ending rename tests remain in place.

These bounded, deterministic cases supplement the existing examples; they are
not exhaustive fuzzing or a substitute for platform-specific native testing.
