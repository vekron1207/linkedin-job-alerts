// Contact extraction from a job post, and the outreach copy: a Gmail draft
// (longer, with resume) and a short LinkedIn note (fits a connection request).
// The two are written differently on purpose; both keep the humour light.

const ME = {
  name: 'Varun Kashyap',
  phone: '+91-9205442469',
  email: 'varun.kashyap1207@gmail.com',
  linkedin: 'linkedin.com/in/varun-kashyap1207',
  github: 'github.com/vekron1207',
};

// Addresses in a post that aren't a way to apply.
const IGNORE_EMAIL =
  /^(no-?reply|do-?not-?reply|privacy|legal|abuse|support|security|accommodations?|disability|ada|eeo|unsubscribe|webmaster|postmaster)@|@(linkedin|example|sentry|wixpress)\./i;

export function extractEmails(html) {
  const text = html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#64;|&commat;|\s?\[at\]\s?|\s?\(at\)\s?/gi, '@')
    .replace(/\s?\[dot\]\s?|\s?\(dot\)\s?/gi, '.');
  const found = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
  const clean = found
    .map((e) => e.replace(/\.+$/, '').toLowerCase())
    .filter((e) => !IGNORE_EMAIL.test(e) && !/\.(png|jpe?g|gif|svg|webp)$/.test(e));
  return [...new Set(clean)];
}

// Stable choice per job, so a job always gets the same template.
function pick(list, seed) {
  let h = 0;
  for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return list[h % list.length];
}

function shorten(s, max) {
  if (!s) return '';
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

// ---------- Gmail draft ----------

const EMAIL_TEMPLATES = [
  (j) => ({
    subject: `${j.title}: applying before the coffee went cold`,
    body: `Hi ${j.company} hiring team,

I spotted your ${j.title} opening shortly after it went live, which says either real enthusiasm or a slightly over-engineered job alert bot. (It's both. I built the bot.)

The short version of me: 5+ years building web platforms and backend services, currently a team lead shipping Next.js/TypeScript, Node.js and Python apps on Azure, with plenty of Salesforce integration work along the way. I like owning things end to end, from the first design chat to a calm, uneventful production release.

My resume is attached. If it looks like a fit, I'd love 20 minutes to talk. I promise to be at least as responsive as my alert bot.`,
  }),
  (j) => ({
    subject: `${j.title} at ${j.company}: one engineer, fully tested, CI/CD included`,
    body: `Hello ${j.company} team,

I'd like to apply for the ${j.title} role. I come with the usual features (full-stack development, code review, mentoring) and a few you don't always get out of the box: I write the documentation, I read the logs, and I genuinely enjoy a boring deploy.

For the last couple of years I've led a small engineering team, building job platforms and internal tools in Next.js, TypeScript, Python and Node.js, running on Azure with Azure DevOps pipelines and a lot of Salesforce integration. Before that I built finance APIs at NCERT.

Resume attached. Happy to walk you through any of it, ideally before your inbox fills up.`,
  }),
  (j) => ({
    subject: `${j.title}: zero unexplained production incidents (the explained ones make great stories)`,
    body: `Hi ${j.company} hiring team,

Your ${j.title} opening caught my eye, so I'm sending this before it gets buried under a few hundred other applications.

I'm a full-stack engineer with 5+ years of experience, currently leading a team that builds and runs candidate-facing web platforms, backend services and the Azure infrastructure under them. Day to day that means Next.js, React, TypeScript, Node.js, Python/Django, Salesforce integrations and CI/CD, plus the occasional root-cause hunt that makes a good story later.

I've attached my resume. If there's a fit, I'd be glad to talk at whatever time suits you.`,
  }),
];

export function buildEmail(job) {
  const { subject, body } = pick(EMAIL_TEMPLATES, job.id)({
    ...job,
    title: shorten(job.title, 80),
    company: job.company || 'there',
  });
  const signature = `

Best regards,
${ME.name}
${ME.phone} | ${ME.email}
${ME.linkedin} | ${ME.github}

Job post: ${job.url}`;
  return { subject, text: body + signature };
}

// ---------- LinkedIn note (connection request: 300 characters max) ----------

const NOTE_TEMPLATES = [
  (t, c) => `Hi! Saw ${c} is hiring a ${t}. I'm a full-stack team lead (Next.js, Python, Azure) who gets oddly excited about boring, reliable deploys. Would love to connect and share my resume.`,
  (t, c) => `Hello! Your ${t} role at ${c} caught my eye faster than a failing build. 5+ yrs full-stack, currently leading a team. Happy to send my resume if you're open to a quick chat.`,
  (t, c) => `Hi! I'd love to be considered for ${t} at ${c}. I write code, lead a small team and keep production calm. Coffee-powered, bug-averse, resume ready.`,
  (t, c) => `Hi! Applying for ${t} at ${c}. Full-stack engineer and team lead; my code has tests and my commit messages have feelings. Would love to connect.`,
];

export function buildLinkedInNote(job) {
  const make = pick(NOTE_TEMPLATES, `${job.id}-note`);
  const company = job.company || 'your team';
  let note = make(shorten(job.title, 60), company);
  if (note.length > 300) note = make(shorten(job.title, 35), shorten(company, 30));
  return shorten(note, 300);
}

// The company's People tab filtered by "talent", which matches Talent
// Acquisition, People & Talent and similar titles; in testing this surfaced
// the actual job posters, where "recruiter" often matched nobody.
export function hiringTeamUrl(job) {
  if (!job.companySlug) return null;
  return `https://www.linkedin.com/company/${job.companySlug}/people/?keywords=talent`;
}
