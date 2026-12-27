// Builds the weekly hiring report from public job board APIs. No dependencies.
const fs = require('fs');

const PRODUCT = 'https://tinyforgem.gumroad.com/l/hiring-tracker';
const MIN_DAYS = 5; // a run closer than this to the last snapshot changes nothing
const NAMES = {
  openai: 'OpenAI', elevenlabs: 'ElevenLabs', mongodb: 'MongoDB', gitlab: 'GitLab', scaleai: 'Scale AI',
};
const BOARDS = {
  ashby: { url: (s) => `https://api.ashbyhq.com/posting-api/job-board/${s}`, page: (s) => `https://jobs.ashbyhq.com/${s}`, list: (d) => d.jobs, title: (j) => j.title },
  greenhouse: { url: (s) => `https://boards-api.greenhouse.io/v1/boards/${s}/jobs`, page: (s) => `https://job-boards.greenhouse.io/${s}`, list: (d) => d.jobs, title: (j) => j.title },
  lever: { url: (s) => `https://api.lever.co/v0/postings/${s}?mode=json`, page: (s) => `https://jobs.lever.co/${s}`, list: (d) => d, title: (j) => j.text },
};
// First match wins, so the specific groups come before the broad ones.
const GROUPS = [
  ['Internships and new grads', /\b(intern|internship|new grad|graduate|apprentice)\b/i],
  ['Research and data', /\b(research|scientist|machine learning|ml|data|analytics|analyst)\b/i],
  ['Sales and customers', /\b(sales|account|customer|solutions?|partner\w*|business development|gtm|go-to-market|support|success|deployed|deployment)\b/i],
  ['Engineering', /\b(engineer\w*|developer|sre|architect|technical staff|infrastructure)\b/i],
  ['Product and design', /\b(product|design\w*|ux)\b/i],
  ['Marketing', /\b(marketing|brand|content|communications|growth|events?)\b/i],
  ['Finance, legal and people', /\b(finance|financial|accounting|accountant|tax|legal|counsel|compliance|risk|people|recruit\w*|talent|hr|payroll)\b/i],
];

const label = (slug) => NAMES[slug] || slug[0].toUpperCase() + slug.slice(1);
const group = (title) => (GROUPS.find(([, re]) => re.test(title)) || ['Other'])[0];
const signed = (n) => (n > 0 ? `+${n}` : String(n));
const cell = (s) => String(s).replace(/\s+/g, ' ').replace(/[\\|[\]<>*_`]/g, '\\$&').trim();
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

async function fetchBoard(board, slug) {
  let error;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(BOARDS[board].url(slug), { signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = BOARDS[board].list(await res.json());
      if (!Array.isArray(list)) throw new Error('unexpected response');
      return Object.fromEntries(list.map((j) => [String(j.id), String(BOARDS[board].title(j) || '').trim()]));
    } catch (e) {
      error = e;
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }
  throw error;
}

function compare(before, after) {
  const rows = [];
  const missing = [];
  for (const [key, now] of Object.entries(after.companies)) {
    const old = before.companies[key];
    if (now.stale || !old || old.stale) { missing.push(key); continue; }
    const opened = Object.keys(now.jobs).filter((id) => !(id in old.jobs)).map((id) => now.jobs[id]);
    const closed = Object.keys(old.jobs).filter((id) => !(id in now.jobs)).map((id) => old.jobs[id]);
    rows.push({ key, open: Object.keys(now.jobs).length, opened, closed, net: opened.length - closed.length });
  }
  return { rows, missing };
}

const link = (key) => { const [board, slug] = key.split(':'); return `[${label(slug)}](${BOARDS[board].page(slug)})`; };
const sum = (rows, f) => rows.reduce((n, r) => n + f(r), 0);

function footer() {
  return `---\n\nWant this for your own list of companies? [Hiring Tracker Kit](${PRODUCT}) checks any Greenhouse, Lever or Ashby board every day and gives you each job that opened, closed or changed, with location, salary where listed and Slack alerts.\n`;
}

function weekly(before, after) {
  const { rows, missing } = compare(before, after);
  const opened = sum(rows, (r) => r.opened.length);
  const closed = sum(rows, (r) => r.closed.length);
  const top = (f) => rows.filter((r) => f(r) > 0).sort((a, b) => f(b) - f(a)).slice(0, 5);
  const groups = {};
  for (const r of rows) for (const t of r.opened) groups[group(t)] = (groups[group(t)] || 0) + 1;
  const list = (items, empty) => (items.length ? items.join('\n') : empty);
  const out = [
    `# Tech hiring changes: ${before.date} to ${after.date}`, '',
    `**${plural(opened, 'job')} opened and ${plural(closed, 'job')} closed** across ${plural(rows.length, 'company', 'companies')}. ${sum(rows, (r) => r.open).toLocaleString('en-US')} are open now.`, '',
    '## Growing fastest', '',
    list(top((r) => r.net).map((r) => `- ${link(r.key)}: ${signed(r.net)} (${r.opened.length} opened, ${r.closed.length} closed)`), 'No company grew its number of open jobs.'), '',
    '## Shrinking fastest', '',
    list(top((r) => -r.net).map((r) => `- ${link(r.key)}: ${signed(r.net)} (${r.opened.length} opened, ${r.closed.length} closed)`), 'No company reduced its number of open jobs.'), '',
    '## What the new jobs are', '', 'Grouped by words in the job title, so treat it as a rough guide.', '',
    list(Object.entries(groups).sort((a, b) => b[1] - a[1]).map(([g, n]) => `- ${g}: ${n} (${Math.round((n / opened) * 100)}%)`), 'No new jobs.'), '',
    '## Every company', '', '| Company | Open now | Opened | Closed | Net | Example of a new job |', '|---|---:|---:|---:|---:|---|',
    ...[...rows].sort((a, b) => b.net - a.net).map((r) => `| ${link(r.key)} | ${r.open} | ${r.opened.length} | ${r.closed.length} | ${signed(r.net)} | ${cell(r.opened[0] || '')} |`), '',
  ];
  if (missing.length) out.push(`Not compared this week because a board could not be read or was just added: ${missing.map((k) => label(k.split(':')[1])).join(', ')}.`, '');
  out.push('A closed job may have been filled, cancelled or reposted under a new id. Jobs that opened and closed between two snapshots are not counted.', '', footer());
  return out.join('\n');
}

function readme(snap, reports) {
  const rows = Object.entries(snap.companies).map(([key, c]) => [key, Object.keys(c.jobs).length]).sort((a, b) => b[1] - a[1]);
  return [
    '# Weekly tech hiring report', '',
    `Which tech companies are opening and closing jobs, measured from their own public job boards. This week: **${sum(rows, (r) => r[1]).toLocaleString('en-US')} open jobs at ${rows.length} companies** (${snap.date}).`, '',
    '## Reports', '',
    ...(reports.length ? reports.map((f) => `- [Week to ${f.replace('.md', '')}](reports/${f})`) : ['The first comparison comes out after one full week of data.']), '',
    '## Open jobs by company', '', '| Company | Open jobs |', '|---|---:|', ...rows.map(([key, n]) => `| ${link(key)} | ${n} |`), '',
    '## How it works', '',
    'A scheduled script reads the public job board APIs of Greenhouse, Lever and Ashby once a week, compares job ids with the previous week and writes the report. Nobody edits the numbers by hand. No personal data is collected.', '',
    'Missing a company, or found a mistake? Open an issue.', '', footer(),
  ].join('\n');
}

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  const file = 'data/snapshot.json';
  const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  if (before && (Date.parse(today) - Date.parse(before.date)) / 864e5 < MIN_DAYS) {
    console.log(`Last snapshot is from ${before.date}; nothing to do until ${MIN_DAYS} days have passed.`);
    return;
  }
  const keys = Object.entries(JSON.parse(fs.readFileSync('companies.json', 'utf8'))).flatMap(([b, slugs]) => slugs.map((s) => `${b}:${s}`));
  const after = { date: today, companies: {} };
  let failed = 0;
  for (const key of keys) {
    const old = before && before.companies[key];
    try {
      const jobs = await fetchBoard(...key.split(':'));
      // A board that suddenly looks empty is more likely an outage than a hiring freeze.
      if (old && Object.keys(old.jobs).length >= 10 && !Object.keys(jobs).length) throw new Error('board came back empty');
      after.companies[key] = { jobs };
    } catch (e) {
      failed++;
      console.log(`${key}: ${e.message}`);
      if (old) after.companies[key] = { jobs: old.jobs, stale: true };
    }
  }
  if (failed > keys.length / 4) throw new Error(`${failed} of ${keys.length} boards failed, so no report was written`);
  fs.mkdirSync('data', { recursive: true });
  fs.mkdirSync('reports', { recursive: true });
  if (before) fs.writeFileSync(`reports/${today}.md`, weekly(before, after));
  fs.writeFileSync(file, JSON.stringify(after, null, 1) + '\n');
  fs.writeFileSync('README.md', readme(after, fs.readdirSync('reports').filter((f) => f.endsWith('.md')).sort().reverse()));
  console.log(`${keys.length - failed} of ${keys.length} boards read.`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
