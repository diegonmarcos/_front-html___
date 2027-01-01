// node tests/test-membership.mjs : the members equal the registry's HTML repos; mutations must be reported (needs the git-repos-master submodule).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { members, membershipProblems } = await import('../scripts/gen-gitmodules.mjs');
const rd = (f) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const d = rd('html-repos.json'), reg = rd('git-repos-master/0_registry/repos.json'), pages = rd('pages.json').pages.map((p) => p.repo);
assert.deepEqual(membershipProblems(d, reg, pages), []);
assert.deepEqual(members(d, reg), d.repos);
assert.ok(membershipProblems({ ...d, repos: d.repos.slice(1) }, reg).some((p) => p.includes('missing from this hub')));
assert.ok(membershipProblems({ ...d, repos: [...d.repos, 'cloudy-u-android'] }, reg).some((p) => p.includes('no longer declares')));
assert.ok(membershipProblems(d, reg, ['cloudy-u-android']).some((p) => p.includes('publishes GitHub Pages')));
console.log('ok');
