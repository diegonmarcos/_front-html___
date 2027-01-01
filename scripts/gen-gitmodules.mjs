#!/usr/bin/env node
// Generate html-repos.json "repos" and .gitmodules from the registry, and guard that nothing drifts.
//
// Membership is NOT hand-listed: it is every repo the registry (_git-repos-master 0_registry/repos.json) marks `pages: true`
// (it declares a Pages/HTML deploy) and that is not z-archived_*, minus the fixed `base` entries of html-repos.json.
//
//   node scripts/gen-gitmodules.mjs            derive the members, rewrite html-repos.json and .gitmodules
//   node scripts/gen-gitmodules.mjs --check    write nothing; exit 1 when an HTML repo of the registry (or a pages.json repo) is
//                                              missing, a member no longer declares an HTML deploy, .gitmodules differs, a
//                                              declared repo has no gitlink, or a gitlink is not declared
//   --registry <repos.json>                    registry file (default: the git-repos-master submodule; CI also passes the live one)
//   --live                                     with --check: also ask GitHub (GH_TOKEN) that every public member still has HTML
//                                              (a .html file or a Pages site) and is not archived
//
// New repo: mark it pages:true in the registry, bump the git-repos-master pin, run this script, then pin the gitlink:
//   git update-index --add --cacheinfo 160000,$(git ls-remote <url> HEAD | cut -f1),<path>
// (a gitlink is committed by hand: the site's ship engine never stages submodules).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ghName = (r) => r.url.replace(/^.*[/:]/, '').replace(/\.git$/, '');

// The repos the registry says deploy HTML (base entries keep their own folders).
export function members(d, reg) {
  const base = new Set(d.base.map((b) => b.repo));
  const want = reg.repos.filter((r) => r.pages && !r.name.startsWith('z-archived_')).map(ghName).filter((n) => !base.has(n));
  return [...d.repos.filter((n) => want.includes(n)), ...want.filter((n) => !d.repos.includes(n)).sort()];
}
export function membershipProblems(d, reg, pages = []) {
  const want = members(d, reg), have = new Set(d.repos), base = new Set(d.base.map((b) => b.repo)), out = [];
  for (const n of want) if (!have.has(n)) out.push(`HTML repo ${n} of the registry is missing from this hub`);
  for (const n of have) if (!want.includes(n)) out.push(`member ${n} no longer declares an HTML deploy in the registry`);
  for (const p of pages) if (!have.has(p) && !base.has(p) && p !== '_front-html___') out.push(`${p} publishes GitHub Pages (pages.json) but is not a member: mark it pages:true in the registry`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
const FILE = join(ROOT, 'html-repos.json');
const decl = JSON.parse(readFileSync(FILE, 'utf8'));
const opt = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
const check = process.argv.includes('--check');
const reg = JSON.parse(readFileSync(opt('--registry') || join(ROOT, 'git-repos-master/0_registry/repos.json'), 'utf8'));
if (!check) decl.repos = members(decl, reg);
const htmlEntries = [...decl.base, ...decl.repos.map((r) => ({ path: r, repo: r }))];
// `sources` = submodules that feed this hub's generators (git-repos-master for 00_repos-tree), not html repos: mounted, never deployed or indexed
const entries = [...htmlEntries, ...(decl.sources || [])];

// deploy set = declared repos minus no_deploy (private, submodule-only)
const deploy = htmlEntries.filter((e) => !(e.repo in (decl.no_deploy || {}))).map((e) => e.repo);
const dup = entries.map((e) => e.path).filter((p, i, a) => a.indexOf(p) !== i);
if (dup.length) { console.error(`html-repos.json: duplicate path ${dup.join(', ')}`); process.exit(1); }

const text = [
  '# GENERATED FILE: DO NOT EDIT. `node scripts/gen-gitmodules.mjs` derives it from html-repos.json.',
  '# Guard: `node scripts/gen-gitmodules.mjs --check` (CI: pages-drift).',
  '',
  ...entries.map((e) => `[submodule "${e.path}"]\n\tpath = ${e.path}\n\turl = https://github.com/${decl.owner}/${e.repo}.git\n\tbranch = ${decl.branch}\n`),
].join('\n');

const file = join(ROOT, '.gitmodules');
if (!check) {
  writeFileSync(FILE, JSON.stringify(decl, null, 2) + '\n');
  writeFileSync(file, text);
  console.log(`wrote .gitmodules (${entries.length} submodules)`);
  process.exit(0);
}
let bad = 0;
const pagesFile = join(ROOT, 'pages.json');
for (const p of membershipProblems(decl, reg, existsSync(pagesFile) ? JSON.parse(readFileSync(pagesFile, 'utf8')).pages.map((x) => x.repo) : [])) { console.error(p); bad = 1; }
if (process.argv.includes('--live')) {
  const priv = new Set(reg.repos.filter((r) => r.private).map(ghName));
  const gh = (path) => JSON.parse(execFileSync(process.env.GH || 'gh', ['api', path], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }));
  for (const n of decl.repos) {
    if (priv.has(n)) { console.log(`note: ${n} is private, not checked live`); continue; }
    const m = gh(`repos/${decl.owner}/${n}`);
    if (m.archived) { console.error(`member ${n} is archived: it no longer deploys HTML`); bad = 1; continue; }
    if (!m.has_pages && !gh(`repos/${decl.owner}/${n}/git/trees/HEAD?recursive=1`).tree.some((x) => x.type === 'blob' && x.path.endsWith('.html') && !/(^|\/)README\.html$/.test(x.path))) { console.error(`member ${n} holds no HTML and no Pages site`); bad = 1; }
  }
}
for (const r of Object.keys(decl.no_deploy || {})) { if (!entries.some((e) => e.repo === r)) { console.error(`no_deploy ${r} is not a declared repo`); bad = 1; } if (deploy.includes(r)) { console.error(`${r} is private but in the deploy set`); bad = 1; } }
if ((existsSync(file) ? readFileSync(file, 'utf8') : '') !== text) { console.error('.gitmodules differs from html-repos.json: run node scripts/gen-gitmodules.mjs'); bad = 1; }
const links = new Set(execFileSync('git', ['-C', ROOT, 'ls-files', '--stage'], { encoding: 'utf8' })
  .split('\n').filter((l) => l.startsWith('160000')).map((l) => l.split('\t')[1]));
const unpinned = decl.unpinned || {};
for (const e of entries) if (!links.has(e.path) && !(e.repo in unpinned)) { console.error(`declared html repo ${e.repo} has no gitlink at ${e.path}`); bad = 1; }
for (const p of links) if (!entries.some((e) => e.path === p)) { console.error(`gitlink ${p} is not a declared html repo`); bad = 1; }
for (const r of Object.keys(unpinned)) console.log(`note: ${r} declared but unpinned (${unpinned[r]})`);
if (!bad) console.log(`submodules match html-repos.json (${entries.length})`);
process.exit(bad);
}
