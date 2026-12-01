# LinkedIn job alerts → phone

Checks LinkedIn every ~5 minutes for newly posted jobs and pushes them to the
[ntfy](https://ntfy.sh) app. Runs on GitHub Actions, so no computer has to be
on, and it uses LinkedIn's **public, logged-out** job search, so no LinkedIn
account or cookie is involved.

## What it watches

Keywords: any developer / engineer / full stack / backend / SDE / lead /
architect title, **and** at least one of Next.js, React, Node.js, TypeScript,
JavaScript, Python, Django, FastAPI, Java, Spring Boot, .NET, C#, Azure, AWS,
Salesforce, Docker, Kubernetes, PostgreSQL, microservices. All workplace types.
Internship, trainee, recruiter/HR, sales, marketing, testing/QA, business
analyst, administrator, customer success and data scientist titles are skipped.
Only jobs posted in the last hour, newest first.

| Search | Checked | How it arrives |
|---|---|---|
| Delhi NCR (Noida + 50 mi: Gurugram, Delhi) | every run (~5 min) | one urgent alert per job, titled with the city ("Noida · …") |
| Bengaluru, Pune | one per run, in turn | one summary per city per run |
| India-wide | in turn | one "Other cities" summary, grouped by city |

NCR alerts show applicant count and open the job when tapped; summaries list
each job with its link. A job matching several searches is sent once.

Edit `KEYWORDS` and `SEARCHES` at the top of `bot.mjs` to change this.

## Setup

1. Repo **Settings → Secrets and variables → Actions → New repository
   secret**: name `NTFY_TOPIC`, value = your private ntfy topic.
2. Subscribe to the same topic in the ntfy phone app.
3. **Actions** tab → *LinkedIn job alerts* → **Run workflow** once. You'll get
   "Job alerts are live"; after that it runs on its own every 5 minutes.

## Notes

- Each run queues the next one ~5 minutes later (GitHub's own cron is
  unreliable on new repos); the cron schedule stays as a backup that restarts
  the chain if it ever stops. Alerts typically arrive within 5–10 minutes of a
  job being posted.
- LinkedIn rate-limits the public search. The bot keeps requests low (2–3 per
  run), backs off on HTTP 429, and sends one phone warning if it stays
  throttled for ~30 minutes.
- GitHub pauses scheduled workflows in a public repo after 60 days without
  commits; it emails first, and re-enabling is one click in the Actions tab.
- The repo must be **public** for free unlimited Actions minutes (a private
  repo's 2,000 free minutes/month run out in about a week at this frequency).
  The ntfy topic stays private as a secret.
