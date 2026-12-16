/**
 * Turns a contribution calendar into a continuous heightfield.
 *
 * Grid space: x runs along weeks (one unit per week), z along weekdays (one unit per day),
 * with each day occupying the unit square [week, week+1] x [weekday, weekday+1].
 * Heights are normalised to 0..1 here; world scaling happens in the scene.
 *
 * The surface is the smooth maximum of two data terms:
 *   - a plateau per day (keeps the calendar grid readable: each day is a flat-topped block), and
 *   - a gaussian blend of neighbouring days (lets consecutive active days merge into ridges).
 * No noise is added to heights: every bump on the terrain is a real day.
 */
import type { ContributionCalendar } from './data';

export interface DayCell {
  week: number;
  weekday: number;
  date: string;
  count: number;
  value: number;
  index: number;
}

export interface Heightfield {
  weeks: number;
  days: number;
  margin: number;
  cells: DayCell[];
  /** Normalised elevation per day, indexed [week * 7 + weekday]; -1 marks a day not in the calendar. */
  values: Float32Array;
  maxDaily: number;
  Sample(gx: number, gz: number): number;
  CellAt(gx: number, gz: number): DayCell | null;
}

const daysPerWeek = 7;
const blendSigma = 0.72;
const plateauWeight = 0.6;
const blendWeight = 1;
const smoothMaxK = 0.12;

/**
 * Maps a raw count to 0..1 on a square-root curve: between linear (one huge day flattens the rest)
 * and log (busy days all look alike). Heights stay proportional in rank and visibly different:
 * with a 58-commit max, 11 lands at ~0.45 and 25 at ~0.67.
 */
export function HeightForCount(count: number, maxDaily: number): number {
  if (count <= 0) return 0;
  const ceiling = Math.max(maxDaily, 4);
  // A small floor keeps single-commit days visible without making them hills.
  return Math.min(1, 0.05 + 0.95 * Math.sqrt(count / ceiling));
}

/**
 * Polynomial smooth maximum: like max(a, b) but blends where the two are within k of each other.
 */
function SmoothMax(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
}

/**
 * Flat-topped falloff for a day's own block, from 1 in its core to 0 just past its edges.
 * The rounded-square shape (L4 norm) is what keeps the calendar's grid visible in the terrain.
 */
function Plateau(localX: number, localZ: number): number {
  const dx = Math.abs(localX - 0.5) * 2;
  const dz = Math.abs(localZ - 0.5) * 2;
  const r = Math.pow(Math.pow(dx, 4) + Math.pow(dz, 4), 0.25);
  const t = Math.min(Math.max((r - 0.55) / 0.75, 0), 1);
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Builds the heightfield for a calendar. `margin` adds empty baseline (in grid units)
 * around the calendar so the terrain sits in a wider field instead of ending abruptly.
 */
export function BuildHeightfield(calendar: ContributionCalendar, margin = 6): Heightfield {
  const weeks = calendar.weeks.length;
  const values = new Float32Array(weeks * daysPerWeek).fill(-1);
  const cells: DayCell[] = [];
  const maxDaily = calendar.weeks.flat().reduce((m, d) => Math.max(m, d.count), 0);

  calendar.weeks.forEach((week, w) => {
    for (const day of week) {
      const value = HeightForCount(day.count, maxDaily);
      const index = w * daysPerWeek + day.weekday;
      values[index] = value;
      cells.push({ week: w, weekday: day.weekday, date: day.date, count: day.count, value, index });
    }
  });

  /**
   * Elevation of a day in grid coordinates, 0 outside the calendar or for missing days.
   */
  const ValueAt = (w: number, d: number): number => {
    if (w < 0 || w >= weeks || d < 0 || d >= daysPerWeek) return 0;
    return Math.max(values[w * daysPerWeek + d], 0);
  };

  const twoSigmaSq = 2 * blendSigma * blendSigma;

  /**
   * Normalised height at any point in grid space (continuous, so points can sit anywhere).
   */
  const Sample = (gx: number, gz: number): number => {
    const w = Math.floor(gx);
    const d = Math.floor(gz);
    const plateau = ValueAt(w, d) * Plateau(gx - w, gz - d);

    // Gaussian falloff from each neighbouring day's centre, combined with a soft maximum (an L4 norm)
    // rather than a sum: neighbours still merge into ridges, but a day's peak stays at its own height,
    // so the elevation of every peak is the mapped count and nothing else.
    let blend4 = 0;
    for (let dw = -2; dw <= 2; dw++) {
      for (let dd = -2; dd <= 2; dd++) {
        const v = ValueAt(w + dw, d + dd);
        if (v === 0) continue;
        const cx = w + dw + 0.5 - gx;
        const cz = d + dd + 0.5 - gz;
        const contribution = v * Math.exp(-(cx * cx + cz * cz) / twoSigmaSq);
        blend4 += contribution * contribution * contribution * contribution;
      }
    }
    const blend = Math.min(Math.pow(blend4, 0.25), 1);
    return SmoothMax(plateau * plateauWeight, blend * blendWeight, smoothMaxK);
  };

  /**
   * Returns the calendar day under a grid-space point, or null outside the calendar.
   */
  const CellAt = (gx: number, gz: number): DayCell | null => {
    const w = Math.floor(gx);
    const d = Math.floor(gz);
    if (w < 0 || w >= weeks || d < 0 || d >= daysPerWeek) return null;
    if (values[w * daysPerWeek + d] < 0) return null;
    return cells.find((c) => c.week === w && c.weekday === d) ?? null;
  };

  return { weeks, days: daysPerWeek, margin, cells, values, maxDaily, Sample, CellAt };
}
