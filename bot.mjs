// Polls LinkedIn's public (logged-out) job search and pushes jobs that are
// new since the last run to an ntfy topic. No LinkedIn account is used.
// Runs every ~30 minutes in GitHub Actions; seen job IDs persist via the
// Actions cache (see .github/workflows/alerts.yml). Each run sends one
// notification per location with the newest few jobs there, most recently
// posted first.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { scoreJob } from './match.mjs';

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

// All searches run every time (runs are 30 min apart, so the request count
// stays low). priority marks the NCR search, whose alerts are sent last so
// they sit on top of the phone's notification list, and at higher priority.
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
    const companySlug = subtitle ? (subtitle[1].match(/linkedin\.com\/company\/([^/?"]+)/) || [])[1] || null : null;
    jobs.push({
      companySlug,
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
    // throttleWarned is new; older state had no reliable blocked count, so
    // start counting afresh.
    return { seen: s.seen || {}, blockedRuns: 'throttleWarned' in s ? s.blockedRuns || 0 : 0, throttleWarned: !!s.throttleWarned };
  } catch {
    return { seen: {}, blockedRuns: 0 };
  }
}

function saveState(state) {
  const cutoff = Date.now() - SEEN_TTL_DAYS * 864e5;
  for (const [k, t] of Object.entries(state.seen)) if (t < cutoff) delete state.seen[k];
  writeFileSync(SEEN_FILE, JSON.stringify(state));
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
  [/delhi|ghaziabad|faridabad/i, 'Delhi NCR'],
  [/hyderabad/i, 'Hyderabad'],
  [/chennai/i, 'Chennai'],
  [/mumbai|navi mumbai|thane/i, 'Mumbai'],
  [/kolkata/i, 'Kolkata'],
  [/ahmedabad/i, 'Ahmedabad'],
];

function shortCity(location) {
  if (!location) return null;
  for (const [re, name] of CITY_ALIASES) if (re.test(location)) return name;
  if (/^india$/i.test(location.trim())) return 'Remote/any city';
  return location.replace(/^Greater\s+/i, '').replace(/\s+Area$/i, '').split(',')[0].trim() || null;
}

// NCR, Bengaluru and Pune cities get their own notification; anything else
// (Hyderabad, Chennai, remote…) is clubbed into one "Other cities" one.
const NCR_CITIES = new Set(['Noida', 'Gurugram', 'Delhi NCR']);
const OWN_GROUP_CITIES = new Set([...NCR_CITIES, 'Bengaluru', 'Pune']);
const JOBS_PER_GROUP = 4;

// LinkedIn search for a city, newest first, so "+N more" is one tap away.
function citySearchUrl(city) {
  const location = city === 'Delhi NCR' ? 'New Delhi, Delhi, India' : `${city}, India`;
  const params = new URLSearchParams({ keywords: KEYWORDS, location, f_TPR: 'r3600', sortBy: 'DD' });
  return `https://www.linkedin.com/jobs/search/?${params}`;
}

// "12 minutes ago" -> 12, "1 hour ago" -> 60. Unknown sorts last.
function minutesAgo(postedText) {
  if (!postedText) return Infinity;
  if (/just now|moments? ago|seconds? ago/i.test(postedText)) return 0;
  const m = postedText.match(/(\d+)\s*(minute|hour|day|week)/i);
  if (!m) return Infinity;
  const n = Number(m[1]);
  return { minute: 1, hour: 60, day: 1440, week: 10080 }[m[2].toLowerCase()] * n;
}

function ago(j) {
  const m = minutesAgo(j.postedText);
  if (m === Infinity) return '';
  if (m < 60) return ` · ${m} min ago`;
  return ` · ${Math.round(m / 60)}h ago`;
}

// The company's People tab filtered by "talent" (Talent Acquisition, People &
// Talent…); in testing this surfaced the actual job posters.
function hiringTeamUrl(job) {
  if (!job.companySlug) return null;
  return `https://www.linkedin.com/company/${job.companySlug}/people/?keywords=talent`;
}

// Employees who share a college or past employer with the resume: the
// people most likely to refer. The People tab accepts OR in keywords.
const REFERRAL_KEYWORDS =
  'Amrita OR "Krishna Engineering" OR GlobalLogic OR NCERT OR Optym OR "ICG Medical"';
function referralUrl(job) {
  if (!job.companySlug) return null;
  return `https://www.linkedin.com/company/${job.companySlug}/people/?keywords=${encodeURIComponent(REFERRAL_KEYWORDS)}`;
}

// "Be among the first 25 applicants" / "12 applicants" / "Over 200 applicants"
function applicantCount(text) {
  if (!text) return null;
  if (/among the first/i.test(text)) return 0;
  const m = text.match(/(\d[\d,]*)/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

function applicantsLabel(j) {
  const n = applicantCount(j.applicants);
  if (n === null) return '';
  if (n === 0) return ' · 🟢 <25 applicants';
  return n < 25 ? ` · 🟢 ${n} applicants` : ` · ${/over/i.test(j.applicants) ? 'over ' : ''}${n} applicants`;
}

function jobLine(j, n, withCity) {
  const city = withCity ? ` (${shortCity(j.location) || 'India'})` : '';
  const star = j.match && j.match.tier === 'strong' ? '⭐ ' : '';
  const lines = [`${n}. ${star}${j.title} @ ${j.company}${city}${ago(j)}${applicantsLabel(j)}`];
  if (j.match && j.match.why.length) lines.push(`   ✓ ${j.match.why.join(' · ')}`);
  lines.push(`   ${j.url}`);
  if (j.hasPoster) lines.push('   👤 Job poster listed: open the job and tap Message');
  const refer = referralUrl(j);
  if (refer) lines.push(`   🤝 Referrals: ${refer}`);
  const team = hiringTeamUrl(j);
  if (team) lines.push(`   👥 Recruiters: ${team}`);
  return lines.join('\n');
}

function groupJobs(jobs) {
  const groups = new Map();
  for (const j of jobs) {
    const city = shortCity(j.location);
    const key = city && OWN_GROUP_CITIES.has(city) ? city : 'Other cities';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(j);
  }
  return groups;
}

async function notifyGroup(name, unsorted) {
  const isNcr = NCR_CITIES.has(name);
  // Most recently posted first: those are the ones to apply to first.
  // Strong matches first; within a tier, most recently posted first.
  const rank = (j) => (j.match && j.match.tier === 'strong' ? 0 : 1);
  const jobs = [...unsorted].sort((a, b) => rank(a) - rank(b) || minutesAgo(a.postedText) - minutesAgo(b.postedText));
  const strong = jobs.filter((j) => rank(j) === 0).length;
  const shown = jobs.slice(0, JOBS_PER_GROUP);
  const lines = [shown.map((j, i) => jobLine(j, i + 1, name === 'Other cities')).join('\n\n')];
  const extra = jobs.length - shown.length;
  if (extra > 0) lines.push(`\n+${extra} more${name === 'Other cities' ? '' : ', tap to see all'}`);
  await publish({
    title: `${name} · ${jobs.length} new job${jobs.length === 1 ? '' : 's'}${strong ? ` (${strong} ⭐)` : ''}`,
    message: lines.join('\n'),
    // Tapping opens the single job, or the city's newest-first search.
    click: jobs.length === 1 ? jobs[0].url : name === 'Other cities' ? undefined : citySearchUrl(name),
    // 2 = low: shows silently, with no sound or vibration.
    priority: 2,
    tags: isNcr ? ['rotating_light', 'briefcase'] : ['briefcase'],
  });
}

// Reads each new job's public page for the applicant count and whether a
// named job poster is attached. Pages are fetched slowly and the step stops
// at the first sign of throttling; those jobs are still alerted.
const MAX_DETAIL_FETCHES = 30;

async function enrich(jobs) {
  const ordered = [...jobs].sort((a, b) => minutesAgo(a.postedText) - minutesAgo(b.postedText));
  for (const job of ordered.slice(0, MAX_DETAIL_FETCHES)) {
    try {
      const html = await fetchText(`https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${job.id}`);
      if (html) {
        job.applicants = parseApplicants(html);
        const desc = html.match(/show-more-less-html__markup[^>]*>([\s\S]*?)<\/div>/i);
        job.description = desc ? desc[1].replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ') : '';
        // Shown only when a named poster is attached to the job (their name
        // is visible only when logged in).
        job.hasPoster = /message-the-recruiter/.test(html);
      }
    } catch (err) {
      if (!(err instanceof RateLimited)) throw err;
      console.warn('Job pages rate-limited; skipping the rest this run.');
      break;
    }
    await jitter(2500, 5000);
  }
}

export async function main() {
  const previous = loadState();
  const firstRun = previous === null;
  const state = previous || { seen: {}, blockedRuns: 0 };
  const seen = state.seen;
  const searches = SEARCHES;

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
      // Skip just this search (the next run's 1-hour window still covers it)
      // and give LinkedIn a longer pause before the next one.
      console.warn(`${search.name}: rate-limited, skipping it this run.`);
      rateLimited = true;
      failures++;
      await jitter(40000, 60000);
      continue;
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

  let fresh = [...byId.values()].filter((j) => !seen[j.id] && !EXCLUDE_TITLE.test(j.title || ''));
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
      priority: 2,
    });
  } else {
    await enrich(fresh);

    // Score against the resume and drop weak matches (marked seen so they
    // don't come back next run).
    for (const j of fresh) j.match = scoreJob(j);
    const weak = fresh.filter((j) => j.match.tier === 'weak');
    for (const j of weak) seen[j.id] = now;
    fresh = fresh.filter((j) => j.match.tier !== 'weak');
    console.log(`Match: ${fresh.filter((j) => j.match.tier === 'strong').length} strong, ${fresh.length} sent, ${weak.length} weak hidden.`);

    // One notification per location, newest jobs first (LinkedIn returns
    // them newest first). NCR goes last so it lands on top of the list.
    const groups = groupJobs(fresh);
    const order = [...groups.keys()].sort((x, y) => Number(NCR_CITIES.has(x)) - Number(NCR_CITIES.has(y)));
    for (const name of order) {
      const jobs = groups.get(name);
      await notifyGroup(name, jobs);
      console.log(`${name}: sent ${Math.min(jobs.length, JOBS_PER_GROUP)} of ${jobs.length} new job(s)`);
      await jitter(800, 1500);
    }
    for (const j of fresh) seen[j.id] = now;

    // Heartbeat, so a quiet half hour is clearly not a stuck bot.
    if (fresh.length === 0) {
      const at = new Date(now).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
      await publish({
        title: `No new jobs · ${at}`,
        message: `Checked ${SEARCHES.map((s) => s.name).join(', ')}: ${byId.size} posted in the last hour, none new or matching.${failures ? ` ${failures} search(es) were rate-limited and will be covered next run.` : ''} Next check in about 30 minutes.`,
        tags: ['zzz'],
        priority: 2,
      });
    }
  }

  // Runs don't fail on throttling (GitHub would email on every failed run).
  // Instead, warn once on the phone if it lasts about an hour.
  // Only count a run as blocked when most searches failed; one skipped city
  // is covered by the next run's 1-hour window anyway.
  const blocked = failures * 2 > searches.length;
  const wasBlocked = (state.blockedRuns || 0) >= 2;
  state.blockedRuns = blocked ? (state.blockedRuns || 0) + 1 : 0;
  if (state.blockedRuns === 2) {
    await publish({
      title: 'Job alerts: LinkedIn is throttling',
      message: 'The last 2 checks (about an hour) were rate-limited, so some alerts may be missed. It keeps retrying every 30 minutes.',
      tags: ['warning'],
      priority: 2,
    });
  }
  if (!blocked && wasBlocked && state.throttleWarned) {
    await publish({ title: 'Job alerts: back to normal', message: 'LinkedIn checks are working again.', tags: ['white_check_mark'], priority: 2 });
  }
  if (state.blockedRuns === 2) state.throttleWarned = true;
  if (!blocked) state.throttleWarned = false;

  saveState(state);
  console.log(`New: ${firstRun ? 0 : fresh.length}. Tracking ${Object.keys(seen).length} seen job(s).${failures ? ` ${failures} search(es) throttled.` : ''}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
