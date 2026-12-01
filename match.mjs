// Scores how well a job fits the resume, from its title and (when fetched)
// its description. Higher is better. Used to star strong matches, hide weak
// ones, and order each alert.

// Stack from the resume. Weight = how central it is to the profile.
const SKILLS = [
  [/next\.?js/i, 4, 'Next.js'],
  [/typescript/i, 3, 'TypeScript'],
  [/node\.?js|\bnode\b/i, 3, 'Node.js'],
  [/\breact(\.js)?\b(?!\s*native)/i, 3, 'React'],
  [/\bpython\b/i, 3, 'Python'],
  [/\bazure\b/i, 3, 'Azure'],
  [/\.net\b|\bc#|asp\.net/i, 3, '.NET'],
  [/salesforce/i, 2, 'Salesforce'],
  [/django|fastapi/i, 2, 'Django/FastAPI'],
  [/postgres(ql)?/i, 2, 'PostgreSQL'],
  [/microservices?/i, 2, 'microservices'],
  [/rest(ful)? apis?/i, 1, 'REST'],
  [/javascript/i, 1, 'JavaScript'],
  [/\bjava\b|spring boot/i, 1, 'Java'],
  [/\baws\b|docker|kubernetes|ci\/cd/i, 1, 'cloud/DevOps'],
  [/system design|architecture/i, 1, 'architecture'],
];

// Title signals.
const ROLE_FIT = /full[\s-]?stack|back[\s-]?end|software (engineer|developer)|\bsde\b|\bswe\b|application developer|platform engineer/i;
const SENIOR = /\b(senior|sr\.?|lead|staff|principal|architect|sde[\s-]?(2|ii|iii|3)|engineer (ii|iii|2|3)|developer (ii|iii|2|3)|tech(nical)? lead|team lead|manager)\b/i;
const JUNIOR = /\b(junior|jr\.?|associate|graduate|entry|sde[\s-]?(1|i)\b|engineer i\b|developer i\b)\b/i;
const OFF_STACK = /\b(android|ios|flutter|react native|embedded|firmware|sap|mainframe|cobol|data engineer|ml engineer|machine learning|data scientist|golang|rust|scala|php|wordpress|salesforce admin|servicenow|power bi|tableau|etl|unity|game)\b/i;

// "3-6 years", "5+ years", "minimum 8 years"
function experienceRange(text) {
  const m =
    text.match(/(\d{1,2})\s*(?:\+|plus)?\s*(?:-|–|to)\s*(\d{1,2})\s*\+?\s*(?:years|yrs)/i) ||
    text.match(/(?:minimum|min\.?|at least|over)?\s*(\d{1,2})\s*\+?\s*(?:years|yrs)/i);
  if (!m) return null;
  const min = Number(m[1]);
  const max = m[2] ? Number(m[2]) : min + 3;
  return min > 25 || max > 30 ? null : { min, max };
}

const MY_YEARS = 5;

export function scoreJob(job) {
  const title = job.title || '';
  const text = `${title}\n${job.description || ''}`;
  let score = 0;
  const why = [];

  if (ROLE_FIT.test(title)) score += 3;
  if (SENIOR.test(title)) score += 3;
  if (JUNIOR.test(title)) score -= 3;
  if (OFF_STACK.test(title)) {
    score -= 5;
    why.push('different stack');
  }

  const hits = SKILLS.filter(([re]) => re.test(text));
  score += hits.reduce((n, [, w]) => n + w, 0);
  if (hits.length) why.push(hits.slice(0, 4).map(([, , label]) => label).join(', '));

  const exp = job.description ? experienceRange(job.description) : null;
  if (exp) {
    if (exp.min <= MY_YEARS + 1 && exp.max >= MY_YEARS - 1) score += 3;
    else if (exp.min > MY_YEARS + 3) {
      score -= 3;
      why.push(`asks ${exp.min}+ yrs`);
    } else if (exp.max < MY_YEARS - 2) {
      score -= 2;
      why.push(`for ${exp.min}-${exp.max} yrs`);
    }
  }

  // Without a description only the title is known, so the score is lower by
  // nature; don't let that alone hide a job.
  const tier = score >= 12 ? 'strong' : score >= (job.description ? 5 : 2) ? 'ok' : 'weak';
  return { score, tier, why };
}
