// Run with: node --test .github/scripts/generate-changelog.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildNoteItems,
  categorizeCommits,
  extractExistingChangelogSection,
  formatNumberedNotes,
  parseCommit,
  renderMarkdown,
  updateReleaseNotesJson,
} from './generate-changelog.mjs';

const mkCommit = (sha, subject) => ({
  sha: sha.padEnd(40, '0'),
  shortSha: sha.slice(0, 7),
  subject,
});

test('parses conventional commits and skips release version bumps', () => {
  const feat = parseCommit(mkCommit('1111111', 'feat(tts): add Tencent Cloud TTS'));
  assert.equal(feat.category, 'feat');
  assert.equal(feat.scope, 'tts');
  assert.equal(feat.description, 'add Tencent Cloud TTS');
  assert.equal(feat.skip, false);

  const breaking = parseCommit(mkCommit('2222222', 'refactor(api)!: change response format'));
  assert.equal(breaking.category, 'breaking');
  assert.equal(breaking.breaking, true);

  const bump = parseCommit(mkCommit('3333333', 'release: version 0.12.26 (#8009)'));
  assert.equal(bump.skip, true);

  const plain = parseCommit(mkCommit('4444444', 'Update README'));
  assert.equal(plain.category, 'other');
  assert.equal(plain.description, 'Update README');
});

test('renders nightly markdown with categories, compare link, and nightly-sha marker', () => {
  const commits = [
    mkCommit('aaaaaaa', 'feat(tts): add Alibaba Cloud TTS'),
    mkCommit('bbbbbbb', 'fix(tts): align highlight transitions'),
    mkCommit('ccccccc', 'chore(deps): bump foo'),
  ];
  const md = renderMarkdown({
    mode: 'nightly',
    version: '0.12.26-2026122312',
    headSha: 'a'.repeat(40),
    platforms: 'android,windows,linux',
    repo: 'Coin-233/readest',
    commits,
    compareBase: '9999999',
    compareHead: 'aaaaaaa',
  });

  assert.match(md, /Nightly build `0\.12\.26-2026122312` from commit `aaaaaaa`\./);
  assert.match(md, /Built platforms: `android,windows,linux`/);
  assert.match(md, /## What's Changed/);
  assert.match(md, /### Features/);
  assert.match(md, /\*\*tts\*\*: add Alibaba Cloud TTS/);
  assert.match(md, /### Bug Fixes/);
  assert.match(md, /\*\*Full Changelog\*\*: https:\/\/github\.com\/Coin-233\/readest\/compare\/9999999\.\.\.aaaaaaa/);
  assert.match(md, /<!-- nightly-sha: a{40} -->\n$/);
});

test('preserves existing nightly changelog section on same-commit rebuild', () => {
  const existingBody = [
    'Nightly build `0.12.26-2026122212` from commit `aaaaaaa`.',
    '',
    'Built platforms: `android,windows,linux`',
    '',
    "## What's Changed",
    '',
    '### Features',
    '',
    '- **tts**: add Alibaba Cloud TTS (`aaaaaaa`)',
    '',
    '<!-- nightly-sha: ' + 'a'.repeat(40) + ' -->',
  ].join('\n');

  assert.ok(extractExistingChangelogSection(existingBody).startsWith("## What's Changed"));

  const md = renderMarkdown({
    mode: 'nightly',
    version: '0.12.26-2026122312',
    headSha: 'a'.repeat(40),
    platforms: 'macos',
    repo: 'Coin-233/readest',
    commits: [],
    existingBody,
    sameCommitRebuild: true,
  });

  assert.match(md, /Nightly build `0\.12\.26-2026122312`/);
  assert.match(md, /Built platforms: `macos`/);
  assert.match(md, /add Alibaba Cloud TTS/);
  assert.match(md, /<!-- nightly-sha: a{40} -->\n$/);
});

test('collapses large Other Changes section when primary changes exist', () => {
  const commits = [
    mkCommit('aaaaaaa', 'feat(reader): add image tab'),
    ...Array.from({ length: 10 }, (_, i) => mkCommit(`${i}bbbbbb`, `chore: task ${i}`)),
  ];
  const md = renderMarkdown({
    mode: 'release',
    version: '0.12.27',
    headSha: 'a'.repeat(40),
    repo: 'Coin-233/readest',
    commits,
    compareBase: 'v0.12.26',
    compareHead: 'v0.12.27',
  });

  assert.match(md, /<details>\n<summary>Other Changes \(10\)<\/summary>/);
  assert.match(md, /compare\/v0\.12\.26\.\.\.v0\.12\.27/);
});

test('formats updater notes compatible with UpdaterWindow.parseNumberedList', () => {
  const buckets = categorizeCommits([
    mkCommit('aaaaaaa', 'fix(tts): handle 1. first edge case'),
    mkCommit('bbbbbbb', 'feat(tts): add voice engine'),
  ]);
  const items = buildNoteItems(buckets);
  const numbered = formatNumberedNotes(items);

  // Mirror UpdaterWindow.tsx parseNumberedList
  const parsed = numbered
    .split(/(?:^|\s)\d+\.\s/)
    .map((s) => s.trim())
    .filter(Boolean);

  assert.deepEqual(parsed, [
    'feat(tts): add voice engine',
    'fix(tts): handle 1) first edge case',
  ]);
});

test('updates release-notes.json without overwriting existing version entries', () => {
  const base = {
    releases: {
      '0.12.26': { date: '2026-11-27', notes: ['Curated note'] },
    },
  };

  const kept = updateReleaseNotesJson(base, {
    version: '0.12.26',
    date: '2026-12-23',
    notes: ['Generated note'],
  });
  assert.deepEqual(kept.releases['0.12.26'].notes, ['Curated note']);

  const added = updateReleaseNotesJson(base, {
    version: '0.12.27',
    date: '2026-12-23',
    notes: ['feat(tts): new engine'],
  });
  assert.deepEqual(Object.keys(added.releases), ['0.12.27', '0.12.26']);
  assert.deepEqual(added.releases['0.12.27'], {
    date: '2026-12-23',
    notes: ['feat(tts): new engine'],
  });
});
