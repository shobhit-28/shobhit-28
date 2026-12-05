#!/usr/bin/env node
/**
 * Self-hosted GitHub profile cards — dark + light, phone-friendly.
 *
 * Writes to OUT_DIR, one file per theme (…-dark.svg / …-light.svg):
 *   header     – name, rotating role line, animated code editor
 *   overview   – stars, commits, PRs, issues, contributed-to, followers
 *   languages  – top languages by code size across owned repos
 *   activity   – contributions over the last 31 days
 *
 * The README picks the right theme with <picture> + prefers-color-scheme.
 * The header and activity cards re-layout themselves on narrow (phone) widths.
 *
 * Env:
 *   GH_TOKEN       (required) token for the GraphQL API
 *   GH_USER        GitHub login (default: shobhit-28)
 *   OUT_DIR        output folder (default: assets/stats)
 *   EXCLUDE_LANGS  comma-separated languages to hide, e.g. "HTML,CSS"
 *   TZ             timezone used to decide what "today" is (e.g. Asia/Kolkata)
 *
 * No dependencies — needs Node 18+ (built-in fetch).
 */
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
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

/* ----------------------------------------------------------------------- */
/* Header content — edit these to change the banner                         */
/* ----------------------------------------------------------------------- */

const HEADER = {
  hello: "// hi there, I'm",
  name: 'Shobhit Raj',
  roles: ['SDE-II @ APIwiz', 'Full-stack Engineer', 'React · Angular · TypeScript', 'Design systems & UI architecture'],
  chips: [
    { text: 'Bengaluru, India', dot: 'title' },
    { text: 'React · Node.js', dot: 'accent3' },
  ],
  fileName: 'shobhit.ts',
  // Each line is a list of [tokenType, text]; indent is in characters.
  code: [
    { indent: 0, tokens: [['kw', 'const'], ['pun', ' '], ['var', 'shobhit'], ['pun', ' = {']] },
    { indent: 2, tokens: [['prop', 'role'], ['pun', ': '], ['str', '"SDE-II @ APIwiz"'], ['pun', ',']] },
    { indent: 2, tokens: [['prop', 'stack'], ['pun', ': ['], ['str', '"React"'], ['pun', ', '], ['str', '"Angular"'], ['pun', ',']] },
    { indent: 12, tokens: [['str', '"TypeScript"'], ['pun', ', '], ['str', '"Node.js"'], ['pun', '],']] },
    { indent: 2, tokens: [['prop', 'loves'], ['pun', ': '], ['str', '"design systems"'], ['pun', ',']] },
    { indent: 0, tokens: [['pun', '};']], cursor: true },
  ],
};

/* ----------------------------------------------------------------------- */
/* About card content — edit these to change the About Me card              */
/* ----------------------------------------------------------------------- */

const ABOUT = {
  timeline: [
    { role: 'SDE-II', org: 'APIwiz', period: 'Jun 2026 — Present', desc: 'Full-stack engineering across the product, React on the frontend', current: true },
    {
      role: 'SDE-1',
      org: 'Jio Platforms',
      period: 'Dec 2023 — Jun 2026',
      desc: 'Enterprise no-code testing & automation platform used by 10,000+ internal users',
    },
    { role: 'B.Tech, CSE', org: 'SRIT Jabalpur', period: '2023', desc: 'Computer Science & Engineering' },
  ],
  stack: [
    { name: 'TypeScript', color: '#3178c6' },
    { name: 'React', color: '#61dafb' },
    { name: 'Angular', color: '#dd0031' },
    { name: 'Node.js', color: '#5fa04e' },
  ],
  into: ['Design systems', 'Reusable component libraries', 'Clean frontend architecture'],
};

/* ----------------------------------------------------------------------- */
/* Themes                                                                   */
/* ----------------------------------------------------------------------- */

const THEMES = {
  dark: {
    bg: '#1a1b27',
    border: '#2a2e42',
    title: '#ED2B2A',
    heading: '#c0caf5',
    text: '#a9b1d6',
    muted: '#565f89',
    accent: '#70a5fd',
    accent2: '#bf91f3',
    accent3: '#38bdae',
    grid: '#24283b',
    dots: '#2a2e42',
    chipBg: '#24283b',
    chipBorder: '#2f3549',
    glowA: ['#ED2B2A', 0.35],
    glowB: ['#7aa2f7', 0.25],
    areaOpacity: 0.45,
    editor: { bg: '#16161e', bar: '#1f2335', tab: '#16161e', tabText: '#a9b1d6', border: '#2a2e42' },
    syn: { kw: '#bb9af7', var: '#7dcfff', prop: '#73daca', str: '#9ece6a', pun: '#a9b1d6', ln: '#3b4261' },
    traffic: ['#f7768e', '#e0af68', '#9ece6a'],
  },
  light: {
    bg: '#ffffff',
    border: '#d0d7de',
    title: '#cf222e',
    heading: '#1f2328',
    text: '#1f2328',
    muted: '#656d76',
    accent: '#0969da',
    accent2: '#8250df',
    accent3: '#1a7f37',
    grid: '#eaeef2',
    dots: '#d8dee4',
    chipBg: '#f6f8fa',
    chipBorder: '#d0d7de',
    glowA: ['#cf222e', 0.12],
    glowB: ['#0969da', 0.1],
    areaOpacity: 0.25,
    editor: { bg: '#f6f8fa', bar: '#eaeef2', tab: '#f6f8fa', tabText: '#424a53', border: '#d0d7de' },
    syn: { kw: '#8250df', var: '#0550ae', prop: '#116329', str: '#0a3069', pun: '#24292f', ln: '#8c959f' },
    traffic: ['#ff5f57', '#febc2e', '#28c840'],
  },
};

const FONT = `'Segoe UI', Ubuntu, 'Helvetica Neue', Arial, sans-serif`;
const MONO = `'JetBrains Mono', 'Fira Code', Consolas, Menlo, 'Courier New', monospace`;
/** Below this rendered width the cards switch to their phone layout. */
const PHONE = '(max-width: 600px)';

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

function computeLanguages(repos) {
  const totals = new Map();
  for (const repo of repos) {
    for (const { size, node } of repo.languages.edges) {
      if (EXCLUDE_LANGS.has(node.name.toLowerCase())) continue;
      const prev = totals.get(node.name) || { name: node.name, color: node.color || '#8b949e', size: 0 };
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

function fmtDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function card({ t, width, height, title, body, extraCss = '' }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title || 'GitHub stats')}">
  <style>
    text { font-family: ${FONT}; }
    .title { font-size: 18px; font-weight: 600; fill: ${t.title}; }
    .label { font-size: 14px; fill: ${t.text}; }
    .value { font-size: 14px; font-weight: 700; fill: ${t.text}; }
    .muted { font-size: 12px; fill: ${t.muted}; }
    .fade { opacity: 0; animation: fadeIn .6s ease-out forwards; }
    @keyframes fadeIn { to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .fade { animation: none; opacity: 1; } }
    ${extraCss}
  </style>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="${t.bg}" stroke="${t.border}"/>
  ${title ? `<text x="25" y="35" class="title">${esc(title)}</text>` : ''}
  ${body}
</svg>
`;
}

/* ----------------------------------------------------------------------- */
/* Cards                                                                    */
/* ----------------------------------------------------------------------- */

function headerCard(t) {
  const W = 900;
  const H = 320;
  const CHAR = 7.8; // mono char width at 13px
  const LINE = 21;

  const roles = HEADER.roles
    .map((r, i) => `<text class="mono role" style="animation-delay:${i * 3}s">${esc(r)}</text>`)
    .join('\n      ');
  const cycle = HEADER.roles.length * 3;

  let chipX = 0;
  const chips = HEADER.chips
    .map((c) => {
      const w = Math.round(c.text.length * 7.2 + 44);
      const g = `<g transform="translate(${chipX}, 0)">
        <rect width="${w}" height="30" rx="15" fill="${t.chipBg}" stroke="${t.chipBorder}"/>
        <circle cx="18" cy="15" r="4" fill="${t[c.dot]}"/>
        <text x="30" y="20" class="sans chip-text">${esc(c.text)}</text>
      </g>`;
      chipX += w + 10;
      return g;
    })
    .join('\n      ');

  const codeLines = HEADER.code
    .map((line, i) => {
      const tokens = line.tokens.map(([type, text]) => `<tspan class="${type}">${esc(text)}</tspan>`).join('');
      const textLen = line.tokens.reduce((s, [, text]) => s + text.length, 0);
      const x = 42 + line.indent * CHAR;
      const cursor = line.cursor
        ? `<rect class="cursor" x="${(x + textLen * CHAR + 4).toFixed(1)}" y="-12" width="8" height="15" fill="${t.title}"/>`
        : '';
      return `<g transform="translate(0, ${i * LINE})"><g class="line" style="animation-delay:${(0.2 + i * 0.3).toFixed(1)}s">
          <text x="16" class="ln">${i + 1}</text><text x="${x.toFixed(1)}">${tokens}</text>${cursor}
        </g></g>`;
    })
    .join('\n        ');

  const editorW = 392;
  const editorH = 62 + (HEADER.code.length - 1) * LINE + 30;
  const editorY = Math.round((H - editorH) / 2);
  const cursorDelay = (0.2 + HEADER.code.length * 0.3).toFixed(1);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${HEADER.name} — ${HEADER.roles.join(', ')}`)}">
  <style>
    .sans { font-family: ${FONT}; }
    .mono { font-family: ${MONO}; }
    .hello { font-size: 15px; fill: ${t.muted}; }
    .name  { font-size: 46px; font-weight: 700; fill: ${t.heading}; }
    .role  { font-size: 20px; font-weight: 600; fill: ${t.title}; opacity: 0; animation: role ${cycle}s infinite; }
    @keyframes role {
      0%   { opacity: 0; transform: translateY(8px); }
      ${((100 / HEADER.roles.length) * 0.12).toFixed(1)}%   { opacity: 1; transform: translateY(0); }
      ${(100 / HEADER.roles.length - 3).toFixed(1)}%  { opacity: 1; transform: translateY(0); }
      ${(100 / HEADER.roles.length).toFixed(1)}%  { opacity: 0; transform: translateY(-8px); }
      100% { opacity: 0; }
    }
    .chip-text { font-size: 13px; fill: ${t.text}; }
    .code { font-size: 13px; }
    .ln { fill: ${t.syn.ln}; } .kw { fill: ${t.syn.kw}; } .var { fill: ${t.syn.var}; }
    .prop { fill: ${t.syn.prop}; } .str { fill: ${t.syn.str}; } .pun { fill: ${t.syn.pun}; }
    .line { opacity: 0; animation: show .35s ease-out forwards; }
    @keyframes show { from { opacity: 0; transform: translateX(-6px); } to { opacity: 1; transform: translateX(0); } }
    .cursor { opacity: 0; animation: blink 1s step-end infinite; animation-delay: ${cursorDelay}s; }
    @keyframes blink { 0%, 100% { opacity: 1; } 50% { opacity: 0; } }
    .glow { animation: pulse 4s ease-in-out infinite; }
    @keyframes pulse { 0%, 100% { opacity: .7; } 50% { opacity: 1; } }

    /* Phone: hide the editor, enlarge and centre the intro. */
    @media ${PHONE} {
      .editor { display: none; }
      .intro { transform: translate(93px, -81px) scale(1.5); }
    }
    @media (prefers-reduced-motion: reduce) {
      .role, .line, .cursor, .glow { animation: none; }
      .line, .cursor { opacity: 1; }
      .role:first-child { opacity: 1; }
    }
  </style>

  <defs>
    <radialGradient id="g1" cx="0.85" cy="0.1" r="0.6">
      <stop offset="0%" stop-color="${t.glowA[0]}" stop-opacity="${t.glowA[1]}"/>
      <stop offset="100%" stop-color="${t.glowA[0]}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="g2" cx="0.05" cy="1" r="0.5">
      <stop offset="0%" stop-color="${t.glowB[0]}" stop-opacity="${t.glowB[1]}"/>
      <stop offset="100%" stop-color="${t.glowB[0]}" stop-opacity="0"/>
    </radialGradient>
    <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse">
      <circle cx="1" cy="1" r="1" fill="${t.dots}"/>
    </pattern>
    <clipPath id="card"><rect width="${W}" height="${H}" rx="14"/></clipPath>
  </defs>

  <g clip-path="url(#card)">
    <rect width="${W}" height="${H}" fill="${t.bg}"/>
    <rect width="${W}" height="${H}" fill="url(#dots)"/>
    <rect class="glow" width="${W}" height="${H}" fill="url(#g1)"/>
    <rect width="${W}" height="${H}" fill="url(#g2)"/>
  </g>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="14" fill="none" stroke="${t.border}"/>

  <g class="intro">
    <text x="48" y="88" class="mono hello">${esc(HEADER.hello)}</text>
    <text x="46" y="140" class="sans name">${esc(HEADER.name)}</text>
    <g transform="translate(48, 182)">
      ${roles}
    </g>
    <g transform="translate(48, 222)">
      ${chips}
    </g>
  </g>

  <g class="editor" transform="translate(468, ${editorY})">
    <rect width="${editorW}" height="${editorH}" rx="10" fill="${t.editor.bg}" stroke="${t.editor.border}"/>
    <path d="M0 10 a10 10 0 0 1 10 -10 h${editorW - 20} a10 10 0 0 1 10 10 v24 h-${editorW} z" fill="${t.editor.bar}"/>
    <circle cx="18" cy="17" r="5" fill="${t.traffic[0]}"/>
    <circle cx="36" cy="17" r="5" fill="${t.traffic[1]}"/>
    <circle cx="54" cy="17" r="5" fill="${t.traffic[2]}"/>
    <rect x="76" y="6" width="96" height="28" rx="6" fill="${t.editor.tab}"/>
    <text x="90" y="25" class="mono" style="font-size:12px;fill:${t.editor.tabText}">${esc(HEADER.fileName)}</text>
    <g class="mono code" transform="translate(0, 62)">
        ${codeLines}
    </g>
  </g>
</svg>
`;
}

/** Greedy word-wrap by approximate character count. */
function wrap(text, maxChars) {
  const lines = [];
  let cur = '';
  for (const word of text.split(' ')) {
    if (cur && (cur + ' ' + word).length > maxChars) {
      lines.push(cur);
      cur = word;
    } else {
      cur = cur ? `${cur} ${word}` : word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * About Me card. `phone` = tall single-column layout with bigger type,
 * served to narrow screens via <picture media="(max-width: 600px)">.
 */
function aboutCard(t, { phone = false } = {}) {
  const S = phone
    ? { W: 480, pad: 32, role: 21, desc: 16, period: 14, label: 13, chip: 15, descChars: 40, gap: 30 }
    : { W: 900, pad: 40, role: 16, desc: 13, period: 12, label: 11, chip: 13, descChars: 56, gap: 26 };

  const css = `
    text { font-family: ${FONT}; }
    .label  { font-size: ${S.label}px; font-weight: 700; letter-spacing: 1.6px; fill: ${t.muted}; }
    .role   { font-size: ${S.role}px; font-weight: 700; fill: ${t.heading}; }
    .org    { font-size: ${S.role}px; font-weight: 600; fill: ${t.title}; }
    .period { font-size: ${S.period}px; fill: ${t.muted}; font-family: ${MONO}; }
    .desc   { font-size: ${S.desc}px; fill: ${t.text}; }
    .chip   { font-size: ${S.chip}px; font-weight: 600; fill: ${t.text}; }
    .item   { font-size: ${S.desc + 1}px; fill: ${t.text}; }
    .fade { opacity: 0; animation: fadeIn .6s ease-out forwards; }
    @keyframes fadeIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
    .pulse { transform-box: fill-box; transform-origin: center; animation: pulse 2s ease-out infinite; }
    @keyframes pulse { 0% { opacity: .6; transform: scale(1); } 100% { opacity: 0; transform: scale(2.6); } }
    @media (prefers-reduced-motion: reduce) { .fade { animation: none; opacity: 1; } .pulse { animation: none; opacity: 0; } }`;

  /* ---- timeline ---- */
  const lineX = S.pad + 8;
  const textX = S.pad + 32;
  const rightEdge = phone ? S.W - S.pad : 470;
  let y = S.pad + 18;
  const parts = [`<text x="${S.pad}" y="${y}" class="label">EXPERIENCE</text>`];
  y += phone ? 44 : 38;

  const dotYs = [];
  ABOUT.timeline.forEach((it, i) => {
    const g = [];
    const dotY = y - S.role * 0.35;
    dotYs.push(dotY);
    if (it.current) g.push(`<circle class="pulse" cx="${lineX}" cy="${dotY}" r="6" fill="${t.title}"/>`);
    g.push(
      `<circle cx="${lineX}" cy="${dotY}" r="6" fill="${it.current ? t.title : t.bg}" stroke="${it.current ? t.title : t.muted}" stroke-width="2"/>`,
    );
    g.push(
      `<text x="${textX}" y="${y}"><tspan class="role">${esc(it.role)}</tspan><tspan class="org" dx="8">@ ${esc(it.org)}</tspan></text>`,
    );
    let yy = y;
    if (phone) {
      yy += S.period + 10;
      g.push(`<text x="${textX}" y="${yy}" class="period">${esc(it.period)}</text>`);
    } else {
      g.push(`<text x="${rightEdge}" y="${y}" text-anchor="end" class="period">${esc(it.period)}</text>`);
    }
    for (const ln of wrap(it.desc, S.descChars)) {
      yy += S.desc + 9;
      g.push(`<text x="${textX}" y="${yy}" class="desc">${esc(ln)}</text>`);
    }
    parts.push(`<g class="fade" style="animation-delay:${100 + i * 150}ms">${g.join('')}</g>`);
    y = yy + S.gap + S.role;
  });
  const timelineBottom = y - S.gap - S.role;
  parts.unshift(
    `<line x1="${lineX}" y1="${dotYs[0]}" x2="${lineX}" y2="${dotYs[dotYs.length - 1]}" stroke="${t.border}" stroke-width="2"/>`,
  );

  /* ---- stack + interests ---- */
  const colX = phone ? S.pad : 540;
  const colW = phone ? S.W - 2 * S.pad : S.W - S.pad - colX;
  let ry = phone ? timelineBottom + 52 : S.pad + 18;
  if (phone) parts.push(`<line x1="${S.pad}" y1="${ry - 30}" x2="${S.W - S.pad}" y2="${ry - 30}" stroke="${t.border}"/>`);
  else parts.push(`<line x1="505" y1="${S.pad}" x2="505" y2="${timelineBottom}" stroke="${t.border}"/>`);

  parts.push(`<text x="${colX}" y="${ry}" class="label">DAILY STACK</text>`);
  ry += 16;
  const chipH = phone ? 38 : 32;
  const chipW = (colW - 10) / 2;
  ABOUT.stack.forEach((s, i) => {
    const cx = colX + (i % 2) * (chipW + 10);
    const cy = ry + Math.floor(i / 2) * (chipH + 10);
    parts.push(`<g class="fade" style="animation-delay:${400 + i * 80}ms">
      <rect x="${cx}" y="${cy}" width="${chipW}" height="${chipH}" rx="8" fill="${t.chipBg}" stroke="${t.chipBorder}"/>
      <circle cx="${cx + 18}" cy="${cy + chipH / 2}" r="5" fill="${s.color}"/>
      <text x="${cx + 32}" y="${cy + chipH / 2 + S.chip * 0.35}" class="chip">${esc(s.name)}</text>
    </g>`);
  });
  ry += Math.ceil(ABOUT.stack.length / 2) * (chipH + 10) + (phone ? 34 : 26);

  parts.push(`<text x="${colX}" y="${ry}" class="label">INTO</text>`);
  ABOUT.into.forEach((txt, i) => {
    ry += S.desc + (phone ? 16 : 12);
    parts.push(`<g class="fade" style="animation-delay:${700 + i * 80}ms">
      <text x="${colX}" y="${ry}" class="item"><tspan fill="${t.title}" font-weight="700">→</tspan><tspan dx="8">${esc(txt)}</tspan></text>
    </g>`);
  });

  const H = Math.ceil(Math.max(timelineBottom, ry) + S.pad);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S.W}" height="${H}" viewBox="0 0 ${S.W} ${H}" role="img" aria-label="About Shobhit Raj: ${esc(
    ABOUT.timeline.map((i) => `${i.role} at ${i.org} (${i.period})`).join('; '),
  )}">
  <style>${css}
  </style>
  <rect x="0.5" y="0.5" width="${S.W - 1}" height="${H - 1}" rx="12" fill="${t.bg}" stroke="${t.border}"/>
  ${parts.join('\n  ')}
</svg>
`;
}

function overviewCard(t, { name, stats, totalContributions }) {
  const rows = [
    ['Total Stars Earned', stats.stars, t.accent],
    ['Commits (all time)', stats.commits, t.accent2],
    ['Pull Requests', stats.prs, t.accent3],
    ['Issues', stats.issues, t.accent],
    ['Contributed to', stats.contributedTo, t.accent2],
    ['Followers', stats.followers, t.accent3],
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
    <g transform="translate(400, 112)">
      <circle r="${r}" fill="none" stroke="${t.grid}" stroke-width="8"/>
      <circle r="${r}" fill="none" stroke="${t.title}" stroke-width="8" stroke-linecap="round"
        stroke-dasharray="${c}" stroke-dashoffset="${c}" transform="rotate(-90)">
        <animate attributeName="stroke-dashoffset" from="${c}" to="0" dur="1s" fill="freeze"/>
      </circle>
      <text y="4" text-anchor="middle" style="font-size:22px;font-weight:700;fill:${t.text}">${fmtNum(totalContributions)}</text>
      <text y="22" text-anchor="middle" class="muted" style="font-size:11px">contributions</text>
    </g>`;

  return card({ t, width: 495, height: 210, title: `${name}'s GitHub Stats`, body: rowsSvg + ring });
}

function languagesCard(t, langs) {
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

  return card({ t, width, height: 210, title: 'Most Used Languages', body });
}

function activityCard(t, allDays, today) {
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
      return `<line x1="${pad.left}" y1="${y}" x2="${pad.left + w}" y2="${y}" stroke="${t.grid}"/>
      <text x="${pad.left - 10}" y="${y + 4}" text-anchor="end" class="muted axis">${v}</text>`;
    })
    .join('');

  // Every 3rd day on desktop; on phones only every 6th day is kept (see CSS).
  const xLabels = days
    .map((d, i) => {
      if (!(i % 3 === 0 || i === days.length - 1)) return '';
      const cls = i % 6 === 0 || i === days.length - 1 ? 'muted axis' : 'muted axis minor';
      return `<text x="${xAt(i)}" y="${pad.top + h + 22}" text-anchor="middle" class="${cls}">${Number(d.date.slice(8))}</text>`;
    })
    .join('');

  const dots = pts
    .map(
      ([x, y], i) =>
        `<circle class="dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" fill="${t.text}"><title>${fmtDate(days[i].date)}: ${days[i].count}</title></circle>`,
    )
    .join('');

  const range = days.length ? `${fmtDate(days[0].date)} – ${fmtDate(days[days.length - 1].date)}` : '';

  const body = `
  <defs>
    <linearGradient id="area" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${t.title}" stop-opacity="${t.areaOpacity}"/>
      <stop offset="100%" stop-color="${t.title}" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <text x="${width - 25}" y="35" text-anchor="end" class="muted range">${esc(range)}</text>
  ${grid}
  <g class="fade" style="animation-delay:200ms">
    <path d="${area}" fill="url(#area)"/>
    <path class="stroke" d="${line}" fill="none" stroke="${t.title}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${dots}
  </g>
  ${xLabels}
  <text x="${pad.left + w / 2}" y="${height - 8}" text-anchor="middle" class="muted axis-title">Day of month</text>`;

  // On a phone the 850px card shrinks to ~40%, so text and strokes are scaled up to stay readable.
  const extraCss = `
    @media ${PHONE} {
      .title { display: none; }
      .axis { font-size: 24px; }
      .minor, .range, .axis-title { display: none; }
      .stroke { stroke-width: 5px; }
      .dot { r: 6px; }
    }`;

  return card({ t, width, height, title: 'Contributions — last 31 days', body, extraCss });
}

/* ----------------------------------------------------------------------- */
/* Main                                                                     */
/* ----------------------------------------------------------------------- */

async function main() {
  console.log(`Generating cards for ${USER}…`);
  const profile = await fetchProfile();
  const [repos, contrib] = await Promise.all([fetchRepos(), fetchContributions(profile.createdAt)]);

  const today = todayISO();
  const totalContributions = contrib.days.filter((d) => d.date <= today).reduce((s, d) => s + d.count, 0);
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
  // Clear old cards so renamed/removed ones don't linger.
  for (const f of await readdir(OUT_DIR)) {
    if (f.endsWith('.svg')) await unlink(path.join(OUT_DIR, f));
  }

  for (const [themeName, t] of Object.entries(THEMES)) {
    const files = {
      [`header-${themeName}.svg`]: headerCard(t),
      [`about-${themeName}.svg`]: aboutCard(t),
      [`about-phone-${themeName}.svg`]: aboutCard(t, { phone: true }),
      [`overview-${themeName}.svg`]: overviewCard(t, { name, stats, totalContributions }),
      [`languages-${themeName}.svg`]: languagesCard(t, languages),
      [`activity-${themeName}.svg`]: activityCard(t, contrib.days, today),
    };
    for (const [file, svg] of Object.entries(files)) {
      await writeFile(path.join(OUT_DIR, file), svg);
      console.log(`  wrote ${path.join(OUT_DIR, file)}`);
    }
  }
  console.log('Summary:', JSON.stringify({ ...stats, totalContributions, languages: languages.map((l) => l.name) }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
