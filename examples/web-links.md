# Web link smoke test

Open the Textgate repository as a folder, then open this note.

| Destination | Expected behavior | Local image |
| --- | --- | --- |
| [Example](https://example.org/?item=case&color=blue#details) | Default browser, including the query and fragment | ![Textgate](../icons/32x32.png) |
| [Markdown demo](markdown-demo.md) | Textgate tab | ![Textgate](../icons/32x32.png) |

In Live mode, Ctrl-click (Cmd-click on Mac) the Example link while the
table is rendered. Click a cell to reveal the Markdown and try again
on the link label. With the cursor on the label, press Ctrl/Cmd+Enter.
In Preview, click the link directly. Each action should open one browser tab
or window and leave the note unchanged.

Try the [same web link outside the table](https://example.org/?item=case&color=blue#details).
This [email link](mailto:test@example.org) should leave the mail app closed.
