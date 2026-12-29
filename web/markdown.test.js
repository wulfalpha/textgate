import { applyTheme } from './themes.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import createDOMPurify from 'dompurify';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { headings, createRenderer, sanitize, frontMatterEnd } from './markdown.js';
const window = new JSDOM('').window;
test.after(() => window.close());
const purifier = createDOMPurify(window);
const html = (fragment) => { const div = window.document.createElement('div'); div.append(fragment); return div.innerHTML; };
const state = (doc) => {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  // headings reads only the available tree; fixture assertions need a complete
  // parse even when other tests/builds exhaust CodeMirror's startup time budget.
  assert.ok(ensureSyntaxTree(state, state.doc.length, 1000));
  // Publish the completed parse to syntaxTree(state), as forceParsing does for a view.
  return state.update({}).state;
};

test('browser fallback renders GFM tables and strikethrough', async () => {
  const render = createRenderer({ desktop: false, purifier });
  const output = html(await render('| Name | Status |\n| --- | --- |\n| Textgate | ~~pending~~ |'));
  assert.match(output, /<table>/);
  assert.match(output, /<del>pending<\/del>/);
});

test('Live and Preview honor GFM column alignment in headers and body cells', async (t) => {
  const dom = new JSDOM('<style></style><div id="preview"></div><div class="cm-lp-table"></div>');
  t.after(() => dom.window.close());
  const { document, getComputedStyle } = dom.window;
  document.querySelector('style').textContent = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
  const render = createRenderer({ desktop: false, purifier });
  const source = '| Default | Left | Center | Right |\n| --- | :--- | :---: | ---: |\n| a | b | c | d |';
  for (const file of [null, 'themes/light.css', 'themes/dark.css', 'examples/themes/tokyo-night.css']) {
    const css = file ? readFileSync(new URL('../' + file, import.meta.url), 'utf8') : '';
    assert.equal(applyTheme(document, css), null, file);
    if (file) assert.ok(getComputedStyle(document.documentElement).getPropertyValue('--tg-text').trim() ===
      css.match(/--tg-text: ([^;]+)/)[1]);
    for (const container of document.querySelectorAll('#preview, .cm-lp-table')) {
      container.replaceChildren(await render(source));
      for (const row of container.querySelectorAll('tr')) {
        assert.deepEqual(Array.from(row.cells, cell => getComputedStyle(cell).textAlign),
          ['left', 'left', 'center', 'right']);
      }
      assert.equal(container.querySelectorAll('tr').length, 2);
    }
  }
});

test('Live and Preview allow long table links to wrap without changing their destination', async t => {
  const dom = new JSDOM('<style></style><div id="preview"></div><div class="cm-lp-table"></div>');
  t.after(() => dom.window.close());
  const { document, getComputedStyle } = dom.window;
  document.querySelector('style').textContent = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
  const render = createRenderer({ desktop: false, purifier });
  const url = 'https://example.org/' + 'x'.repeat(340);
  for (const container of document.querySelectorAll('#preview, .cm-lp-table')) {
    container.replaceChildren(await render(`| <${url}> | Status |\n| --- | --- |\n| <${url}> | Ready |`));
    for (const cell of ['th', 'td']) {
      const link = container.querySelector(cell + ' a');
      assert.equal(link.getAttribute('href'), url);
      assert.equal(link.textContent, url);
      assert.equal(getComputedStyle(link).overflowWrap, 'anywhere');
    }
  }
});

test('desktop rendering goes through the Rust command', async () => {
  const calls = [];
  const render = createRenderer({ desktop: true, purifier, invoke: async (command, args) => { calls.push([command, args]); return '<p>ok</p>'; } });
  assert.equal(html(await render('ok')), '<p dir="auto">ok</p>');
  assert.deepEqual(calls, [['render_markdown', { source: 'ok' }]]);
});

test('sanitizing removes executable HTML and javascript links', () => {
  const output = html(sanitize('<script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">bad</a><a href="s3://bucket/key">s3</a><div class="menu-popup table-menu">spoof</div><form><input type="text"></form>', purifier));
  assert.doesNotMatch(output, /<script|onerror|href="javascript:|href="s3:|menu-popup|table-menu|<input|<form/);
});

test('real comrak output keeps GFM and drops anything interactive or unsafe', () => {
  // Pinned by the matches_the_sanitizer_fixture test in src/markdown.rs.
  const fragment = sanitize(readFileSync(new URL('./fixtures/comrak-sample.html', import.meta.url), 'utf8'), purifier);
  const ids = [...fragment.querySelectorAll('[id]')].map((element) => element.id);
  assert.ok(ids.length > 0);
  assert.ok(ids.every((id) => id.startsWith('user-content-')), ids.join());
  for (const selector of ['dialog', 'textarea', 'button', 'select', 'video', 'input', '[data-footnote-ref]']) {
    assert.equal(fragment.querySelector(selector), null, selector);
  }
  const hrefs = [...fragment.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  for (const kept of ['https://example.com', 'mailto:a@example.com', './notes.md', '#status', '#fn-1']) assert.ok(hrefs.includes(kept), kept);
  assert.ok(!hrefs.some((href) => /^(javascript|ftp):/i.test(href ?? '')), hrefs.join());
  assert.equal(fragment.querySelector('img').getAttribute('src'), './image.png');
  assert.equal(fragment.querySelector('td[align="right"]').textContent, 'b');
  assert.ok(fragment.querySelector('ul.contains-task-list'));
  assert.ok(fragment.querySelector('.markdown-alert-title'));
  assert.ok(fragment.querySelector('details > summary'));
  assert.ok(fragment.querySelector('section.footnotes li#user-content-fn-1'));
});

test('task checkboxes become symbols', () => {
  const output = html(sanitize('<ul><li><input type="checkbox" disabled=""> Todo</li><li><input type="checkbox" checked="" disabled=""> Done</li></ul>', purifier));
  assert.match(output, /☐/);
  assert.match(output, /☑/);
  assert.doesNotMatch(output, /<input/);
  assert.match(output, /<span role="img" aria-label="Incomplete task">☐<\/span>/);
});

test('blocks take their direction from their text unless the document sets one', () => {
  const output = html(sanitize('<p>مرحبا</p><h2>שלום</h2><p dir="ltr">kept</p><ul><li>item</li></ul><table><tr><td>cell</td></tr></table>', purifier));
  assert.match(output, /<p dir="auto">مرحبا<\/p>/);
  assert.match(output, /<h2 dir="auto">/);
  assert.match(output, /<p dir="ltr">kept<\/p>/);
  assert.match(output, /<li dir="auto">/);
  assert.match(output, /<td dir="auto">/);
});

test('outline excludes code and front matter and preserves source positions', () => {
  const source = '---\ntitle: x\n---\n# First\n\n```md\n# Not a heading\n```\n\nSecond\n------\n\n### Third ###\n\n> # Quoted\n';
  assert.deepEqual(headings(state(source)), [
    { text: 'First', depth: 1, offset: source.indexOf('# First') },
    { text: 'Second', depth: 2, offset: source.indexOf('Second') },
    { text: 'Third', depth: 3, offset: source.indexOf('### Third') },
  ]);
});

test('outline positions include reference definitions', () => {
  const source = '[link]: https://example.com\n\n# Heading\n';
  assert.equal(headings(state(source))[0].offset, source.indexOf('# Heading'));
});

test('front matter is detected only at the start', () => {
  assert.equal(frontMatterEnd('---\na: 1\n---\nbody'), 13);
  assert.equal(frontMatterEnd('text\n---\na: 1\n---\n'), 0);
  // comrak only accepts --- as the closing fence, so ... is not front matter.
  assert.equal(frontMatterEnd('---\ntitle: x\n...\n# After'), 0);
});

test('a rendered table keeps web links and loads only the local rating image', async () => {
  const render = createRenderer({ desktop: true, purifier, imageDocument: () => 42,
    invoke: async (command, args) => {
      if (command === 'render_markdown') return '<table><tr><td><a href="https://example.org/?a=1&amp;b=2">Case</a></td><td><img src="images/rating.png" alt="Rating"></td></tr></table>';
      assert.equal(command, 'load_note_image');
      assert.deepEqual(args, { document: 42, reference: 'images/rating.png' });
      return { mime: 'image/png', data: 'iVBORw==' };
    } });
  const table = await render('| Item | Rating |\n| --- | --- |\n| [Case](https://example.org/?a=1&b=2) | ![Rating](images/rating.png) |');
  assert.equal(table.querySelector('td a').getAttribute('href'), 'https://example.org/?a=1&b=2');
  assert.equal(table.querySelector('td img').src, 'data:image/png;base64,iVBORw==');
});
