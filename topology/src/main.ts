/**
 * Page entry: loads the real contribution data, builds the terrain and runs either
 *   - the interactive view (hover a day for its date and count, cursor parallax), or
 *   - export mode (?export), where scripts/export.mjs steps frames through window.Topology.
 */
import { LoadCalendar, type ContributionCalendar } from './data';
import { BuildHeightfield } from './heightfield';
import { TopologyScene } from './scene';
import type { TerrainDetail } from './terrain';

declare global {
  interface Window {
    Topology?: { Ready: Promise<ExportInfo>; RenderAt(time: number): void };
  }
}

interface ExportInfo {
  points: number;
  total: number;
  activeDays: number;
  from: string;
  to: string;
  source: string;
}

const params = new URLSearchParams(location.search);
const exportMode = params.has('export');
const loopSeconds = exportMode ? 12 : 30;

/**
 * Picks point density and secondary layers for the device: dense on desktop and in exports,
 * lighter on small or low-power screens while keeping the same silhouette.
 */
function ChooseDetail(width: number): TerrainDetail {
  if (exportMode) return { pointResolution: 16, density: 1, contourResolution: 5, dustCount: 900 };
  if (width < 700) return { pointResolution: 9, density: 0.8, contourResolution: 0, dustCount: 260 };
  if (width < 1200) return { pointResolution: 12, density: 0.95, contourResolution: 4, dustCount: 600 };
  return { pointResolution: 15, density: 1, contourResolution: 5, dustCount: 900 };
}

/**
 * Returns true when the browser can create a WebGL context at all.
 */
function HasWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    return !!(probe.getContext('webgl2') || probe.getContext('webgl'));
  } catch {
    return false;
  }
}

/**
 * Formats an ISO date (YYYY-MM-DD) as "14 Mar 2026" without timezone drift.
 */
function FormatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[m - 1]} ${y}`;
}

/**
 * Fills the caption overlay with the real totals from the data.
 */
function WriteCaption(calendar: ContributionCalendar): void {
  const stats = document.getElementById('stats');
  if (!stats) return;
  stats.textContent =
    `${calendar.total.toLocaleString('en-NZ')} CONTRIBUTIONS · ${calendar.activeDays} ACTIVE DAYS · ` +
    `${FormatDate(calendar.from).toUpperCase()} → ${FormatDate(calendar.to).toUpperCase()}`;
}

/**
 * Shows the static fallback (pre-rendered image) when WebGL or the data is unavailable.
 */
function ShowFallback(reason: string): void {
  document.body.classList.add('fallback');
  // The still is only requested when it's actually needed.
  const still = document.querySelector<HTMLImageElement>('#fallback img');
  if (still?.dataset.src) still.src = still.dataset.src;
  const note = document.getElementById('fallback-note');
  if (note) note.textContent = reason;
}

/**
 * Wires pointer tracking and the hover readout for the interactive page.
 */
function RunInteractive(scene: TopologyScene, canvas: HTMLCanvasElement, reducedMotion: boolean): void {
  const tip = document.getElementById('tip')!;
  let pointerInside = false;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('pointermove', (event) => {
    const rect = canvas.getBoundingClientRect();
    lastX = event.clientX - rect.left;
    lastY = event.clientY - rect.top;
    scene.SetPointer((lastX / rect.width) * 2 - 1, -(lastY / rect.height) * 2 + 1);
    pointerInside = true;
  });
  canvas.addEventListener('pointerleave', () => {
    pointerInside = false;
    scene.SetPointer(0, 0);
    tip.hidden = true;
  });

  const start = performance.now();
  let frame = 0;

  /**
   * Per-frame loop: render, then refresh the hover readout while the pointer is over the canvas.
   */
  const Tick = () => {
    const time = reducedMotion ? 0 : (performance.now() - start) / 1000;
    scene.RenderAt(time);
    if (pointerInside) {
      const cell = scene.Pick();
      if (cell) {
        const noun = cell.count === 1 ? 'contribution' : 'contributions';
        tip.textContent = `${FormatDate(cell.date)} · ${cell.count} ${noun}`;
        // Flip to the left of the cursor near the right edge so the readout never clips.
        const flip = lastX + 14 + tip.offsetWidth > canvas.clientWidth - 8;
        const tipX = flip ? lastX - 14 - tip.offsetWidth : lastX + 14;
        tip.style.transform = `translate(${tipX}px, ${lastY - 28}px)`;
        tip.hidden = false;
      } else {
        tip.hidden = true;
      }
    }
    frame = requestAnimationFrame(Tick);
  };
  Tick();

  // Pause when hidden; free the GPU when the page goes away.
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frame);
    if (!document.hidden) Tick();
  });
  addEventListener('pagehide', () => {
    cancelAnimationFrame(frame);
    scene.Dispose();
  });
}

/**
 * Entry point: load data, build the scene, then start the chosen mode.
 */
async function Main(): Promise<void> {
  const canvas = document.getElementById('terrain') as HTMLCanvasElement;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches && !exportMode;
  if (exportMode) document.body.classList.add('export');

  if (!HasWebGL()) {
    ShowFallback('WebGL is unavailable in this browser, so this is a pre-rendered frame.');
    return;
  }

  let calendar: ContributionCalendar;
  try {
    calendar = await LoadCalendar(`${import.meta.env.BASE_URL}contributions.json`);
  } catch (error) {
    ShowFallback(`${(error as Error).message}. Showing the last rendered frame.`);
    return;
  }
  WriteCaption(calendar);

  const field = BuildHeightfield(calendar);
  const width = canvas.clientWidth || innerWidth;
  const pixelRatio = exportMode ? 1 : Math.min(devicePixelRatio, width < 700 ? 1.5 : 2);
  const scene = new TopologyScene(canvas, field, {
    detail: ChooseDetail(width),
    pixelRatio,
    motion: reducedMotion ? 0 : 1,
    loopSeconds,
    preserveDrawingBuffer: exportMode,
  });

  const ResizeToCanvas = () => scene.Resize(canvas.clientWidth, canvas.clientHeight);
  ResizeToCanvas();
  new ResizeObserver(ResizeToCanvas).observe(canvas);

  if (exportMode) {
    await document.fonts.ready;
    window.Topology = {
      Ready: Promise.resolve({
        points: scene.PointCount,
        total: calendar.total,
        activeDays: calendar.activeDays,
        from: calendar.from,
        to: calendar.to,
        source: calendar.source,
      }),
      RenderAt: (time: number) => scene.RenderAt(time),
    };
    scene.RenderAt(0);
    document.body.dataset.ready = 'true';
    return;
  }
  RunInteractive(scene, canvas, reducedMotion);
}

Main();
