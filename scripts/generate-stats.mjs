#!/usr/bin/env node

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const USER = process.env.GH_USER || 'shobhit-28';
const TOKEN = process.env.GH_TOKEN;
const OUT_DIR = process.env.OUT_DIR || 'assets/stats';
const EXCLUDE_LANGS = new Set(
  (process.env.EXCLUDE_LANGS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);

const THEME = {
  bg: '#1a1b27',
  border: '#2a2e42',
  title: '#ED2B2A',
  text: '#a9b1d6',
  muted: '#565f89',
  accent: '#70a5fd',
  accent2: '#bf91f3',
  accent3: '#38bdae',
  grid: '#24283b',
};
const FONT = `'Segoe UI', Ubuntu, 'Helvetica Neue', Arial, sans-serif`;

if (!TOKEN) {
  console.error('GH_TOKEN is not set.');
  process.exit(1);
}

/* ----------------------------------------------------------------------- */
/* API                                                                      */
/* ----------------------------------------------------------------------- */

async function gql(query, variables = {}) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'profile-stats-generator',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors, null, 2));
  return json.data;
}

async function fetchProfile() {
  const data = await gql(
    `query($login: String!) {
      user(login: $login) {
        name
        login
        createdAt
        followers { totalCount }
        pullRequests { totalCount }
        issues { totalCount }
        repositoriesContributedTo(
          first: 1
          contributionTypes: [COMMIT, PULL_REQUEST, ISSUE, REPOSITORY]
        ) { totalCount }
      }
    }`,
    { login: USER },
  );
  if (!data.user) throw new Error(`User "${USER}" not found`);
  return data.user;
}

async function fetchRepos() {
  const repos = [];
  let cursor = null;
  do {
    const data = await gql(
      `query($login: String!, $cursor: String) {
        user(login: $login) {
          repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false) {
            pageInfo { hasNextPage endCursor }
            nodes {
              stargazerCount
              languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
                edges { size node { name color } }
              }
            }
          }
        }
      }`,
      { login: USER, cursor },
    );
    const page = data.user.repositories;
    repos.push(...page.nodes);
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return repos;
}

/** One request per calendar year (the API caps a range at one year). */
async function fetchContributions(createdAt) {
  const now = new Date();
  const startYear = new Date(createdAt).getUTCFullYear();
  const days = new Map();
  let commits = 0;

  for (let year = startYear; year <= now.getUTCFullYear(); year++) {
    const from = new Date(Math.max(Date.UTC(year, 0, 1), new Date(createdAt).getTime()));
    const to = new Date(Math.min(Date.UTC(year, 11, 31, 23, 59, 59), now.getTime()));
    const data = await gql(
      `query($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) {
          contributionsCollection(from: $from, to: $to) {
            totalCommitContributions
            contributionCalendar {
              weeks { contributionDays { date contributionCount } }
            }
          }
        }
      }`,
      { login: USER, from: from.toISOString(), to: to.toISOString() },
    );
    const cc = data.user.contributionsCollection;
    commits += cc.totalCommitContributions;
    for (const week of cc.contributionCalendar.weeks) {
      for (const d of week.contributionDays) days.set(d.date, d.contributionCount);
    }
  }

  const sorted = [...days.entries()]
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { days: sorted, commits };
}

/* ----------------------------------------------------------------------- */
/* Calculations                                                             */
/* ----------------------------------------------------------------------- */

function todayISO() {
  // en-CA formats as YYYY-MM-DD; respects the TZ env var.
  return new Date().toLocaleDateString('en-CA');
}

function computeStreaks(allDays) {
  const today = todayISO();
  const days = allDays.filter((d) => d.date <= today);
  const total = days.reduce((s, d) => s + d.count, 0);
  const firstContribution = days.find((d) => d.count > 0)?.date ?? days[0]?.date ?? today;

  // Longest streak
  let longest = { length: 0, start: null, end: null };
  let run = { length: 0, start: null };
  for (const d of days) {
    if (d.count > 0) {
      if (run.length === 0) run.start = d.date;
      run.length++;
      if (run.length > longest.length) longest = { length: run.length, start: run.start, end: d.date };
    } else {
      run = { length: 0, start: null };
    }
  }

  // Current streak — today with 0 contributions doesn't break it (the day isn't over).
  let i = days.length - 1;
  if (i >= 0 && days[i].date === today && days[i].count === 0) i--;
  let current = { length: 0, start: null, end: null };
  if (i >= 0 && days[i].count > 0) {
    current.end = days[i].date;
    while (i >= 0 && days[i].count > 0) {
      current.start = days[i].date;
      current.length++;
      i--;
    }
  }

  return { total, firstContribution, current, longest, today };
}

function computeLanguages(repos) {
  const totals = new Map();
  for (const repo of repos) {
    for (const { size, node } of repo.languages.edges) {
      if (EXCLUDE_LANGS.has(node.name.toLowerCase())) continue;
      const prev = totals.get(node.name) || { name: node.name, color: node.color || THEME.muted, size: 0 };
      prev.size += size;
      totals.set(node.name, prev);
    }
  }
  const list = [...totals.values()].sort((a, b) => b.size - a.size);
  const sum = list.reduce((s, l) => s + l.size, 0) || 1;
  return list.slice(0, 8).map((l) => ({ ...l, pct: (l.size / sum) * 100 }));
}

/* ----------------------------------------------------------------------- */
/* SVG helpers                                                              */
/* ----------------------------------------------------------------------- */

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const fmtNum = (n) => n.toLocaleString('en-US');

function fmtDate(iso, withYear = true) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
  });
}

function fmtRange(start, end, today) {
  if (!start) return 'No active streak';
  const sameYear = start.slice(0, 4) === end.slice(0, 4) && end.slice(0, 4) === today.slice(0, 4);
  const endLabel = end === today ? 'Today' : fmtDate(end, !sameYear);
  if (start === end) return end === today ? 'Today' : fmtDate(start, !sameYear);
  return `${fmtDate(start, !sameYear)} – ${endLabel}`;
}

function card({ width, height, title, body }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title || 'GitHub stats')}">
  <style>
    text { font-family: ${FONT}; }
    .title { font-size: 18px; font-weight: 600; fill: ${THEME.title}; }
    .label { font-size: 14px; fill: ${THEME.text}; }
    .value { font-size: 14px; font-weight: 700; fill: ${THEME.text}; }
    .muted { font-size: 12px; fill: ${THEME.muted}; }
    .fade { opacity: 0; animation: fadeIn .6s ease-out forwards; }
    @keyframes fadeIn { to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .fade { animation: none; opacity: 1; } }
  </style>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="${THEME.bg}" stroke="${THEME.border}"/>
  ${title ? `<text x="25" y="35" class="title">${esc(title)}</text>` : ''}
  ${body}
</svg>
`;
}

/* ----------------------------------------------------------------------- */
/* Cards                                                                    */
/* ----------------------------------------------------------------------- */

function overviewCard({ name, stats, totalContributions }) {
  const rows = [
    ['Total Stars Earned', stats.stars, THEME.accent],
    ['Commits (all time)', stats.commits, THEME.accent2],
    ['Pull Requests', stats.prs, THEME.accent3],
    ['Issues', stats.issues, THEME.accent],
    ['Contributed to', stats.contributedTo, THEME.accent2],
    ['Followers', stats.followers, THEME.accent3],
  ];
  const rowsSvg = rows
    .map(
      ([label, value, color], i) => `
    <g class="fade" style="animation-delay:${150 + i * 100}ms" transform="translate(25, ${62 + i * 24})">
      <circle cx="5" cy="-5" r="4" fill="${color}"/>
      <text x="18" y="0" class="label">${esc(label)}:</text>
      <text x="200" y="0" class="value">${fmtNum(value)}</text>
    </g>`,
    )
    .join('');

  const r = 54;
  const c = 2 * Math.PI * r;
  const ring = `
    <g transform="translate(400, 105)">
      <circle r="${r}" fill="none" stroke="${THEME.grid}" stroke-width="8"/>
      <circle r="${r}" fill="none" stroke="${THEME.title}" stroke-width="8" stroke-linecap="round"
        stroke-dasharray="${c}" stroke-dashoffset="${c}" transform="rotate(-90)">
        <animate attributeName="stroke-dashoffset" from="${c}" to="0" dur="1s" fill="freeze"/>
      </circle>
      <text y="4" text-anchor="middle" style="font-size:22px;font-weight:700;fill:${THEME.text}">${fmtNum(totalContributions)}</text>
      <text y="22" text-anchor="middle" class="muted" style="font-size:11px">contributions</text>
    </g>`;

  return card({ width: 495, height: 210, title: `${name}'s GitHub Stats`, body: rowsSvg + ring });
}

function languagesCard(langs) {
  const width = 350;
  const barX = 25;
  const barW = width - 50;
  let x = barX;
  const segments = langs
    .map((l) => {
      const w = Math.max((l.pct / 100) * barW, 2);
      const seg = `<rect x="${x.toFixed(2)}" y="52" width="${w.toFixed(2)}" height="10" fill="${l.color}"/>`;
      x += w;
      return seg;
    })
    .join('');

  const legend = langs
    .map((l, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      return `
    <g class="fade" style="animation-delay:${150 + i * 80}ms" transform="translate(${25 + col * 155}, ${92 + row * 26})">
      <circle cx="5" cy="-4" r="5" fill="${l.color}"/>
      <text x="16" y="0" class="label" style="font-size:13px">${esc(l.name)}</text>
      <text x="140" y="0" text-anchor="end" class="muted">${l.pct.toFixed(1)}%</text>
    </g>`;
    })
    .join('');

  const body = langs.length
    ? `<clipPath id="bar"><rect x="${barX}" y="52" width="${barW}" height="10" rx="5"/></clipPath>
       <g clip-path="url(#bar)">${segments}</g>${legend}`
    : `<text x="25" y="80" class="muted">No language data yet</text>`;

  return card({ width, height: 210, title: 'Most Used Languages', body });
}

function streakCard(s) {
  const width = 560;
  const height = 210;
  const col = width / 3;
  const r = 38;

  const stat = (cx, value, label, sub, delay) => `
    <g class="fade" style="animation-delay:${delay}ms">
      <text x="${cx}" y="98" text-anchor="middle" style="font-size:28px;font-weight:700;fill:${THEME.accent}">${fmtNum(value)}</text>
      <text x="${cx}" y="132" text-anchor="middle" class="label">${esc(label)}</text>
      <text x="${cx}" y="156" text-anchor="middle" class="muted">${esc(sub)}</text>
    </g>`;

  const center = col * 1.5;
  const currentSvg = `
    <g class="fade" style="animation-delay:300ms">
      <circle cx="${center}" cy="88" r="${r}" fill="none" stroke="${THEME.title}" stroke-width="5"/>
      <text x="${center}" y="98" text-anchor="middle" style="font-size:28px;font-weight:700;fill:${THEME.text}">${fmtNum(s.current.length)}</text>
      <text x="${center}" y="152" text-anchor="middle" style="font-size:14px;font-weight:700;fill:${THEME.title}">Current Streak</text>
      <text x="${center}" y="174" text-anchor="middle" class="muted">${esc(fmtRange(s.current.start, s.current.end, s.today))}</text>
    </g>`;

  const dividers = `
    <line x1="${col}" y1="40" x2="${col}" y2="${height - 40}" stroke="${THEME.border}"/>
    <line x1="${col * 2}" y1="40" x2="${col * 2}" y2="${height - 40}" stroke="${THEME.border}"/>`;

  const body =
    dividers +
    stat(col / 2, s.total, 'Total Contributions', `${fmtDate(s.firstContribution)} – Present`, 150) +
    currentSvg +
    stat(col * 2.5, s.longest.length, 'Longest Streak', s.longest.start ? fmtRange(s.longest.start, s.longest.end, '') : 'No streak yet', 450);

  return card({ width, height, title: '', body });
}

function activityCard(allDays, today) {
  const days = allDays.filter((d) => d.date <= today).slice(-31);
  const width = 850;
  const height = 300;
  const pad = { top: 60, right: 30, bottom: 45, left: 50 };
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;

  const rawMax = Math.max(...days.map((d) => d.count), 1);
  const step = Math.max(1, Math.ceil(rawMax / 4));
  const max = step * 4;

  const xAt = (i) => pad.left + (days.length > 1 ? (i / (days.length - 1)) * w : w / 2);
  const yAt = (v) => pad.top + h - (v / max) * h;

  const pts = days.map((d, i) => [xAt(i), yAt(d.count)]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${xAt(days.length - 1).toFixed(1)},${pad.top + h} L${pad.left},${pad.top + h} Z`;

  const grid = [0, 1, 2, 3, 4]
    .map((k) => {
      const v = k * step;
      const y = yAt(v);
      return `<line x1="${pad.left}" y1="${y}" x2="${pad.left + w}" y2="${y}" stroke="${THEME.grid}"/>
      <text x="${pad.left - 10}" y="${y + 4}" text-anchor="end" class="muted">${v}</text>`;
    })
    .join('');

  const xLabels = days
    .map((d, i) =>
      i % 3 === 0 || i === days.length - 1
        ? `<text x="${xAt(i)}" y="${pad.top + h + 22}" text-anchor="middle" class="muted">${Number(d.date.slice(8))}</text>`
        : '',
    )
    .join('');

  const dots = pts
    .map(([x, y], i) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" fill="${THEME.text}"><title>${fmtDate(days[i].date)}: ${days[i].count}</title></circle>`)
    .join('');

  const monthRange = days.length ? `${fmtDate(days[0].date)} – ${fmtDate(days[days.length - 1].date)}` : '';

  const body = `
  <defs>
    <linearGradient id="area" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${THEME.title}" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="${THEME.title}" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <text x="${width - 25}" y="35" text-anchor="end" class="muted">${esc(monthRange)}</text>
  ${grid}
  <g class="fade" style="animation-delay:200ms">
    <path d="${area}" fill="url(#area)"/>
    <path d="${line}" fill="none" stroke="${THEME.title}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${dots}
  </g>
  ${xLabels}
  <text x="${pad.left + w / 2}" y="${height - 8}" text-anchor="middle" class="muted">Day of month</text>`;

  return card({ width, height, title: 'Contributions — last 31 days', body });
}

/* ----------------------------------------------------------------------- */
/* Main                                                                     */
/* ----------------------------------------------------------------------- */

async function main() {
  console.log(`Generating stats for ${USER}…`);
  const profile = await fetchProfile();
  const [repos, contrib] = await Promise.all([fetchRepos(), fetchContributions(profile.createdAt)]);

  const streaks = computeStreaks(contrib.days);
  const languages = computeLanguages(repos);
  const stats = {
    stars: repos.reduce((s, r) => s + r.stargazerCount, 0),
    commits: contrib.commits,
    prs: profile.pullRequests.totalCount,
    issues: profile.issues.totalCount,
    contributedTo: profile.repositoriesContributedTo.totalCount,
    followers: profile.followers.totalCount,
  };
  const name = (profile.name || profile.login).split(' ')[0];

  await mkdir(OUT_DIR, { recursive: true });
  const files = {
    'overview.svg': overviewCard({ name, stats, totalContributions: streaks.total }),
    'languages.svg': languagesCard(languages),
    'streak.svg': streakCard(streaks),
    'activity.svg': activityCard(contrib.days, streaks.today),
  };
  for (const [file, svg] of Object.entries(files)) {
    await writeFile(path.join(OUT_DIR, file), svg);
    console.log(`  wrote ${path.join(OUT_DIR, file)}`);
  }
  console.log('Summary:', JSON.stringify({ ...stats, streaks: { total: streaks.total, current: streaks.current.length, longest: streaks.longest.length }, languages: languages.map((l) => l.name) }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
