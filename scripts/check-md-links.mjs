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
// Known limits (not handled): setext headings, multi-line link text,
// parentheses inside hrefs, and nested image links.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const blank = (text) => text.replace(/[^\n]/g, ' ');

/** Blanks fenced code blocks and HTML comments, keeping line numbers. */
export function stripBlocks(text) {
  const out = [];
  let fence = null;
  for (const line of text.split('\n')) {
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

/** GitHub's heading anchor: keeps letters, marks, digits, `_` and `-`. */
export function slug(heading) {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
    .replace(/\s/g, '-');
}

/** Anchors a Markdown file offers: ATX headings (with -1, -2 suffixes) and name/id attributes. */
export function extractAnchors(text) {
  const stripped = stripBlocks(text);
  const seen = new Map();
  const anchors = new Set();
  for (const m of stripped.matchAll(/^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/gm)) {
    const base = slug(m[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    anchors.add(n === 0 ? base : `${base}-${n}`);
  }
  for (const m of stripped.matchAll(/<a\b[^>]*?\b(?:name|id)=["']([^"']+)["']/gi)) {
    anchors.add(m[1].toLowerCase());
  }
  for (const m of stripped.matchAll(/\bid=["']([^"']+)["']/gi)) anchors.add(m[1].toLowerCase());
  return anchors;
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
      const ref = /^ {0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/.exec(line);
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
 * files: repo-relative POSIX paths of every file; read(rel) returns a Markdown
 * file's text (may throw when missing). Returns { problems, checked }.
 */
export function checkMarkdown(files, read) {
  const fileSet = new Set(files);
  const dirSet = new Set(['.']);
  for (const f of files) {
    for (let d = path.posix.dirname(f); d !== '.' && !dirSet.has(d); d = path.posix.dirname(d)) {
      dirSet.add(d);
    }
  }
  const anchorCache = new Map();
  const anchorsOf = (rel) => {
    if (!anchorCache.has(rel)) {
      let anchors = null;
      try {
        anchors = extractAnchors(read(rel));
      } catch {
        anchors = null;
      }
      anchorCache.set(rel, anchors);
    }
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
    } catch {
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
        const anchors = anchorsOf(dest);
        if (anchors && !anchors.has(fragment.toLowerCase())) {
          problems.push(`${where}: no heading for #${fragment} in ${dest}`);
        }
      }
    }
  }
  return { problems, checked };
}

function main() {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
    .split('\0')
    .filter((f) => f && !f.split('/').includes('node_modules'));
  const { problems, checked } = checkMarkdown(files, (rel) =>
    readFileSync(path.join(root, rel), 'utf8'),
  );
  if (problems.length > 0) {
    console.error(`Dead Markdown links (${problems.length}):\n${problems.join('\n')}`);
    process.exit(1);
  }
  if (checked === 0) {
    console.error('Checked 0 links: the link extraction is broken.');
    process.exit(1);
  }
  console.log(`Checked ${checked} relative links in Markdown files: all resolve.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
