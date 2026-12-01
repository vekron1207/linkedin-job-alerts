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
and India-wide, then sends **one notification per location** with the 3 most
recently posted jobs first, each with how long ago it was posted (and "+N more"):

| Notification | Priority |
|---|---|
| Noida · N new jobs, Gurugram · N new jobs, Delhi NCR · N new jobs | urgent, sent last so they sit on top |
| Bengaluru · N new jobs, Pune · N new jobs | normal |
| Other cities · N new jobs (Hyderabad, Chennai, remote…) | low |

Each job line has its link; tapping a city notification opens that city's
LinkedIn search sorted newest first. A job matching several searches is sent
once.

Edit `KEYWORDS` and `SEARCHES` at the top of `bot.mjs` to change this.

## Outreach for each job

For every new job, the bot also reads the public job page and:

- **Finds a contact email** if the post lists one ("send your CV to…").
  Addresses aren't guessed; noreply, privacy and accommodation addresses are
  ignored.
- **Saves a Gmail draft** to that address with the resume attached (one of
  three light-hearted templates). Drafts are never sent automatically; review
  them in Gmail → Drafts. The same address isn't drafted again within 7 days.
- **Adds a LinkedIn note** for each job, under 300 characters so it fits a
  connection request: the alert's **Copy note 1/2/3** buttons copy just that
  job's note. Each job also links to the company's People tab filtered by
  "talent" (👥), and is flagged 👤 when LinkedIn lists a named job poster you
  can message from the job page. Nothing is sent on LinkedIn automatically.

Edit the templates in `outreach.mjs`.

### Secrets for drafts

| Secret | Value |
|---|---|
| `GMAIL_ADDRESS` | your Gmail address |
| `GMAIL_APP_PASSWORD` | a Gmail app password (Google Account → Security → 2-Step Verification → App passwords) |
| `RESUME_KEY` | the key `resume.pdf.enc` was encrypted with |

Without them the bot still sends alerts and notes, just no drafts. To replace
the resume: `openssl enc -aes-256-cbc -pbkdf2 -salt -in resume.pdf -out resume.pdf.enc -pass pass:<RESUME_KEY>`.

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
