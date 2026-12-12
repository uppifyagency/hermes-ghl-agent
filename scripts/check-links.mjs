#!/usr/bin/env node
// Checks relative links in the repository's Markdown and HTML: the target file or directory
// must exist, and a #fragment into a Markdown file must match one of its headings (GitHub
// slugs). External links (http, https, mailto) are not fetched.
//
//   node scripts/check-links.mjs [--all] [--allow <path>]...   exit 0 all good, 1 broken links
//
// Default scope: the top-level READMEs, docs/ and site/. --all checks every Markdown and HTML
// file in the repository.
// --allow names a target that another open PR adds (for example docs/install.md).
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', '.git', 'artifacts', 'clients', 'tmp']);
const args = process.argv.slice(2);
const allowed = new Set();
for (let i = 0; i < args.length; i++) if (args[i] === '--allow') allowed.add(args[++i]);
const all = args.includes('--all');
const inScope = (file) => {
  const rel = relative(ROOT, file);
  return all || /^README(\.[a-z]+)?\.md$/.test(rel) || rel.startsWith('docs/') || rel.startsWith('site/');
};

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (['.md', '.html'].includes(extname(p))) out.push(p);
  }
  return out;
}

function slug(text) {
  return text.trim().toLowerCase()
    .replace(/`/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

const anchorCache = new Map();
function anchors(file) {
  if (!anchorCache.has(file)) {
    const seen = new Map();
    const set = new Set();
    let fence = false;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (/^```/.test(line)) fence = !fence;
      const m = !fence && line.match(/^#{1,6}\s+(.*)$/);
      if (!m) continue;
      const base = slug(m[1]);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      set.add(n ? `${base}-${n}` : base);
    }
    anchorCache.set(file, set);
  }
  return anchorCache.get(file);
}

function linksOf(file) {
  let text = readFileSync(file, 'utf8');
  if (file.endsWith('.md')) text = text.replace(/^```[\s\S]*?^```/gm, '');
  const found = [];
  for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) found.push(m[1]);
  for (const m of text.matchAll(/(?:href|src)="([^"]+)"/g)) found.push(m[1]);
  return found;
}

const broken = [];
let checked = 0;
for (const file of walk(ROOT).filter(inScope)) {
  for (const link of linksOf(file)) {
    if (/^(https?:|mailto:|data:)/.test(link)) continue;
    checked++;
    const [pathPart, fragment] = link.split('#');
    const target = pathPart ? resolve(dirname(file), decodeURIComponent(pathPart.split('?')[0])) : file;
    const rel = relative(ROOT, target);
    if (allowed.has(rel)) continue;
    if (!existsSync(target)) { broken.push(`${relative(ROOT, file)}: ${link} (missing ${rel})`); continue; }
    if (fragment && target.endsWith('.md') && !anchors(target).has(fragment)) {
      broken.push(`${relative(ROOT, file)}: ${link} (no heading #${fragment} in ${rel})`);
    }
  }
}
for (const b of broken) console.log(`BROKEN ${b}`);
console.log(`links checked: ${checked}, broken: ${broken.length}`);
process.exit(broken.length ? 1 : 0);
