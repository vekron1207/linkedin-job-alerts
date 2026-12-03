# LinkedIn job alerts → phone

Checks LinkedIn every ~30 minutes for newly posted jobs and pushes them to the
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

Every run checks Delhi NCR (Noida + 50 mi: Gurugram, Delhi), Bengaluru, Pune
and India-wide, then sends **one notification per location** with the 4 most
recently posted jobs first, each with how long ago it was posted (and "+N more"):

| Notification | Order |
|---|---|
| Noida · N new jobs, Gurugram · N new jobs, Delhi NCR · N new jobs | sent last, so they sit on top |
| Bengaluru · N new jobs, Pune · N new jobs | before NCR |
| Other cities · N new jobs (Hyderabad, Chennai, remote…) | first |

All notifications are sent at low priority (2): they appear silently, with
no sound or vibration.

When a check finds nothing new, it sends a silent "No new jobs · <time>"
notification, so you can tell the bot is still running.

Each job line has its link; tapping a city notification opens that city's
LinkedIn search sorted newest first. A job matching several searches is sent
once.

Edit `KEYWORDS` and `SEARCHES` at the top of `bot.mjs` to change this.

Each job is scored against the resume (role, seniority, stack, years asked
for; see `match.mjs`). Weak matches are dropped, strong ones get a ⭐ and are
listed first. Each job line shows:

- how long ago it was posted and the applicant count (🟢 under 25, i.e. still
  early)
- ✓ the resume skills the post mentions, or why it's a weaker fit
- 👤 when LinkedIn lists a named job poster you can message from the job page
- 🤝 the company's employees who share a college or past employer with you
  (Amrita, Krishna Engineering, GlobalLogic, NCERT, Optym, ICG Medical), the
  people most likely to refer you
- 👥 the company's recruiters (People tab filtered by "talent")

## Setup

1. Repo **Settings → Secrets and variables → Actions → New repository
   secret**: name `NTFY_TOPIC`, value = your private ntfy topic.
2. Subscribe to the same topic in the ntfy phone app.
3. **Actions** tab → *LinkedIn job alerts* → **Run workflow** once. You'll get
   "Job alerts are live"; after that it runs on its own every 5 minutes.

## Notes

- Each run queues the next one ~30 minutes later (GitHub's own cron never
  started on this repo); the cron schedule stays as a backup that restarts the
  chain if it ever stops.
- LinkedIn rate-limits the public search. The bot makes about 5 requests per
  run, pauses and moves on if a search is throttled (the next run's 1-hour
  window still covers it), and sends one phone warning if it stays throttled
  for about an hour.
- GitHub pauses scheduled workflows in a public repo after 60 days without
  commits; it emails first, and re-enabling is one click in the Actions tab.
- The repo must be **public** for free unlimited Actions minutes (a private
  repo's 2,000 free minutes/month run out in about a week at this frequency).
  The ntfy topic stays private as a secret.
