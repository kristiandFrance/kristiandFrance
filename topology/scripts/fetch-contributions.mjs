/**
 * Fetches a user's real GitHub contribution calendar and writes it as JSON.
 *
 * Source order:
 *   1. GitHub GraphQL API (contributionsCollection.contributionCalendar), when a token is set
 *      in CONTRIB_TOKEN or GITHUB_TOKEN. The token is only ever read from the environment and
 *      is never written to the output.
 *   2. The public calendar fragment at github.com/users/<login>/contributions (no token needed),
 *      used when no token is set or the API call fails.
 *
 * Nothing is ever invented: if both sources fail the script exits non-zero and leaves any
 * previous output file untouched, so a bad run can't replace real data with an empty field.
 *
 * Usage: node scripts/fetch-contributions.mjs [login] [outFile]
 *   login   defaults to GITHUB_REPOSITORY_OWNER, then "kristiandFrance"
 *   outFile defaults to public/contributions.json
 */
import { writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const login = process.argv[2] || process.env.GITHUB_REPOSITORY_OWNER || 'kristiandFrance';
const outFile = resolve(process.argv[3] || 'public/contributions.json');
const userAgent = 'contribution-topology';

const query = `
query ($login: String!) {
  user(login: $login) {
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays { date contributionCount weekday }
        }
      }
    }
  }
}`;

/**
 * Calls the GraphQL API and returns the calendar weeks in the shared output shape.
 */
async function FetchFromGraphQL(token) {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': userAgent,
    },
    body: JSON.stringify({ query, variables: { login } }),
  });
  if (!response.ok) {
    throw new Error(`GraphQL HTTP ${response.status}`);
  }
  const body = await response.json();
  if (body.errors?.length) {
    throw new Error(`GraphQL: ${body.errors.map((e) => e.message).join('; ')}`);
  }
  const calendar = body.data?.user?.contributionsCollection?.contributionCalendar;
  if (!calendar) {
    throw new Error('GraphQL: no calendar in response');
  }
  return {
    source: 'graphql',
    total: calendar.totalContributions,
    weeks: calendar.weeks.map((week) =>
      week.contributionDays.map((day) => ({
        date: day.date,
        count: day.contributionCount,
        weekday: day.weekday,
      })),
    ),
  };
}

/**
 * Reads the public contribution calendar HTML and parses each day's date and count.
 * Counts come from each day's tooltip ("5 contributions on ..." / "No contributions on ...").
 */
async function FetchFromPublicCalendar() {
  const response = await fetch(`https://github.com/users/${encodeURIComponent(login)}/contributions`, {
    headers: { 'User-Agent': userAgent, Accept: 'text/html' },
  });
  if (!response.ok) {
    throw new Error(`Public calendar HTTP ${response.status}`);
  }
  const html = await response.text();

  // Each day cell carries an id that its <tool-tip for="..."> references.
  const cellIdToDate = new Map();
  for (const match of html.matchAll(/<td[^>]*?data-date="(\d{4}-\d{2}-\d{2})"[^>]*?id="([^"]+)"/g)) {
    cellIdToDate.set(match[2], match[1]);
  }
  // Some markup orders id before data-date; catch that form too.
  for (const match of html.matchAll(/<td[^>]*?id="([^"]+)"[^>]*?data-date="(\d{4}-\d{2}-\d{2})"/g)) {
    cellIdToDate.set(match[1], match[2]);
  }
  const countByDate = new Map();
  for (const match of html.matchAll(/<tool-tip[^>]*?for="([^"]+)"[^>]*>([^<]*)<\/tool-tip>/g)) {
    const date = cellIdToDate.get(match[1]);
    if (!date) continue;
    const text = match[2].trim();
    const counted = text.match(/^([\d,]+)\s+contribution/);
    countByDate.set(date, counted ? Number(counted[1].replace(/,/g, '')) : 0);
  }
  if (countByDate.size < 300) {
    throw new Error(`Public calendar: only parsed ${countByDate.size} days`);
  }

  // Rebuild GitHub's week columns (Sunday-first) from the dates themselves.
  const dates = [...countByDate.keys()].sort();
  const weeks = [];
  let week = [];
  for (const date of dates) {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday === 0 && week.length) {
      weeks.push(week);
      week = [];
    }
    week.push({ date, count: countByDate.get(date), weekday });
  }
  if (week.length) weeks.push(week);

  const total = dates.reduce((sum, date) => sum + countByDate.get(date), 0);
  return { source: 'public-calendar', total, weeks };
}

/**
 * Checks the calendar is complete and ordered before it is allowed to replace the old file.
 */
function Validate(calendar) {
  const days = calendar.weeks.flat();
  if (calendar.weeks.length < 50 || calendar.weeks.length > 54) {
    throw new Error(`Unexpected week count ${calendar.weeks.length}`);
  }
  for (let i = 1; i < days.length; i++) {
    if (days[i].date <= days[i - 1].date) throw new Error(`Days out of order at ${days[i].date}`);
  }
  for (const day of days) {
    if (!Number.isInteger(day.count) || day.count < 0) throw new Error(`Bad count on ${day.date}`);
    if (day.weekday < 0 || day.weekday > 6) throw new Error(`Bad weekday on ${day.date}`);
  }
  const sum = days.reduce((s, d) => s + d.count, 0);
  if (sum !== calendar.total) {
    // GraphQL's total can include contributions not shown per day; keep the API's figure but note it.
    console.warn(`Note: day sum ${sum} differs from reported total ${calendar.total}`);
  }
}

/**
 * Entry point: tries each source in order, validates, and writes the file atomically.
 */
async function Main() {
  const token = process.env.CONTRIB_TOKEN || process.env.GITHUB_TOKEN;
  const attempts = [];
  if (token) attempts.push(['GraphQL', () => FetchFromGraphQL(token)]);
  attempts.push(['public calendar', FetchFromPublicCalendar]);

  let calendar = null;
  for (const [name, attempt] of attempts) {
    try {
      calendar = await attempt();
      Validate(calendar);
      break;
    } catch (error) {
      console.warn(`${name} failed: ${error.message}`);
      calendar = null;
    }
  }
  if (!calendar) {
    console.error('No source returned a valid calendar; previous data left in place.');
    process.exit(1);
  }

  const days = calendar.weeks.flat();
  const output = {
    login,
    generatedAt: new Date().toISOString(),
    source: calendar.source,
    total: calendar.total,
    from: days[0].date,
    to: days[days.length - 1].date,
    maxDaily: Math.max(...days.map((d) => d.count)),
    activeDays: days.filter((d) => d.count > 0).length,
    weeks: calendar.weeks,
  };
  await mkdir(dirname(outFile), { recursive: true });
  const temp = `${outFile}.tmp`;
  await writeFile(temp, JSON.stringify(output));
  await rename(temp, outFile);
  console.log(
    `${login}: ${output.total} contributions, ${output.activeDays} active days, ` +
      `${calendar.weeks.length} weeks (${output.from} to ${output.to}) via ${output.source} -> ${outFile}`,
  );
}

Main();
