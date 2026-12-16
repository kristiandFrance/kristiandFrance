/**
 * Builds the GPU geometry for the terrain from a heightfield: the main point cloud,
 * the day nodes, contour lines, ridge links between active days, and floating dust.
 * All randomness is seeded, so the browser view and the README export are identical.
 */
import * as THREE from 'three';
import type { Heightfield } from './heightfield';

export interface TerrainLayout {
  /** World units per week (x) and per weekday (z). */
  cellX: number;
  cellZ: number;
  /** World height of a normalised elevation of 1. */
  heightScale: number;
  /** Margin rows of empty baseline beyond the first and last weekday. */
  marginZ: number;
}

export interface TerrainDetail {
  /** Candidate points per grid unit along each axis before acceptance. */
  pointResolution: number;
  /** Multiplier on acceptance probability (lower on small screens). */
  density: number;
  /** Contour samples per grid unit; 0 disables contours. */
  contourResolution: number;
  dustCount: number;
}

export interface TerrainGeometry {
  points: THREE.BufferGeometry;
  nodes: THREE.BufferGeometry;
  contours: THREE.BufferGeometry | null;
  links: THREE.BufferGeometry;
  dust: THREE.BufferGeometry;
  pick: THREE.BufferGeometry;
  occluder: THREE.BufferGeometry;
  bounds: THREE.Box3;
  ToWorld(gx: number, gz: number): THREE.Vector3;
  ToGrid(world: THREE.Vector3): { gx: number; gz: number };
}

export const defaultLayout: TerrainLayout = { cellX: 1.25, cellZ: 2.1, heightScale: 4.4, marginZ: 6 };

/**
 * Small, fast seeded PRNG (mulberry32) so every build scatters points identically.
 */
export function CreateRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Creates every terrain layer for the given heightfield, layout and level of detail.
 */
export function BuildTerrain(field: Heightfield, layout: TerrainLayout, detail: TerrainDetail): TerrainGeometry {
  const { cellX, cellZ, heightScale, marginZ } = layout;
  const marginX = field.margin;
  const offsetX = field.weeks / 2;
  const offsetZ = field.days / 2;

  /**
   * Converts grid coordinates to a world position on the surface.
   */
  const ToWorld = (gx: number, gz: number): THREE.Vector3 =>
    new THREE.Vector3((gx - offsetX) * cellX, field.Sample(gx, gz) * heightScale, (gz - offsetZ) * cellZ);

  /**
   * Converts a world position back to grid coordinates (ignores height).
   */
  const ToGrid = (world: THREE.Vector3) => ({ gx: world.x / cellX + offsetX, gz: world.z / cellZ + offsetZ });

  /**
   * Surface normal at a grid point from central differences, in world space.
   */
  const NormalAt = (gx: number, gz: number, out: THREE.Vector3): THREE.Vector3 => {
    const e = 0.08;
    const hx = (field.Sample(gx + e, gz) - field.Sample(gx - e, gz)) * heightScale / (2 * e * cellX);
    const hz = (field.Sample(gx, gz + e) - field.Sample(gx, gz - e)) * heightScale / (2 * e * cellZ);
    return out.set(-hx, 1, -hz).normalize();
  };

  /**
   * Convexity at a grid point (negative Laplacian), high on ridges and peaks, low in valleys.
   */
  const RidgeAt = (gx: number, gz: number): number => {
    const e = 0.35;
    const c = field.Sample(gx, gz);
    const lap = field.Sample(gx + e, gz) + field.Sample(gx - e, gz) + field.Sample(gx, gz + e) + field.Sample(gx, gz - e) - 4 * c;
    return Math.min(Math.max(-lap * 3.2, 0), 1);
  };

  /**
   * 0 inside the calendar, rising to 1 at the far edge of the margin (used to fade the field out).
   */
  const EdgeAt = (gx: number, gz: number): number => {
    const ox = Math.max(-gx, gx - field.weeks, 0) / marginX;
    const oz = Math.max(-gz, gz - field.days, 0) / marginZ;
    return Math.min(Math.sqrt(ox * ox + oz * oz), 1);
  };

  const DayIndexAt = (gx: number, gz: number): number => {
    const cell = field.CellAt(gx, gz);
    return cell ? cell.index : -1;
  };

  // ---- main point cloud: stratified jitter, accepted by region and slope
  const random = CreateRandom(0x6b6466);
  const normal = new THREE.Vector3();
  const positions: number[] = [];
  const normals: number[] = [];
  const heights: number[] = [];
  const ridges: number[] = [];
  const rands: number[] = [];
  const dayIds: number[] = [];
  const edges: number[] = [];
  const res = detail.pointResolution;
  const minX = -marginX;
  const maxX = field.weeks + marginX;
  const minZ = -marginZ;
  const maxZ = field.days + marginZ;
  const stepsX = Math.ceil((maxX - minX) * res);
  const stepsZ = Math.ceil((maxZ - minZ) * res);

  for (let ix = 0; ix < stepsX; ix++) {
    for (let iz = 0; iz < stepsZ; iz++) {
      // Mostly-regular rows with light jitter read as a scan lattice rather than random noise.
      const gx = minX + (ix + 0.5 + (random() - 0.5) * 0.7) / res;
      const gz = minZ + (iz + 0.5 + (random() - 0.5) * 0.35) / res;
      const edge = EdgeAt(gx, gz);
      const h = field.Sample(gx, gz);
      NormalAt(gx, gz, normal);
      const slope = 1 - normal.y;
      // Dense on the calendar and on slopes (crisp silhouettes), thinning out across the margin.
      let accept = edge === 0 ? 0.62 : 0.5 * (1 - edge) * (1 - edge);
      accept += Math.min(slope * 2.2, 0.38) + h * 0.25;
      if (random() > accept * detail.density) continue;
      const world = ToWorld(gx, gz);
      positions.push(world.x, world.y, world.z);
      normals.push(normal.x, normal.y, normal.z);
      heights.push(h);
      ridges.push(RidgeAt(gx, gz));
      rands.push(random());
      dayIds.push(DayIndexAt(gx, gz));
      edges.push(edge);
    }
  }

  const points = new THREE.BufferGeometry();
  points.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  points.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  points.setAttribute('aHeight', new THREE.Float32BufferAttribute(heights, 1));
  points.setAttribute('aRidge', new THREE.Float32BufferAttribute(ridges, 1));
  points.setAttribute('aRand', new THREE.Float32BufferAttribute(rands, 1));
  points.setAttribute('aDay', new THREE.Float32BufferAttribute(dayIds, 1));
  points.setAttribute('aEdge', new THREE.Float32BufferAttribute(edges, 1));

  // ---- day nodes: one marker on top of every calendar day (the readable data lattice)
  const nodePos: number[] = [];
  const nodeNormal: number[] = [];
  const nodeHeight: number[] = [];
  const nodeRidge: number[] = [];
  const nodeRand: number[] = [];
  const nodeDay: number[] = [];
  const nodeEdge: number[] = [];
  for (const cell of field.cells) {
    const gx = cell.week + 0.5;
    const gz = cell.weekday + 0.5;
    const world = ToWorld(gx, gz);
    NormalAt(gx, gz, normal);
    nodePos.push(world.x, world.y + 0.04, world.z);
    nodeNormal.push(normal.x, normal.y, normal.z);
    nodeHeight.push(field.Sample(gx, gz));
    nodeRidge.push(cell.value > 0 ? 1 : 0);
    nodeRand.push(random());
    nodeDay.push(cell.index);
    nodeEdge.push(0);
  }
  const nodes = new THREE.BufferGeometry();
  nodes.setAttribute('position', new THREE.Float32BufferAttribute(nodePos, 3));
  nodes.setAttribute('normal', new THREE.Float32BufferAttribute(nodeNormal, 3));
  nodes.setAttribute('aHeight', new THREE.Float32BufferAttribute(nodeHeight, 1));
  nodes.setAttribute('aRidge', new THREE.Float32BufferAttribute(nodeRidge, 1));
  nodes.setAttribute('aRand', new THREE.Float32BufferAttribute(nodeRand, 1));
  nodes.setAttribute('aDay', new THREE.Float32BufferAttribute(nodeDay, 1));
  nodes.setAttribute('aEdge', new THREE.Float32BufferAttribute(nodeEdge, 1));

  // ---- links: surface-following segments between neighbouring active days (ridge highlights)
  const linkPos: number[] = [];
  const linkHeight: number[] = [];
  const linkSteps = 8;
  const active = (w: number, d: number) => {
    if (w < 0 || w >= field.weeks || d < 0 || d >= field.days) return false;
    return field.values[w * field.days + d] > 0;
  };
  for (const cell of field.cells) {
    if (cell.value <= 0) continue;
    const neighbours: Array<[number, number]> = [
      [cell.week + 1, cell.weekday],
      [cell.week, cell.weekday + 1],
    ];
    for (const [w, d] of neighbours) {
      if (!active(w, d)) continue;
      for (let s = 0; s < linkSteps; s++) {
        for (const t of [s / linkSteps, (s + 1) / linkSteps]) {
          const gx = cell.week + 0.5 + (w - cell.week) * t;
          const gz = cell.weekday + 0.5 + (d - cell.weekday) * t;
          const world = ToWorld(gx, gz);
          linkPos.push(world.x, world.y + 0.03, world.z);
          linkHeight.push(field.Sample(gx, gz));
        }
      }
    }
  }
  const links = new THREE.BufferGeometry();
  links.setAttribute('position', new THREE.Float32BufferAttribute(linkPos, 3));
  links.setAttribute('aHeight', new THREE.Float32BufferAttribute(linkHeight, 1));

  // ---- contours: marching squares over the calendar at fixed elevations
  let contours: THREE.BufferGeometry | null = null;
  if (detail.contourResolution > 0) {
    contours = BuildContours(field, ToWorld, detail.contourResolution, [0.1, 0.22, 0.36, 0.5, 0.64, 0.78, 0.9]);
  }

  // ---- dust: sparse motes suspended above the field
  const dustPos: number[] = [];
  const dustRand: number[] = [];
  for (let i = 0; i < detail.dustCount; i++) {
    const gx = minX + random() * (maxX - minX);
    const gz = minZ + random() * (maxZ - minZ);
    const world = ToWorld(gx, gz);
    dustPos.push(world.x, world.y + 0.6 + random() * heightScale * 1.4, world.z);
    dustRand.push(random());
  }
  const dust = new THREE.BufferGeometry();
  dust.setAttribute('position', new THREE.Float32BufferAttribute(dustPos, 3));
  dust.setAttribute('aRand', new THREE.Float32BufferAttribute(dustRand, 1));

  // ---- pick mesh: a coarse invisible surface over the calendar only, for hover raycasts
  const pickPerUnit = 3;
  const pw = field.weeks * pickPerUnit;
  const pd = field.days * pickPerUnit;
  const pickPos: number[] = [];
  const pickIndex: number[] = [];
  for (let ix = 0; ix <= pw; ix++) {
    for (let iz = 0; iz <= pd; iz++) {
      const world = ToWorld(ix / pickPerUnit, iz / pickPerUnit);
      pickPos.push(world.x, world.y, world.z);
    }
  }
  for (let ix = 0; ix < pw; ix++) {
    for (let iz = 0; iz < pd; iz++) {
      const a = ix * (pd + 1) + iz;
      const b = a + pd + 1;
      pickIndex.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const pick = new THREE.BufferGeometry();
  pick.setAttribute('position', new THREE.Float32BufferAttribute(pickPos, 3));
  pick.setIndex(pickIndex);

  // ---- occluder: depth-only surface over the whole field so hills hide the points behind them
  const occPerUnit = 3;
  const onx = Math.ceil((maxX - minX) * occPerUnit);
  const onz = Math.ceil((maxZ - minZ) * occPerUnit);
  const occPos: number[] = [];
  const occIndex: number[] = [];
  for (let ix = 0; ix <= onx; ix++) {
    for (let iz = 0; iz <= onz; iz++) {
      const world = ToWorld(minX + ix / occPerUnit, minZ + iz / occPerUnit);
      occPos.push(world.x, world.y, world.z);
    }
  }
  for (let ix = 0; ix < onx; ix++) {
    for (let iz = 0; iz < onz; iz++) {
      const a = ix * (onz + 1) + iz;
      const b = a + onz + 1;
      occIndex.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const occluder = new THREE.BufferGeometry();
  occluder.setAttribute('position', new THREE.Float32BufferAttribute(occPos, 3));
  occluder.setIndex(occIndex);

  points.computeBoundingBox();
  const bounds = points.boundingBox!.clone();
  return { points, nodes, contours, links, dust, pick, occluder, bounds, ToWorld, ToGrid };
}

/**
 * Traces iso-lines of the heightfield with marching squares and returns them as line segments.
 * Each segment vertex carries its level so the shader can colour lines by elevation.
 */
function BuildContours(
  field: Heightfield,
  ToWorld: (gx: number, gz: number) => THREE.Vector3,
  perUnit: number,
  levels: number[],
): THREE.BufferGeometry {
  const pad = 1.5;
  const x0 = -pad;
  const z0 = -pad;
  const nx = Math.ceil((field.weeks + pad * 2) * perUnit);
  const nz = Math.ceil((field.days + pad * 2) * perUnit);
  const grid = new Float32Array((nx + 1) * (nz + 1));
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= nz; j++) {
      grid[i * (nz + 1) + j] = field.Sample(x0 + i / perUnit, z0 + j / perUnit);
    }
  }
  const positions: number[] = [];
  const heights: number[] = [];

  /**
   * Interpolates where the level crosses the edge between two grid samples.
   */
  const Lerp = (a: number, b: number, level: number) => (a === b ? 0.5 : (level - a) / (b - a));

  for (const level of levels) {
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        const v0 = grid[i * (nz + 1) + j];
        const v1 = grid[(i + 1) * (nz + 1) + j];
        const v2 = grid[(i + 1) * (nz + 1) + j + 1];
        const v3 = grid[i * (nz + 1) + j + 1];
        const mask = (v0 > level ? 1 : 0) | (v1 > level ? 2 : 0) | (v2 > level ? 4 : 0) | (v3 > level ? 8 : 0);
        if (mask === 0 || mask === 15) continue;
        // Crossing points on the four cell edges (bottom, right, top, left), in grid space.
        const gx = x0 + i / perUnit;
        const gz = z0 + j / perUnit;
        const s = 1 / perUnit;
        const edgePoint = [
          [gx + Lerp(v0, v1, level) * s, gz],
          [gx + s, gz + Lerp(v1, v2, level) * s],
          [gx + Lerp(v3, v2, level) * s, gz + s],
          [gx, gz + Lerp(v0, v3, level) * s],
        ];
        const segmentsForMask: Record<number, number[][]> = {
          1: [[3, 0]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]], 5: [[3, 0], [1, 2]], 6: [[0, 2]], 7: [[3, 2]],
          8: [[2, 3]], 9: [[2, 0]], 10: [[0, 1], [2, 3]], 11: [[2, 1]], 12: [[1, 3]], 13: [[1, 0]], 14: [[0, 3]],
        };
        for (const [a, b] of segmentsForMask[mask]) {
          for (const e of [a, b]) {
            const world = ToWorld(edgePoint[e][0], edgePoint[e][1]);
            positions.push(world.x, world.y + 0.02, world.z);
            heights.push(level);
          }
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aHeight', new THREE.Float32BufferAttribute(heights, 1));
  return geometry;
}
