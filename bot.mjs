// Polls LinkedIn's public (logged-out) job search and pushes jobs that are
// new since the last run to an ntfy topic. No LinkedIn account is used.
// Runs on a schedule in GitHub Actions; seen job IDs persist via the
// Actions cache (see .github/workflows/job-alerts.yml).

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

// Broad on purpose: any developer/engineer/lead/architect title AND at least
// one technology from the resume. LinkedIn matches these against title and
// description, so this casts a wide net; the location and "past hour"
// filters keep the volume manageable.
const KEYWORDS =
  '("software engineer" OR "software developer" OR "developer" OR "programmer" OR "full stack" OR "fullstack" ' +
  'OR "backend" OR "back end" OR "SDE" OR "SWE" OR "platform engineer" OR "application engineer" ' +
  'OR "lead engineer" OR "tech lead" OR "technical lead" OR "team lead" OR "engineering lead" ' +
  'OR "solutions architect" OR "software architect") AND ' +
  '("Next.js" OR "React" OR "Node.js" OR "TypeScript" OR "JavaScript" OR "Python" OR "Django" OR "FastAPI" ' +
  'OR "Java" OR "Spring Boot" OR ".NET" OR "C#" OR "Azure" OR "AWS" OR "Salesforce" OR "Docker" ' +
  'OR "Kubernetes" OR "PostgreSQL" OR "microservices")';

// priority searches run every time; the others take turns, one per run,
// to keep requests per run low (LinkedIn rate-limits the guest API).
// geoId values come from LinkedIn's own location picker.
// distance is in miles (LinkedIn's unit); 50 mi ≈ 80 km around Noida covers
// Gurugram, Delhi and the rest of NCR.
const SEARCHES = [
  { name: 'Delhi NCR', geoId: '104869687', distance: 50, priority: true },
  { name: 'Bengaluru', geoId: '90009633', priority: false },
  { name: 'Pune', geoId: '90009642', priority: false },
  { name: 'India', geoId: '102713980', priority: false },
];

// Titles that match the broad keywords but aren't relevant (descriptions
// often mention developers or tech even for these roles).
const EXCLUDE_TITLE =
  /\b(intern|internship|trainee|fresher|apprentice|recruiter|talent acquisition|hr|human resources|sales|marketing|business development|teacher|tutor|faculty|content writer|tester|testing|test automation|automation tester|qa|quality assurance|sdet|business analysts?|bi analyst|customer success|administrator|data scientist)\b|\bengineer,? test\b/i;

const POSTED_WITHIN_SECONDS = 3600; // LinkedIn "past hour" filter
const PAGES_PER_SEARCH = 2; // guest API returns ~10 jobs per page
const SEEN_FILE = process.env.SEEN_FILE || 'state/seen.json';
const SEEN_TTL_DAYS = 14;
const NTFY_TOPIC = process.env.NTFY_TOPIC;
const NTFY_SERVER = process.env.NTFY_SERVER || 'https://ntfy.sh';

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (min, max) => sleep(min + Math.random() * (max - min));

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function textOf(html, className) {
  const re = new RegExp(`class="[^"]*\\b${className}\\b[^"]*"[^>]*>([\\s\\S]*?)</`, 'i');
  const m = html.match(re);
  if (!m) return null;
  const inner = m[1].replace(/<[^>]+>/g, ' ');
  return decodeEntities(inner.replace(/\s+/g, ' ').trim()) || null;
}

export function parseSearchResults(html) {
  const jobs = [];
  for (const chunk of html.split(/<li[\s>]/).slice(1)) {
    const id = (chunk.match(/urn:li:jobPosting:(\d+)/) || [])[1];
    if (!id) continue;
    // Company sits inside a nested <a> in the subtitle <h4>.
    const subtitle = chunk.match(/base-search-card__subtitle[^>]*>([\s\S]*?)<\/h4>/i);
    const company = subtitle
      ? decodeEntities(subtitle[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) || null
      : null;
    jobs.push({
      id,
      title: textOf(chunk, 'base-search-card__title'),
      company,
      location: textOf(chunk, 'job-search-card__location'),
      postedText: (chunk.match(/<time[^>]*>([\s\S]*?)<\/time>/) || [])[1]?.replace(/\s+/g, ' ').trim() || null,
      url: `https://www.linkedin.com/jobs/view/${id}/`,
    });
  }
  return jobs;
}

export function parseApplicants(html) {
  const m =
    html.match(/num-applicants__caption[^>]*>([^<]*)</i) ||
    html.match(/(Be among the first \d+ applicants|Over \d+ applicants|\d+ applicants)/i);
  return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}

class RateLimited extends Error {}

// LinkedIn's guest endpoints answer 429 after a handful of quick requests.
// Back off once; if it persists, stop this run rather than hammering it.
async function fetchText(url) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await fetch(url, { headers: HEADERS });
    if (res.ok) return res.text();
    if (res.status === 400 || res.status === 404) return '';
    console.warn(`HTTP ${res.status} for ${url.slice(0, 90)}… (attempt ${attempt}/2)`);
    if (res.status === 429 && attempt === 2) throw new RateLimited('LinkedIn rate limit (429)');
    if (attempt < 2) await sleep(12000 + Math.random() * 6000);
  }
  return null;
}

function searchUrl(search, start) {
  const params = new URLSearchParams({
    keywords: KEYWORDS,
    geoId: search.geoId,
    f_TPR: `r${POSTED_WITHIN_SECONDS}`,
    sortBy: 'DD',
    start: String(start),
  });
  if (search.distance) params.set('distance', String(search.distance));
  return `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${params}`;
}

async function fetchSearch(search) {
  const found = [];
  let failed = false;
  for (let page = 0; page < PAGES_PER_SEARCH; page++) {
    const html = await fetchText(searchUrl(search, found.length));
    if (html === null) {
      failed = true;
      break;
    }
    const jobs = parseSearchResults(html);
    found.push(...jobs);
    if (jobs.length < 10) break;
    await jitter(4000, 7000);
  }
  return { jobs: found, failed };
}

function loadState() {
  if (!existsSync(SEEN_FILE)) return null;
  try {
    const s = JSON.parse(readFileSync(SEEN_FILE, 'utf8'));
    return { seen: s.seen || {}, rotation: s.rotation || 0, blockedRuns: s.blockedRuns || 0 };
  } catch {
    return { seen: {}, rotation: 0 };
  }
}

function saveState(state) {
  const cutoff = Date.now() - SEEN_TTL_DAYS * 864e5;
  for (const [k, t] of Object.entries(state.seen)) if (t < cutoff) delete state.seen[k];
  writeFileSync(SEEN_FILE, JSON.stringify(state));
}

function searchesForRun(rotation) {
  const rotated = SEARCHES.filter((s) => !s.priority);
  return [
    ...SEARCHES.filter((s) => s.priority),
    ...(rotated.length ? [rotated[rotation % rotated.length]] : []),
  ];
}

async function publish(body) {
  if (!NTFY_TOPIC) {
    console.log('[dry run, NTFY_TOPIC not set]', body.title);
    return;
  }
  const res = await fetch(NTFY_SERVER, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: NTFY_TOPIC, ...body }),
  });
  if (!res.ok) console.error(`ntfy HTTP ${res.status}: ${await res.text()}`);
}

// Normalise LinkedIn's location strings ("Pune Division, Maharashtra, India",
// "Greater Bengaluru Area", "Gurgaon") to one city name for titles and grouping.
const CITY_ALIASES = [
  [/bengaluru|bangalore/i, 'Bengaluru'],
  [/pune|pimpri/i, 'Pune'],
  [/gurugram|gurgaon/i, 'Gurugram'],
  [/noida/i, 'Noida'],
  [/delhi/i, 'Delhi'],
  [/hyderabad/i, 'Hyderabad'],
  [/chennai/i, 'Chennai'],
  [/mumbai|navi mumbai|thane/i, 'Mumbai'],
  [/kolkata/i, 'Kolkata'],
  [/ahmedabad/i, 'Ahmedabad'],
];

function shortCity(location) {
  if (!location) return null;
  for (const [re, name] of CITY_ALIASES) if (re.test(location)) return name;
  if (/^india$/i.test(location.trim())) return 'India (remote/any)';
  return location.replace(/^Greater\s+/i, '').replace(/\s+Area$/i, '').split(',')[0].trim() || null;
}

async function notifyJob(job) {
  const city = shortCity(job.location);
  await publish({
    title: `${city ? `${city} · ` : ''}${job.title} @ ${job.company}`,
    message: [
      `📍 ${job.location || 'Location not shown'}`,
      `⏰ Posted ${job.postedText || 'recently'}`,
      `👥 ${job.applicants || 'Applicant count not shown'}`,
      `🔎 ${job.searches.join(', ')}`,
      'Tap to open the job.',
    ].join('\n'),
    click: job.url,
    priority: job.priority ? 5 : 4,
    tags: job.priority ? ['rotating_light', 'briefcase'] : ['briefcase'],
  });
}

export // Non-priority jobs are grouped by city so NCR alerts aren't buried:
// Bengaluru and Pune each get one summary per run, every other city shares
// one "Other cities" summary with a heading per city.
const OWN_DIGEST_CITIES = ['Bengaluru', 'Pune'];
const DIGEST_MAX = 15;

function digestLine(j) {
  const apps = j.applicants ? ` · ${j.applicants.replace(/Be among the first (\d+) applicants/i, '<$1 applicants')}` : '';
  return `• ${j.title} @ ${j.company}${apps}\n  ${j.url}`;
}

async function notifyCityDigests(jobs) {
  const byCity = new Map();
  for (const j of jobs) {
    const city = shortCity(j.location) || 'India (remote/any)';
    if (!byCity.has(city)) byCity.set(city, []);
    byCity.get(city).push(j);
  }

  for (const city of OWN_DIGEST_CITIES) {
    const list = byCity.get(city);
    if (!list) continue;
    byCity.delete(city);
    const lines = list.slice(0, DIGEST_MAX).map(digestLine);
    if (list.length > DIGEST_MAX) lines.push(`…and ${list.length - DIGEST_MAX} more.`);
    await publish({
      title: `${city} · ${list.length} new job${list.length === 1 ? '' : 's'}`,
      message: lines.join('\n'),
      priority: 3,
      tags: ['briefcase'],
    });
  }

  if (byCity.size) {
    const cities = [...byCity.entries()].sort((a, b) => b[1].length - a[1].length);
    const total = cities.reduce((n, [, l]) => n + l.length, 0);
    const sections = [];
    let shown = 0;
    for (const [city, list] of cities) {
      if (shown >= DIGEST_MAX) break;
      const take = list.slice(0, DIGEST_MAX - shown);
      shown += take.length;
      sections.push(`— ${city} (${list.length}) —\n${take.map(digestLine).join('\n')}`);
    }
    if (total > shown) sections.push(`…and ${total - shown} more.`);
    await publish({
      title: `Other cities · ${total} new job${total === 1 ? '' : 's'}`,
      message: sections.join('\n\n'),
      priority: 2,
      tags: ['earth_asia'],
    });
  }
}

export async function main() {
  const previous = loadState();
  const firstRun = previous === null;
  const state = previous || { seen: {}, rotation: 0 };
  const seen = state.seen;
  // On the first run check every search, so all of them get seeded.
  const searches = firstRun ? SEARCHES : searchesForRun(state.rotation);
  state.rotation += 1;

  // Same job can match several searches (e.g. NCR and India); merge them.
  const byId = new Map();
  let failures = 0;
  let rateLimited = false;
  for (const search of searches) {
    let result;
    try {
      result = await fetchSearch(search);
    } catch (err) {
      if (!(err instanceof RateLimited)) throw err;
      console.warn(`${search.name}: rate-limited, skipping the rest of this run.`);
      rateLimited = true;
      failures++;
      break;
    }
    const { jobs, failed } = result;
    if (failed) failures++;
    console.log(`${search.name}: ${jobs.length} job(s) posted in the last hour${failed ? ' (partial, request failed)' : ''}`);
    for (const job of jobs) {
      const existing = byId.get(job.id);
      if (existing) {
        existing.searches.push(search.name);
        existing.priority ||= search.priority;
      } else {
        byId.set(job.id, { ...job, searches: [search.name], priority: search.priority });
      }
    }
    await jitter(5000, 9000);
  }

  const fresh = [...byId.values()].filter((j) => !seen[j.id] && !EXCLUDE_TITLE.test(j.title || ''));
  for (const j of byId.values()) if (EXCLUDE_TITLE.test(j.title || '')) seen[j.id] = Date.now();
  const now = Date.now();

  if (firstRun) {
    // Don't flood the phone on the very first run: remember what's already
    // posted and only alert on what appears after this.
    for (const j of byId.values()) seen[j.id] = now;
    await publish({
      title: 'Job alerts are live',
      message: `Watching ${SEARCHES.map((s) => s.name).join(', ')}. ${byId.size} job(s) from the last hour were noted; you'll get alerts for anything newer.${rateLimited ? ' (Some searches were rate-limited on this first run.)' : ''}`,
      tags: ['white_check_mark'],
      priority: 3,
    });
  } else {
    // Priority (NCR) jobs: one urgent alert each, with applicant count.
    // Everything else: a single digest for this run.
    const priorityJobs = fresh.filter((j) => j.priority);
    const otherJobs = fresh.filter((j) => !j.priority);
    for (const job of priorityJobs) {
      // Applicant count is a nice-to-have: skip it if LinkedIn is throttling.
      if (!rateLimited) {
        try {
          const detail = await fetchText(`https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${job.id}`);
          job.applicants = detail ? parseApplicants(detail) : null;
        } catch (err) {
          if (!(err instanceof RateLimited)) throw err;
          rateLimited = true;
        }
      }
      await notifyJob(job);
      seen[job.id] = now;
      console.log(`Alerted: ${job.title} @ ${job.company} [${job.searches.join(', ')}] ${job.applicants || ''}`);
      await jitter(1000, 2500);
    }
    if (otherJobs.length) {
      await notifyCityDigests(otherJobs);
      for (const job of otherJobs) seen[job.id] = now;
      console.log(`Digest: ${otherJobs.length} job(s) in ${[...new Set(otherJobs.map((j) => shortCity(j.location)))].join(', ')}`);
    }
  }

  // Runs don't fail on throttling (GitHub would email on every failed
  // scheduled run). Instead, warn once on the phone if it lasts ~30 min.
  const blocked = rateLimited || failures === searches.length;
  const wasBlocked = (state.blockedRuns || 0) >= 6;
  state.blockedRuns = blocked ? (state.blockedRuns || 0) + 1 : 0;
  if (state.blockedRuns === 6) {
    await publish({
      title: 'Job alerts: LinkedIn is throttling',
      message: 'The last 6 checks were rate-limited, so alerts may be delayed. It retries automatically every run.',
      tags: ['warning'],
      priority: 3,
    });
  }
  if (!blocked && wasBlocked) {
    await publish({ title: 'Job alerts: back to normal', message: 'LinkedIn checks are working again.', tags: ['white_check_mark'], priority: 2 });
  }

  saveState(state);
  console.log(`New: ${firstRun ? 0 : fresh.length}. Tracking ${Object.keys(seen).length} seen job(s).${blocked ? ' Throttled this run.' : ''}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
