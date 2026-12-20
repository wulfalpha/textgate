import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// WCAG AA asks for 4.5:1 for normal-size text. Each text colour is checked
// against the backgrounds it is actually drawn on in web/style.css.
const pairs = {
  text: ['background', 'surface', 'sidebar', 'code-background', 'hover'],
  muted: ['background', 'surface', 'sidebar', 'code-background', 'hover'],
  warning: ['background', 'surface', 'sidebar', 'hover'],
  gutter: ['surface'],
  accent: ['background', 'surface', 'code-background'],
  error: ['background', 'surface'],
  'syntax-keyword': ['surface', 'code-background'],
  'syntax-string': ['surface', 'code-background'],
  'syntax-number': ['surface', 'code-background'],
  'on-accent': ['accent'],
};

const tokens = (file) => Object.fromEntries([...readFileSync(new URL(file, import.meta.url), 'utf8')
  .matchAll(/--tg-([\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map(([, name, value]) => [name, value]));
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const files = ['./style.css', '../themes/light.css', '../themes/dark.css', '../examples/themes/tokyo-night.css'];
test('starter themes cover all built-in theme variables', () => {
  const variables = (file) => [...readFileSync(new URL(file, import.meta.url), 'utf8')
    .matchAll(/--tg-([\w-]+):/g)].map(([, name]) => name).sort();
  const expected = variables('./style.css');
  for (const file of files.slice(1)) assert.deepEqual(variables(file), expected, file);
});

// CodeMirror paints a translucent selection layer behind the editor text.
function selectionBackground(file, surface) {
  const css = readFileSync(new URL(file, import.meta.url), 'utf8');
  const [, overlay] = css.match(/--tg-selection:\s*(#[0-9a-f]{8})\b/i);
  const channel = (hex, i) => parseInt(hex.slice(i, i + 2), 16);
  const alpha = channel(overlay, 7) / 255;
  return '#' + [1, 3, 5].map((i) => Math.round(
    channel(overlay, i) * alpha + channel(surface, i) * (1 - alpha)
  ).toString(16).padStart(2, '0')).join('');
}

for (const file of files) {
  test(`${file} text colours meet WCAG AA contrast`, () => {
    const colours = tokens(file);
    const failures = [];
    const selection = selectionBackground(file, colours.surface);
    if (ratio(colours.text, selection) < 4.5) failures.push('text on selection');
    for (const surface of ['surface', 'background', 'sidebar']) {
      if (ratio(colours.focus, colours[surface]) < 3) failures.push(`focus on ${surface}`);
    }
    for (const [text, backgrounds] of Object.entries(pairs)) {
      for (const background of backgrounds) {
        const value = ratio(colours[text], colours[background]);
        if (value < 4.5) failures.push(`${text} on ${background}: ${value.toFixed(2)}`);
      }
    }
    assert.deepEqual(failures, []);
  });
}
