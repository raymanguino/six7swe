// Checks relative links in the repo's Markdown files: the target file or
// directory must exist and a #fragment must match a heading in the target.
// External URLs, mailto links and files under node_modules are skipped.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const files = execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter((f) => f && !f.split('/').includes('node_modules'));

function stripCode(text) {
  return text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, (m) => m.replace(/[^\n]/g, ''));
}

function slug(heading) {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

const anchorCache = new Map();
function anchorsOf(file) {
  if (!anchorCache.has(file)) {
    const seen = new Map();
    const anchors = new Set();
    for (const m of stripCode(readFileSync(file, 'utf8')).matchAll(
      /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm,
    )) {
      const base = slug(m[1]);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      anchors.add(n === 0 ? base : `${base}-${n}`);
    }
    anchorCache.set(file, anchors);
  }
  return anchorCache.get(file);
}

const problems = [];
for (const rel of files) {
  const abs = path.join(root, rel);
  const lines = stripCode(readFileSync(abs, 'utf8')).split('\n');
  lines.forEach((line, i) => {
    const text = line.replace(/`[^`]*`/g, (m) => ' '.repeat(m.length));
    for (const m of text.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      const href = m[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) continue;
      const [target, fragment] = href.split('#');
      const dest = target ? path.resolve(path.dirname(abs), decodeURIComponent(target)) : abs;
      if (!existsSync(dest)) {
        problems.push(`${rel}:${i + 1}: missing file ${href}`);
        continue;
      }
      if (fragment && statSync(dest).isFile() && dest.endsWith('.md')) {
        if (!anchorsOf(dest).has(decodeURIComponent(fragment).toLowerCase())) {
          problems.push(
            `${rel}:${i + 1}: no heading for #${fragment} in ${path.relative(root, dest)}`,
          );
        }
      }
    }
  });
}

if (problems.length > 0) {
  console.error(`Dead Markdown links (${problems.length}):\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`Checked relative links in ${files.length} Markdown files: all resolve.`);
