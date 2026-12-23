// Generate structured release/nightly changelogs from git history.
//
// Usage:
//   node .github/scripts/generate-changelog.mjs \
//     --mode nightly|release \
//     --version <version> \
//     [--tag <tag>] \
//     [--repo <owner/repo>] \
//     [--head <ref>] \
//     [--from <ref>] \
//     [--platforms <csv>] \
//     [--existing-body-file <path>] \
//     [--release-notes-json <path>] \
//     [--out-markdown <path>] \
//     [--out-updater-notes <path>] \
//     [--out-release-notes-json <path>]
//
// Zero external dependencies so it runs directly on GitHub Actions runners
// without needing `pnpm install`.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const CONVENTIONAL_RE = /^([a-zA-Z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/;
const RELEASE_BUMP_RE = /^release:\s*version\b/i;

const SECTIONS = [
  { key: 'breaking', title: 'Breaking Changes', maxItems: 100 },
  { key: 'feat', title: 'Features', maxItems: 100 },
  { key: 'fix', title: 'Bug Fixes', maxItems: 100 },
  { key: 'perf', title: 'Performance', maxItems: 60 },
  { key: 'refactor', title: 'Refactoring', maxItems: 60 },
  { key: 'other', title: 'Other Changes', maxItems: 60 },
];

const PRIMARY_KEYS = new Set(['breaking', 'feat', 'fix', 'perf', 'refactor']);
const MAX_UPDATER_ITEMS = 20;
const FALLBACK_NIGHTLY_LIMIT = 30;
const FALLBACK_RELEASE_LIMIT = 100;

function git(args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    if (allowFailure) return null;
    throw err;
  }
}

export function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      opts[key] = 'true';
    } else {
      opts[key] = next;
      i++;
    }
  }
  return opts;
}

export function parseCommit({ sha, shortSha, subject }) {
  const trimmed = subject.trim();
  const match = CONVENTIONAL_RE.exec(trimmed);
  if (!match) {
    return {
      sha,
      shortSha,
      rawSubject: trimmed,
      type: 'other',
      scope: '',
      breaking: false,
      description: trimmed,
      category: 'other',
      skip: false,
    };
  }
  const type = match[1].toLowerCase();
  const scope = (match[2] || '').trim();
  const breaking = Boolean(match[3]);
  const description = match[4].trim();
  const skip = RELEASE_BUMP_RE.test(trimmed);

  let category = 'other';
  if (breaking) {
    category = 'breaking';
  } else if (type === 'feat' || type === 'fix' || type === 'perf' || type === 'refactor') {
    category = type;
  }

  return {
    sha,
    shortSha,
    rawSubject: trimmed,
    type,
    scope,
    breaking,
    description,
    category,
    skip,
  };
}

export function categorizeCommits(commits) {
  const buckets = Object.fromEntries(SECTIONS.map((s) => [s.key, []]));
  for (const raw of commits) {
    const parsed = parseCommit(raw);
    if (parsed.skip) continue;
    buckets[parsed.category].push(parsed);
  }
  return buckets;
}

function formatCommitBullet(commit, repo) {
  const scopePrefix = commit.scope ? `**${commit.scope}**: ` : '';
  const ref = repo
    ? `([${commit.shortSha}](https://github.com/${repo}/commit/${commit.sha}))`
    : `(\`${commit.shortSha}\`)`;
  return `- ${scopePrefix}${commit.description} ${ref}`;
}

export function renderCommitSections(buckets, { repo = '' } = {}) {
  const totalCommits = SECTIONS.reduce((sum, s) => sum + buckets[s.key].length, 0);
  const primaryCount = SECTIONS.filter((s) => PRIMARY_KEYS.has(s.key)).reduce(
    (sum, s) => sum + buckets[s.key].length,
    0,
  );
  if (totalCommits === 0) return '';

  const parts = [];
  for (const section of SECTIONS) {
    const items = buckets[section.key];
    if (items.length === 0) continue;

    const shown = items.slice(0, section.maxItems);
    const remaining = items.length - shown.length;
    const bullets = shown.map((c) => formatCommitBullet(c, repo));
    if (remaining > 0) {
      bullets.push(`- *...and ${remaining} more commits (see Full Changelog below)*`);
    }

    const collapseOther =
      section.key === 'other' && primaryCount > 0 && (items.length > 8 || totalCommits > 20);
    if (collapseOther) {
      parts.push(
        `<details>\n<summary>${section.title} (${items.length})</summary>\n\n${bullets.join('\n')}\n\n</details>`,
      );
    } else {
      parts.push(`### ${section.title}\n\n${bullets.join('\n')}`);
    }
  }

  return parts.join('\n\n');
}

export function buildNoteItems(buckets, { maxItems = MAX_UPDATER_ITEMS } = {}) {
  const ordered = [];
  for (const section of SECTIONS) {
    ordered.push(...buckets[section.key]);
  }
  if (ordered.length === 0) return [];

  const formatNote = (commit) => {
    const prefix =
      commit.type !== 'other'
        ? commit.scope
          ? `${commit.type}(${commit.scope}): `
          : `${commit.type}: `
        : '';
    // Avoid accidental ` 1. ` sequences that UpdaterWindow.parseNumberedList splits on.
    const cleanDesc = commit.description.replace(/(^|\s)(\d+)\.\s+/g, '$1$2) ');
    return `${prefix}${cleanDesc}`;
  };

  const items = ordered.slice(0, maxItems).map(formatNote);
  const remaining = ordered.length - items.length;
  if (remaining > 0) {
    items.push(`...and ${remaining} more changes (see GitHub Release for full changelog)`);
  }
  return items;
}

export function formatNumberedNotes(items) {
  return items.map((item, idx) => `${idx + 1}. ${item}`).join('\n');
}

export function extractExistingChangelogSection(existingBody) {
  if (!existingBody) return '';
  const startIdx = existingBody.indexOf("## What's Changed");
  if (startIdx === -1) return '';
  let section = existingBody.slice(startIdx);
  section = section.replace(/\n*<!--\s*nightly-sha:\s*[0-9a-f]{7,40}\s*-->\s*$/i, '').trim();
  return section;
}

export function renderMarkdown({
  mode,
  version,
  headSha,
  platforms = '',
  repo = '',
  commits = [],
  compareBase = '',
  compareHead = '',
  highlights = [],
  existingBody = '',
  sameCommitRebuild = false,
  noteOverride = '',
}) {
  const shortSha = headSha.slice(0, 7);
  const buckets = categorizeCommits(commits);
  const sectionsMd = renderCommitSections(buckets, { repo });
  const lines = [];

  if (mode === 'nightly') {
    lines.push(`Nightly build \`${version}\` from commit \`${shortSha}\`.`);
    if (platforms) {
      lines.push('');
      lines.push(`Built platforms: \`${platforms}\``);
    }

    const preserved = sameCommitRebuild ? extractExistingChangelogSection(existingBody) : '';
    if (preserved) {
      lines.push('');
      lines.push(preserved);
    } else if (sectionsMd) {
      lines.push('');
      lines.push("## What's Changed");
      if (noteOverride) {
        lines.push('');
        lines.push(noteOverride);
      }
      lines.push('');
      lines.push(sectionsMd);
      if (repo && compareBase && compareHead && compareBase !== compareHead) {
        lines.push('');
        lines.push(`**Full Changelog**: https://github.com/${repo}/compare/${compareBase}...${compareHead}`);
      }
    } else {
      lines.push('');
      lines.push(
        noteOverride || `Rebuild of commit \`${shortSha}\` (no new commits since previous nightly).`,
      );
    }

    lines.push('');
    lines.push(`<!-- nightly-sha: ${headSha} -->`);
    return `${lines.join('\n')}\n`;
  }

  // Stable release mode
  if (highlights.length > 0) {
    lines.push('## Highlights');
    lines.push('');
    for (const item of highlights) {
      lines.push(`- ${item}`);
    }
  }

  if (sectionsMd) {
    if (lines.length > 0) lines.push('');
    lines.push("## What's Changed");
    lines.push('');
    lines.push(sectionsMd);
  } else if (lines.length === 0) {
    lines.push(`Release \`${version}\`.`);
  }

  if (repo && compareBase && compareHead && compareBase !== compareHead) {
    lines.push('');
    lines.push(`**Full Changelog**: https://github.com/${repo}/compare/${compareBase}...${compareHead}`);
  }

  return `${lines.join('\n')}\n`;
}

export function updateReleaseNotesJson(existingData, { version, date, notes }) {
  const existingReleases =
    existingData && typeof existingData === 'object' && existingData.releases
      ? existingData.releases
      : {};
  if (existingReleases[version] && Array.isArray(existingReleases[version].notes)) {
    return { releases: existingReleases };
  }
  const nextReleases = {
    [version]: {
      date,
      notes,
    },
    ...existingReleases,
  };
  return { releases: nextReleases };
}

function resolveCommitSha(ref) {
  if (!ref) return null;
  return git(['rev-parse', '--verify', `${ref}^{commit}`], { allowFailure: true });
}

function isAncestor(ancestor, descendant) {
  return git(['merge-base', '--is-ancestor', ancestor, descendant], { allowFailure: true }) !== null;
}

function findPreviousVersionTag(headSha, excludeTag) {
  const output = git(['tag', '--merged', headSha, '--list', 'v*', '--sort=-v:refname'], {
    allowFailure: true,
  });
  if (!output) return null;
  const tags = output.split('\n').map((t) => t.trim()).filter(Boolean);
  for (const tag of tags) {
    if (excludeTag && tag === excludeTag) continue;
    const tagSha = resolveCommitSha(tag);
    if (tagSha && tagSha === headSha) continue;
    return tag;
  }
  return null;
}

function readGitCommits(rangeSpec, maxCount = 0) {
  const args = ['log', '--no-merges', '--format=%H%x1f%h%x1f%s'];
  if (maxCount > 0) args.push(`--max-count=${maxCount}`);
  args.push(rangeSpec);
  const raw = git(args, { allowFailure: true });
  if (!raw) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, shortSha, ...rest] = line.split('\x1f');
      return { sha, shortSha, subject: rest.join('\x1f') };
    });
}

function resolveCommitsForRun({ mode, headSha, fromRef, tag, existingBody }) {
  const shortHead = headSha.slice(0, 7);

  if (mode === 'nightly') {
    const fromSha = resolveCommitSha(fromRef);
    if (fromSha) {
      if (fromSha === headSha) {
        if (extractExistingChangelogSection(existingBody)) {
          return {
            commits: [],
            compareBase: '',
            compareHead: shortHead,
            sameCommitRebuild: true,
            noteOverride: '',
          };
        }
        // First time adding a changelog on a forced rebuild: show recent commits.
        const prevTag = findPreviousVersionTag(headSha, tag);
        const range = prevTag ? `${prevTag}..${headSha}` : headSha;
        return {
          commits: readGitCommits(range, FALLBACK_NIGHTLY_LIMIT),
          compareBase: prevTag || '',
          compareHead: shortHead,
          sameCommitRebuild: false,
          noteOverride: prevTag
            ? `_Recent changes since \`${prevTag}\` (latest ${FALLBACK_NIGHTLY_LIMIT} commits):_`
            : `_Recent changes (latest ${FALLBACK_NIGHTLY_LIMIT} commits):_`,
        };
      }
      if (isAncestor(fromSha, headSha)) {
        return {
          commits: readGitCommits(`${fromSha}..${headSha}`),
          compareBase: fromSha.slice(0, 7),
          compareHead: shortHead,
          sameCommitRebuild: false,
          noteOverride: '',
        };
      }
      const base = git(['merge-base', fromSha, headSha], { allowFailure: true });
      if (base) {
        return {
          commits: readGitCommits(`${base}..${headSha}`),
          compareBase: base.slice(0, 7),
          compareHead: shortHead,
          sameCommitRebuild: false,
          noteOverride: '',
        };
      }
    }

    // First nightly or unreachable previous SHA: fall back to commits since latest v* tag.
    const prevTag = findPreviousVersionTag(headSha, tag);
    const range = prevTag ? `${prevTag}..${headSha}` : headSha;
    return {
      commits: readGitCommits(range, FALLBACK_NIGHTLY_LIMIT),
      compareBase: prevTag || '',
      compareHead: shortHead,
      sameCommitRebuild: false,
      noteOverride: prevTag
        ? `_Recent changes since \`${prevTag}\` (latest ${FALLBACK_NIGHTLY_LIMIT} commits):_`
        : `_Recent changes (latest ${FALLBACK_NIGHTLY_LIMIT} commits):_`,
    };
  }

  // Release mode
  const explicitFromSha = resolveCommitSha(fromRef);
  if (explicitFromSha && explicitFromSha !== headSha) {
    return {
      commits: readGitCommits(`${explicitFromSha}..${headSha}`),
      compareBase: fromRef,
      compareHead: tag || shortHead,
      sameCommitRebuild: false,
      noteOverride: '',
    };
  }

  const prevTag = findPreviousVersionTag(headSha, tag);
  if (prevTag) {
    return {
      commits: readGitCommits(`${prevTag}..${headSha}`),
      compareBase: prevTag,
      compareHead: tag || shortHead,
      sameCommitRebuild: false,
      noteOverride: '',
    };
  }

  return {
    commits: readGitCommits(headSha, FALLBACK_RELEASE_LIMIT),
    compareBase: '',
    compareHead: tag || shortHead,
    sameCommitRebuild: false,
    noteOverride: '',
  };
}

function writeOut(filePath, content) {
  const dir = dirname(filePath);
  if (dir && dir !== '.') mkdirSync(dir, { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const mode = opts.mode === 'release' ? 'release' : 'nightly';
  const version = opts.version || '';
  const tag = opts.tag || '';
  const repo = opts.repo || process.env.GH_REPO || process.env.GITHUB_REPOSITORY || '';
  const headRef = opts.head || 'HEAD';
  const fromRef = opts.from || '';
  const platforms = opts.platforms || '';

  const headSha = resolveCommitSha(headRef);
  if (!headSha) {
    throw new Error(`Unable to resolve commit for --head ${headRef}`);
  }

  const existingBody =
    opts['existing-body-file'] && existsSync(opts['existing-body-file'])
      ? readFileSync(opts['existing-body-file'], 'utf8')
      : '';

  let existingReleaseNotes = null;
  let highlights = [];
  if (opts['release-notes-json'] && existsSync(opts['release-notes-json'])) {
    existingReleaseNotes = JSON.parse(readFileSync(opts['release-notes-json'], 'utf8'));
    const entry = existingReleaseNotes?.releases?.[version];
    if (entry && Array.isArray(entry.notes)) {
      highlights = entry.notes;
    }
  }

  const { commits, compareBase, compareHead, sameCommitRebuild, noteOverride } = resolveCommitsForRun({
    mode,
    headSha,
    fromRef,
    tag,
    existingBody,
  });

  const markdown = renderMarkdown({
    mode,
    version,
    headSha,
    platforms,
    repo,
    commits,
    compareBase,
    compareHead,
    highlights,
    existingBody,
    sameCommitRebuild,
    noteOverride,
  });

  const buckets = categorizeCommits(commits);
  const noteItems = highlights.length > 0 ? highlights : buildNoteItems(buckets);
  const fallbackNote =
    mode === 'nightly'
      ? `Nightly build ${version} (${headSha.slice(0, 7)})`
      : `Release ${version}`;
  const updaterNotes = formatNumberedNotes(noteItems.length > 0 ? noteItems : [fallbackNote]);

  if (opts['out-markdown']) {
    writeOut(opts['out-markdown'], markdown);
  } else {
    process.stdout.write(markdown);
  }

  if (opts['out-updater-notes']) {
    writeOut(opts['out-updater-notes'], `${updaterNotes}\n`);
  }

  if (opts['out-release-notes-json']) {
    const today = new Date().toISOString().slice(0, 10);
    const updated = updateReleaseNotesJson(existingReleaseNotes, {
      version,
      date: today,
      notes: noteItems.length > 0 ? noteItems : [fallbackNote],
    });
    writeOut(opts['out-release-notes-json'], `${JSON.stringify(updated, null, 2)}\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
