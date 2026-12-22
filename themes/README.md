# Textgate theme starters

Textgate’s official palettes take their names from Stargate. The picker shows
each name alongside its filename so you can find the right file to edit.

| Starter | Appearance | Source |
| --- | --- | --- |
| Naquda | Dark with soft green accents | [dark.css](dark.css) |
| Abydos | Light with warm white panels | [light.css](light.css) |
| Tokyo Night | Optional dark example with grouped CSS variables | [tokyo-night.css](../examples/themes/tokyo-night.css) |

## Make your first theme

Only the starter color and font variables and light or dark `color-scheme` in
`:root` are supported. Textgate ignores selector overrides so Markdown keeps
control of alignment, emphasis and document structure.

1. In the desktop app, open **View → Themes…**. Find the folder shown there.
2. Copy one of the two files already in that folder to `my-theme.css`.
   To start from Tokyo Night, save the [raw example CSS](https://raw.githubusercontent.com/wulfalpha/textgate/1e72bd289f3e1cd657a9570f616e9b344a73ba11/examples/themes/tokyo-night.css) there instead.
3. Edit the copy. For example, try these values inside Naquda’s existing
   `:root` block to give buttons and keyboard focus a blue tint.

   ```css
   --tg-accent: #91caff;
   --tg-on-accent: #122536;
   --tg-focus: #b9deff;
   ```

4. Save as a regular UTF-8 `.css` file of at most 1 MiB. Click **Reload**
   and select the new filename. Click **Reload** again after each edit.
5. Check selected text in Live and Source, code in Preview, and focus rings
   as you tab through the controls.

**System** uses the built-in light appearance and your local `dark.css` in
dark mode. Textgate preserves existing starter files on upgrade. Copying a
starter under a new name keeps your experiments separate.

**Default** restores the built-in light appearance. If the controls disappear,
press **Ctrl+Alt+0** on Linux or Windows, or **Cmd+Option+0** on macOS.

See the [theme guide](../docs/guide/editing.md#css-themes) for platform paths
and more CSS examples.
