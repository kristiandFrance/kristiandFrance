/**
 * The Three.js scene: renderer, camera path, materials and per-frame update.
 * Used unchanged by the interactive page and by the headless README export,
 * which drives it frame by frame through RenderAt().
 */
import * as THREE from 'three';
import type { Heightfield, DayCell } from './heightfield';
import { BuildTerrain, defaultLayout, type TerrainDetail, type TerrainGeometry } from './terrain';
import {
  pointVertex, pointFragment, lineVertex, lineFragment, dustVertex, dustFragment, skyVertex, skyFragment,
} from './shaders';

export interface SceneOptions {
  detail: TerrainDetail;
  pixelRatio: number;
  /** 0 freezes all motion (reduced-motion users), 1 is normal. */
  motion: number;
  /** Seconds for one full camera sway; exports use whole multiples so the loop is seamless. */
  loopSeconds: number;
  preserveDrawingBuffer?: boolean;
}

/** Camera framing, tuned for a wide cinematic aspect. */
const cameraRig = {
  fov: 28,
  distance: 47,
  elevation: THREE.MathUtils.degToRad(13),
  azimuth: THREE.MathUtils.degToRad(32),
  sway: THREE.MathUtils.degToRad(7),
  target: new THREE.Vector3(8, 1.4, -2),
};

export class TopologyScene {
  public readonly Renderer: THREE.WebGLRenderer;
  public readonly Camera: THREE.PerspectiveCamera;
  public readonly Field: Heightfield;

  private readonly _scene = new THREE.Scene();
  private readonly _terrain: TerrainGeometry;
  private readonly _materials: THREE.Material[] = [];
  private readonly _uniforms: Record<string, THREE.IUniform>;
  private readonly _pickMesh: THREE.Mesh;
  private readonly _raycaster = new THREE.Raycaster();
  private readonly _options: SceneOptions;
  private _pointer = new THREE.Vector2(0, 0);
  private _parallax = new THREE.Vector2(0, 0);
  private _hoverDay = -1;
  private _narrow = 0;
  private _portrait = 0;
  private readonly _target = new THREE.Vector3();
  private readonly _portraitTarget = new THREE.Vector3(4, 0.5, 0);

  /**
   * Builds the renderer, terrain layers and materials onto the given canvas.
   */
  constructor(canvas: HTMLCanvasElement, field: Heightfield, options: SceneOptions) {
    this.Field = field;
    this._options = options;
    this.Renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    this.Renderer.setPixelRatio(options.pixelRatio);
    this.Renderer.setClearColor(0x090909, 1);

    this.Camera = new THREE.PerspectiveCamera(cameraRig.fov, 1, 1, 400);
    this._terrain = BuildTerrain(field, defaultLayout, options.detail);

    // Uniforms shared by every terrain material, so one update drives all layers.
    this._uniforms = {
      uTime: { value: 0 },
      uLoop: { value: options.loopSeconds },
      uMotion: { value: options.motion },
      uLightDir: { value: new THREE.Vector3(-0.35, 0.42, -1).normalize() },
      uFogColor: { value: new THREE.Color(0x1d0f09) },
      uFogNear: { value: 40 },
      uFogFar: { value: 110 },
      uPixelRatio: { value: options.pixelRatio },
      uSize: { value: 0.2 },
      uHoverDay: { value: -1 },
      uHoverPoint: { value: new THREE.Vector3() },
      uHoverTime: { value: -100 },
      uIsNode: { value: 0 },
      uStrength: { value: 0.2 },
      uHorizon: { value: 0.62 },
    };

    this.AddSky();
    this.AddOccluder();
    this.AddPoints(this._terrain.points, 0);
    this.AddPoints(this._terrain.nodes, 1);
    if (this._terrain.contours) this.AddLines(this._terrain.contours, 0.16);
    this.AddLines(this._terrain.links, 0.32);
    this.AddDust();

    this._pickMesh = new THREE.Mesh(this._terrain.pick, new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }));
    this._materials.push(this._pickMesh.material as THREE.Material);
    this._scene.add(this._pickMesh);
  }

  /**
   * Full-screen gradient behind everything: near-black with a low amber haze at the horizon.
   */
  private AddSky(): void {
    const material = new THREE.ShaderMaterial({
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      uniforms: { uHorizon: this._uniforms.uHorizon },
      depthWrite: false,
      depthTest: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    quad.frustumCulled = false;
    quad.renderOrder = -10;
    this._materials.push(material);
    this._scene.add(quad);
  }

  /**
   * Invisible surface that writes depth only, so near hills hide the points behind them
   * (otherwise additive points would make the terrain look transparent).
   */
  private AddOccluder(): void {
    const material = new THREE.MeshBasicMaterial({
      colorWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 4,
    });
    const mesh = new THREE.Mesh(this._terrain.occluder, material);
    mesh.position.y = -0.08;
    mesh.renderOrder = -5;
    this._materials.push(material);
    this._scene.add(mesh);
  }

  /**
   * Adds a point layer with the terrain shader; isNode switches to the larger day markers.
   */
  private AddPoints(geometry: THREE.BufferGeometry, isNode: number): void {
    const material = new THREE.ShaderMaterial({
      vertexShader: pointVertex,
      fragmentShader: pointFragment,
      uniforms: { ...this._uniforms, uIsNode: { value: isNode } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    this._materials.push(material);
    this._scene.add(points);
  }

  /**
   * Adds a fine line layer (contours or ridge links) at the given strength.
   */
  private AddLines(geometry: THREE.BufferGeometry, strength: number): void {
    const material = new THREE.ShaderMaterial({
      vertexShader: lineVertex,
      fragmentShader: lineFragment,
      uniforms: { ...this._uniforms, uStrength: { value: strength } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const lines = new THREE.LineSegments(geometry, material);
    lines.frustumCulled = false;
    this._materials.push(material);
    this._scene.add(lines);
  }

  /**
   * Adds the sparse floating motes above the terrain.
   */
  private AddDust(): void {
    const material = new THREE.ShaderMaterial({
      vertexShader: dustVertex,
      fragmentShader: dustFragment,
      uniforms: this._uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const dust = new THREE.Points(this._terrain.dust, material);
    dust.frustumCulled = false;
    this._materials.push(material);
    this._scene.add(dust);
  }

  /**
   * Resizes the drawing buffer and camera aspect to the given CSS size.
   */
  public Resize(width: number, height: number): void {
    this.Renderer.setSize(width, height, false);
    this.Camera.aspect = width / height;
    // Narrow screens pull the camera back so the whole year still fits across.
    this._narrow = THREE.MathUtils.clamp((2.85 - this.Camera.aspect) / 1.6, 0, 1);
    // Portrait screens look down the length of the year instead of across it, so it still fits.
    this._portrait = THREE.MathUtils.clamp((1.35 - this.Camera.aspect) / 0.75, 0, 1);
    this.Camera.fov = cameraRig.fov + this._narrow * 12 + this._portrait * 14;
    this.Camera.updateProjectionMatrix();
  }

  /**
   * Sets the pointer in normalised device coordinates (-1..1) for parallax and hover.
   */
  public SetPointer(x: number, y: number): void {
    this._pointer.set(x, y);
  }

  /**
   * Positions the camera for a moment in time: a slow, looping sway plus eased cursor parallax.
   */
  private UpdateCamera(time: number): void {
    const motion = this._options.motion;
    const phase = (time / this._options.loopSeconds) * Math.PI * 2;
    this._parallax.lerp(this._pointer, motion > 0 ? 0.04 : 0);
    const p = this._portrait;
    const azimuth = THREE.MathUtils.lerp(cameraRig.azimuth, THREE.MathUtils.degToRad(80), p) + Math.sin(phase) * cameraRig.sway * motion + this._parallax.x * 0.05 * motion;
    const elevation = THREE.MathUtils.lerp(cameraRig.elevation, THREE.MathUtils.degToRad(17), p) + Math.sin(phase * 2) * 0.012 * motion + this._parallax.y * 0.03 * motion;
    const d = cameraRig.distance * (1 + this._narrow * 0.3 - p * 0.15);
    const target = this._target.copy(cameraRig.target).lerp(this._portraitTarget, p);
    this.Camera.position.set(
      target.x + Math.sin(azimuth) * Math.cos(elevation) * d,
      target.y + Math.sin(elevation) * d,
      target.z + Math.cos(azimuth) * Math.cos(elevation) * d,
    );
    this.Camera.lookAt(target);
  }

  /**
   * Finds the calendar day under the pointer, updates the highlight, and returns it (or null).
   */
  public Pick(): DayCell | null {
    this._raycaster.setFromCamera(this._pointer, this.Camera);
    const hit = this._raycaster.intersectObject(this._pickMesh, false)[0];
    const grid = hit ? this._terrain.ToGrid(hit.point) : null;
    const cell = grid ? this.Field.CellAt(grid.gx, grid.gz) : null;
    const day = cell ? cell.index : -1;
    if (day !== this._hoverDay) {
      this._hoverDay = day;
      this._uniforms.uHoverDay.value = day;
      if (cell && hit) {
        this._uniforms.uHoverPoint.value.copy(hit.point);
        this._uniforms.uHoverTime.value = this._uniforms.uTime.value;
      }
    }
    return cell;
  }

  /**
   * Renders one frame at the given time in seconds (deterministic for a given time).
   */
  public RenderAt(time: number): void {
    this._uniforms.uTime.value = time;
    this.UpdateCamera(time);
    this.Renderer.render(this._scene, this.Camera);
  }

  /** Number of points in the main cloud (for the caption and diagnostics). */
  public get PointCount(): number {
    return this._terrain.points.getAttribute('position').count;
  }

  /**
   * Frees every GPU resource this scene created.
   */
  public Dispose(): void {
    const t = this._terrain;
    for (const geometry of [t.points, t.nodes, t.contours, t.links, t.dust, t.pick, t.occluder]) geometry?.dispose();
    for (const material of this._materials) material.dispose();
    this.Renderer.dispose();
  }
}
