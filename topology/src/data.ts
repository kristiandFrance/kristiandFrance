/**
 * Contribution calendar types and loading. The JSON is produced by scripts/fetch-contributions.mjs.
 */

export interface ContributionDay {
  date: string;
  count: number;
  weekday: number;
}

export interface ContributionCalendar {
  login: string;
  generatedAt: string;
  source: string;
  total: number;
  from: string;
  to: string;
  maxDaily: number;
  activeDays: number;
  weeks: ContributionDay[][];
}

/**
 * Loads the calendar JSON and checks its shape. Throws with a readable message on failure,
 * so the page can show its fallback rather than an empty or invented terrain.
 */
export async function LoadCalendar(url: string): Promise<ContributionCalendar> {
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`Contribution data unavailable (HTTP ${response.status})`);
  }
  const calendar = (await response.json()) as ContributionCalendar;
  if (!Array.isArray(calendar.weeks) || calendar.weeks.length === 0) {
    throw new Error('Contribution data is empty');
  }
  return calendar;
}
