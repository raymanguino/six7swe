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
  assert.deepEqual([...a].sort(), ['box', 'c', 'custom', 'same', 'same-1']);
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
