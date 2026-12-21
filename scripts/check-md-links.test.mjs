import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMarkdown, extractAnchors, extractLinks, slug, stripCode } from './check-md-links.mjs';

const run = (docs, extraFiles = []) =>
  checkMarkdown([...Object.keys(docs), ...extraFiles], (rel) => docs[rel] ?? '').problems;

test('slug keeps underscores and drops punctuation', () => {
  assert.equal(slug('`geo_locations`'), 'geo_locations');
  assert.equal(slug('C#'), 'c');
  assert.equal(slug('Hello, **World**!'), 'hello-world');
});

test('anchors: duplicates, closing hashes, C#, explicit ids', () => {
  const a = extractAnchors(
    '## C#\n## Same\n## Same ##\n<a name="Custom"></a>\n<div id="box"></div>\n',
  );
  assert.deepEqual([...a.headings].sort(), ['c', 'same', 'same-1']);
  assert.deepEqual([...a.explicit].sort(), ['Custom', 'box']);
});

test('slug uses the rendered text of entities and inline HTML', () => {
  assert.equal(slug('A &amp; B'), 'a--b');
  assert.equal(slug('A & B'), 'a--b');
  assert.equal(slug('Caf&#233; &#x41;'), 'café-a');
  assert.equal(slug('Press <kbd>Ctrl</kbd> <br/>'), 'press-ctrl');
  assert.equal(slug('<span title="a > b">Title</span>'), 'title');
  assert.equal(slug('The `<a>` tag and `&amp;`'), 'the-a-tag-and-amp');
  assert.equal(slug('See <https://x.dev>'), 'see-httpsxdev');
});

test('explicit anchors are case-sensitive, heading slugs are not', () => {
  const problems = run({
    'README.md': '[a](a.md#Setup) [b](a.md#setup) [c](a.md#Usage) [d](a.md#Named) [e](a.md#named)',
    'a.md': '<div id="Setup"></div>\n<a name="Named"></a>\n## Usage\n',
  });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /no heading for #setup/);
  assert.match(problems[1], /no heading for #named/);
});

const unreadable = (docs) => (rel) => {
  if (!(rel in docs)) throw new Error('EACCES');
  return docs[rel];
};

test('unreadable files are reported, as a source and as an anchor target', () => {
  const docs = { 'README.md': '[a](locked.md#a)' };
  const { problems } = checkMarkdown(['README.md', 'locked.md'], unreadable(docs));
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^README\.md:1: cannot read locked\.md to check #a \(EACCES\)/);
  assert.match(problems[1], /^locked\.md: cannot read file \(EACCES\)/);
});

test('a deleted tracked file is reported, and links to it are missing', () => {
  const docs = { 'README.md': '[a](gone.md) [b](gone.md#a) [c](img/x.png) [d](img/)' };
  const deleted = ['gone.md', 'img/x.png'];
  const { problems } = checkMarkdown(['README.md', ...deleted], unreadable(docs), deleted);
  assert.equal(problems.length, 5);
  for (const problem of problems.slice(0, 4)) assert.match(problem, /missing file/);
  assert.match(problems[4], /^gone\.md: cannot read file/);
});

test('stripCode handles ~~~, longer fences, unclosed fences and comments', () => {
  assert.ok(!stripCode('~~~\n[a](x.md)\n~~~\n').includes('x.md'));
  assert.ok(!stripCode('````\n```\n[a](x.md)\n```\n````\n').includes('x.md'));
  assert.ok(
    stripCode('```\ncode\n~~~\n')
      .split('\n')
      .every((l) => l.trim() === ''),
  );
  assert.ok(!stripCode('<!-- [a](x.md) -->').includes('x.md'));
  assert.ok(!stripCode('see `[a](x.md)`').includes('x.md'));
  assert.ok(stripCode('```\n[a](x.md)\n``` text\n[b](y.md)\n').includes('x.md') === false);
});

test('extractLinks covers titles, angle links, references and html', () => {
  const hrefs = extractLinks(
    [
      '[a](a.md "t") [b](b.md \'t\') [c](c.md (t)) [d](<with space.md>)',
      '[ref]: r.md',
      '<img src="images/x.png"> <a href="h.md">x</a>',
    ].join('\n'),
  ).map((l) => l.href);
  assert.deepEqual(
    [...hrefs].sort(),
    ['a.md', 'b.md', 'c.md', 'with space.md', 'r.md', 'h.md', 'images/x.png'].sort(),
  );
});

test('valid links pass', () => {
  const problems = run(
    {
      'README.md':
        '[a](docs/a.md#my_heading) [b](docs/a.md?plain=1#c) [c](/docs/a.md) [d](docs/a.md#L10-L20) [e](docs/sp%20ace.md) [f](docs/)',
      'docs/a.md': '### `my_heading`\n## C#\n',
    },
    ['docs/sp ace.md'],
  );
  assert.deepEqual(problems, []);
});

test('dead links are reported', () => {
  const problems = run({
    'README.md':
      '[a](nope.md) [b](docs/a.md#missing) [c](../outside.md) [d](docs\\a.md) [e](docs/%zz.md) [f](Docs/a.md)',
    'docs/a.md': '# A\n',
  });
  assert.equal(problems.length, 6);
  assert.match(problems[0], /missing file nope\.md/);
  assert.match(problems[1], /no heading for #missing/);
  assert.match(problems[2], /outside the repository/);
  assert.match(problems[3], /backslash/);
  assert.match(problems[4], /malformed/);
  assert.match(problems[5], /missing file Docs\/a\.md/);
});

test('CRLF files: fences are recognised and line numbers hold', () => {
  assert.deepEqual(extractLinks('```js\r\n[x](nope.md)\r\n```\r\n[y](ok.md)\r\n'), [
    { line: 4, href: 'ok.md' },
  ]);
  assert.deepEqual(
    [...extractAnchors('```\r\n# Hidden\r\n```\r\n# Shown\r\n').headings],
    ['shown'],
  );
});

test('footnote definitions are not reference links', () => {
  assert.deepEqual(extractLinks('[^1]: See the setup guide.\n[ref]: r.md\n'), [
    { line: 2, href: 'r.md' },
  ]);
});

test('explicit anchors: data-id and code spans do not count', () => {
  const a = extractAnchors(
    '<div data-id="x" id="real"></div>\n<a data-name="n" name="nm"></a>\nUse `<div id="foo">`.\n',
  );
  assert.deepEqual([...a.explicit].sort(), ['nm', 'real']);
});
