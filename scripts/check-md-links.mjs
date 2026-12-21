// Checks relative links in the repo's Markdown files: the target must be a
// tracked (or untracked, not ignored) file or directory, and a #fragment must
// match a heading or an explicit <a name>/id anchor in the target. External
// URLs, mailto links and files under node_modules are skipped. Targets are
// matched against the git file list, so the check is case-sensitive on every
// platform and agrees with CI.
//
// Checked forms: inline links and images (with "..", '..' or (..) titles and
// <angle> targets), reference definitions, and HTML href/src attributes.
//
// A file that cannot be read is a problem, never a skip. A tracked file deleted
// from the working tree is reported, and links to it count as missing.
//
// Known limits (not handled): setext headings, multi-line link text,
// parentheses inside hrefs, nested image links, `_emphasis_` in headings, and
// named entities for letters (`&eacute;`) in headings.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const blank = (text) => text.replace(/[^\n]/g, ' ');

/** Blanks fenced code blocks and HTML comments, keeping line numbers. */
export function stripBlocks(text) {
  const out = [];
  let fence = null;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (fence) {
      const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      out.push(blank(line));
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = { char: open[1][0], length: open[1].length };
      out.push(blank(line));
      continue;
    }
    out.push(line);
  }
  return out.join('\n').replace(/<!--[\s\S]*?-->/g, blank);
}

/** Also blanks inline code spans. */
export function stripCode(text) {
  return stripBlocks(text)
    .split('\n')
    .map((l) => l.replace(/(`+)[^`]*?\1/g, blank))
    .join('\n');
}

// A code span, an inline HTML tag, a numeric entity or a named entity.
const INLINE =
  /(`+)(.*?)\1|(?<!\\)<\/?[a-z][a-z0-9-]*(?:\s+[^\s"'=<>`/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>|&#(x[0-9a-f]{1,6}|\d{1,7});|&[a-z][a-z0-9]*;/gi;

/**
 * A heading's text as rendered: no link targets or HTML tags, entities decoded,
 * code spans literal. Named entities are dropped: the common ones (&amp;, &lt;,
 * &copy;, &nbsp;) are punctuation or symbols, which a slug drops anyway.
 */
function renderedText(heading) {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(INLINE, (match, ticks, code, number) => {
      if (ticks) return code;
      if (!number) return '';
      const point = Number(number.replace(/^x/i, '0x'));
      return point <= 0x10ffff ? String.fromCodePoint(point) : '';
    });
}

/** GitHub's heading anchor: keeps letters, marks, digits, `_` and `-`. */
export function slug(heading) {
  return renderedText(heading)
    .replace(/[`*]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
    .replace(/\s/g, '-');
}

/**
 * Anchors a Markdown file offers: ATX heading slugs (with -1, -2 suffixes), and
 * explicit name/id attributes, which keep their case.
 */
export function extractAnchors(text) {
  const stripped = stripBlocks(text);
  const outsideCode = stripCode(text);
  const seen = new Map();
  const headings = new Set();
  const explicit = new Set();
  for (const m of stripped.matchAll(/^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/gm)) {
    const base = slug(m[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    headings.add(n === 0 ? base : `${base}-${n}`);
  }
  for (const m of outsideCode.matchAll(/<a\b[^>]*?(?<![\w-])(?:name|id)=["']([^"']+)["']/gi)) {
    explicit.add(m[1]);
  }
  for (const m of outsideCode.matchAll(/(?<![\w-])id=["']([^"']+)["']/gi)) explicit.add(m[1]);
  return { headings, explicit };
}

/** Every link target in a Markdown file with its 1-based line number. */
export function extractLinks(text) {
  const links = [];
  stripCode(text)
    .split('\n')
    .forEach((line, i) => {
      const add = (href) => links.push({ line: i + 1, href });
      for (const m of line.matchAll(
        /\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g,
      )) {
        add(m[1].replace(/^<|>$/g, ''));
      }
      const ref = /^ {0,3}\[(?!\^)[^\]]+\]:\s*(<[^>]*>|\S+)/.exec(line);
      if (ref) add(ref[1].replace(/^<|>$/g, ''));
      for (const m of line.matchAll(/\b(?:href|src)=["']([^"']*)["']/gi)) add(m[1]);
    });
  return links;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * files: repo-relative POSIX paths of every listed file; read(rel) returns a
 * Markdown file's text and throws when it cannot; deleted: listed files that are
 * gone from the working tree. Returns { problems, checked }.
 */
export function checkMarkdown(files, read, deleted = []) {
  const gone = new Set(deleted);
  const fileSet = new Set(files.filter((f) => !gone.has(f)));
  const dirSet = new Set(['.']);
  for (const f of fileSet) {
    for (let d = path.posix.dirname(f); d !== '.' && !dirSet.has(d); d = path.posix.dirname(d)) {
      dirSet.add(d);
    }
  }
  const anchorCache = new Map();
  const anchorsOf = (rel) => {
    if (!anchorCache.has(rel)) anchorCache.set(rel, extractAnchors(read(rel)));
    return anchorCache.get(rel);
  };

  const problems = [];
  let checked = 0;
  for (const rel of files.filter(
    (f) => /\.md$/i.test(f) && !f.split('/').includes('node_modules'),
  )) {
    let text;
    try {
      text = read(rel);
    } catch (error) {
      problems.push(`${rel}: cannot read file (${error.message})`);
      continue;
    }
    for (const { line, href } of extractLinks(text)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) continue;
      checked++;
      const where = `${rel}:${line}`;
      if (href.includes('\\')) {
        problems.push(`${where}: backslash in link target ${href}`);
        continue;
      }
      const hash = href.indexOf('#');
      const rawFragment = hash === -1 ? '' : href.slice(hash + 1);
      const rawTarget = (hash === -1 ? href : href.slice(0, hash)).replace(/\?.*$/, '');
      const target = safeDecode(rawTarget);
      const fragment = safeDecode(rawFragment);
      if (target === null || fragment === null) {
        problems.push(`${where}: malformed % escape in ${href}`);
        continue;
      }
      let dest = rel;
      if (target) {
        dest = target.startsWith('/')
          ? path.posix.normalize(target.slice(1))
          : path.posix.normalize(path.posix.join(path.posix.dirname(rel), target));
        if (dest === '..' || dest.startsWith('../') || path.posix.isAbsolute(dest)) {
          problems.push(`${where}: ${href} points outside the repository`);
          continue;
        }
        dest = dest.replace(/\/+$/, '') || '.';
        if (!fileSet.has(dest) && !dirSet.has(dest)) {
          problems.push(`${where}: missing file ${href}`);
          continue;
        }
      }
      if (
        fragment &&
        fileSet.has(dest) &&
        /\.md$/i.test(dest) &&
        !/^L\d+(-L\d+)?$/.test(fragment)
      ) {
        let anchors;
        try {
          anchors = anchorsOf(dest);
        } catch (error) {
          problems.push(`${where}: cannot read ${dest} to check #${fragment} (${error.message})`);
          continue;
        }
        if (!anchors.headings.has(fragment.toLowerCase()) && !anchors.explicit.has(fragment)) {
          problems.push(`${where}: no heading for #${fragment} in ${dest}`);
        }
      }
    }
  }
  return { problems, checked };
}

function main() {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const list = (...args) =>
    execFileSync('git', ['ls-files', '-z', ...args], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((f) => f && !f.split('/').includes('node_modules'));
  const { problems, checked } = checkMarkdown(
    list('--cached', '--others', '--exclude-standard'),
    (rel) => readFileSync(path.join(root, rel), 'utf8'),
    list('--deleted'),
  );
  if (problems.length > 0) {
    console.error(`Markdown link problems (${problems.length}):\n${problems.join('\n')}`);
    process.exit(1);
  }
  if (checked === 0) {
    console.error('Checked 0 links: the link extraction is broken.');
    process.exit(1);
  }
  console.log(`Checked ${checked} relative links in Markdown files: all resolve.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
