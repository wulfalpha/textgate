import test from 'node:test';
import assert from 'node:assert/strict';
import { createLinkFollower } from './link-follower.js';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { noteLinkAt } from './note-links.js';

test('following a table link sends the whole web URL to the desktop browser command', async () => {
  const href = 'https://example.org/product?q=one&color=blue#details';
  const doc = `| Item | Rating |\n| --- | --- |\n| [Case](${href}) | ![Rating](images/rating.png) |`;
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  const calls = [];
  const follow = createLinkFollower({ isTauri: () => true, invoke: (...args) => calls.push(args) });
  await follow(noteLinkAt(state, doc.indexOf('Case')));
  assert.deepEqual(calls, [['open_web_link', { href }]]);
});

test('unsupported schemes, wiki targets and browser-only previews stay inert', async () => {
  const status = {};
  const document = { getElementById: () => status };
  for (const link of [{ href: 'file:///tmp/file' }, { href: 'javascript:alert(1)' },
    { href: 'https://example.org', wiki: true }, { href: 'https://example.org', browserOnly: true }]) {
    const follow = createLinkFollower({ document, isTauri: () => !link.browserOnly, invoke: assert.fail });
    await follow(link);
    assert.equal(status.textContent, 'Link: ' + link.href);
  }
});
