/**
 * GLSL for the contribution terrain. Shared palette and fog live in one chunk so the
 * points, lines and dust all fall off into the same atmosphere.
 *
 * Palette: #090909 near-black, #24130D deep brown, #67351E dark copper,
 *          #D96B35 burnt orange, #FF9A32 amber.
 */

const common = /* glsl */ `
uniform float uTime;
uniform float uMotion;
uniform vec3 uLightDir;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform float uLoop;

// Angular speed of one full loop; every periodic effect uses whole multiples of it so exports wrap seamlessly.
float LoopPhase() { return uTime * 6.2831853 / uLoop; }

const vec3 cBlack  = vec3(0.035, 0.035, 0.035);
const vec3 cBrown  = vec3(0.141, 0.075, 0.051);
const vec3 cCopper = vec3(0.404, 0.208, 0.118);
const vec3 cOrange = vec3(0.851, 0.420, 0.208);
const vec3 cAmber  = vec3(1.000, 0.604, 0.196);

// Elevation ramp: valleys stay near-black, mid slopes copper, only true peaks reach amber.
vec3 Ramp(float h) {
  vec3 c = mix(cBlack, cBrown, smoothstep(0.0, 0.08, h));
  c = mix(c, cCopper, smoothstep(0.06, 0.32, h));
  c = mix(c, cOrange, smoothstep(0.30, 0.72, h));
  c = mix(c, cAmber, smoothstep(0.70, 1.0, h));
  return c;
}

// 0 near the camera, 1 lost in the haze.
float FogFactor(float depth) {
  return smoothstep(uFogNear, uFogFar, depth);
}
`;

export const pointVertex = /* glsl */ `
${common}
uniform float uSize;
uniform float uPixelRatio;
uniform float uHoverDay;
uniform vec3 uHoverPoint;
uniform float uHoverTime;
uniform float uIsNode;

attribute float aHeight;
attribute float aRidge;
attribute float aRand;
attribute float aDay;
attribute float aEdge;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vec4 mv = viewMatrix * world;
  float depth = -mv.z;
  vec3 n = normalize(normal);
  vec3 viewDir = normalize(cameraPosition - world.xyz);

  // Lighting: a low key light from behind the terrain gives glowing rims on the far side of
  // every ridge (as in a backlit scan); a soft fill keeps the front faces readable but dark.
  float key = max(dot(n, normalize(uLightDir)), 0.0);
  float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 2.5);
  float facingLight = clamp(dot(-viewDir, normalize(uLightDir)) * 0.5 + 0.5, 0.0, 1.0);
  float light = 0.75 + 0.95 * key + 1.5 * rim * facingLight * smoothstep(0.02, 0.25, aHeight);

  vec3 base = Ramp(aHeight);
  // Ridges and crests pick up amber; valleys get nothing extra.
  vec3 color = base * light + cAmber * aRidge * smoothstep(0.15, 0.6, aHeight) * 0.45;
  // The empty baseline still reads as a faint copper lattice, not pure black.
  color += cCopper * (0.45 + 0.45 * (1.0 - aEdge)) * (1.0 - smoothstep(0.0, 0.12, aHeight));

  float twinkle = mix(1.0, 0.8 + 0.2 * sin(LoopPhase() * (2.0 + floor(aRand * 4.0)) + aRand * 40.0), uMotion);
  color *= twinkle * (0.75 + 0.5 * aRand);

  // Hover: the day under the cursor lights up, and a faint ring sweeps out from it.
  // Only real days can be hovered (margin points carry aDay = -1, as does "no hover").
  float isHover = (1.0 - step(0.5, abs(aDay - uHoverDay))) * step(0.0, aDay) * step(0.0, uHoverDay);
  float ringT = (uTime - uHoverTime) * 9.0;
  float dist = distance(world.xz, uHoverPoint.xz);
  float ring = (1.0 - smoothstep(0.0, 0.7, abs(dist - ringT))) * (1.0 - smoothstep(0.0, 9.0, ringT));
  ring *= step(0.0, uHoverDay);
  color += cAmber * (isHover * 0.9 + ring * 0.6);

  float fog = FogFactor(depth);
  color = mix(color, uFogColor, fog * 0.85);
  // Darken the closest ground so the lit ridges in the midground carry the image.
  color *= mix(0.45, 1.0, smoothstep(uFogNear * 0.6, uFogNear * 1.25, depth));

  float size = uSize * (0.7 + 0.6 * aRand) * (1.0 + 0.5 * aRidge * aHeight);
  size *= mix(1.0, 2.6, uIsNode) * (1.0 + isHover * 1.2);
  // Gentler than true perspective (depth^0.7) so distant ridges keep visible dots.
  float px = size * uPixelRatio * 95.0 / pow(depth, 0.7);

  // Points smaller than ~1.1px fade instead of shrinking, which avoids crawling aliasing.
  float alpha = (1.0 - aEdge) * (1.0 - fog * 0.55);
  alpha *= mix(1.0, 0.55 + aHeight, uIsNode);
  if (px < 1.1 * uPixelRatio) {
    alpha *= px / (1.1 * uPixelRatio);
    px = 1.1 * uPixelRatio;
  }
  gl_PointSize = px;
  gl_Position = projectionMatrix * mv;
  vColor = color;
  vAlpha = alpha;
}
`;

export const pointFragment = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;

void main() {
  // Soft round particle: bright core, quick falloff, no big halo.
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float core = 1.0 - smoothstep(0.0, 1.0, d);
  gl_FragColor = vec4(vColor * core, vAlpha * core);
}
`;

export const lineVertex = /* glsl */ `
${common}
uniform float uStrength;
attribute float aHeight;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float fog = FogFactor(-mv.z);
  vec3 color = Ramp(0.25 + aHeight * 0.75);
  vColor = mix(color, uFogColor, fog * 0.8);
  vAlpha = uStrength * (0.35 + aHeight * 0.65) * (1.0 - fog * 0.7);
  gl_Position = projectionMatrix * mv;
}
`;

export const lineFragment = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(vColor, vAlpha);
}
`;

export const dustVertex = /* glsl */ `
${common}
uniform float uPixelRatio;
attribute float aRand;
varying float vAlpha;

void main() {
  vec3 p = position;
  // Slow drift on a loop, so exported animations wrap seamlessly.
  float phase = LoopPhase() + aRand * 6.2831;
  p.x += sin(phase) * 0.6 * uMotion;
  p.y += sin(phase * 0.7 + 1.3) * 0.35 * uMotion;
  p.z += cos(phase) * 0.6 * uMotion;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float depth = -mv.z;
  float fog = FogFactor(depth);
  vAlpha = (0.25 + 0.55 * aRand) * (1.0 - fog * 0.6) * (0.6 + 0.4 * sin(phase * 2.0 + aRand * 9.0) * uMotion);
  gl_PointSize = max((1.0 + aRand * 1.6) * uPixelRatio * (90.0 / depth), 1.0);
  gl_Position = projectionMatrix * mv;
}
`;

export const dustFragment = /* glsl */ `
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  gl_FragColor = vec4(vec3(0.851, 0.420, 0.208) * (1.0 - d), vAlpha * (1.0 - d));
}
`;

export const skyVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.9999, 1.0);
}
`;

export const skyFragment = /* glsl */ `
uniform float uHorizon;
varying vec2 vUv;
void main() {
  // Near-black field with a low amber haze along the horizon line, darkest at top and bottom.
  vec3 black = vec3(0.035, 0.035, 0.035);
  vec3 brown = vec3(0.141, 0.075, 0.051);
  vec3 copper = vec3(0.404, 0.208, 0.118);
  float band = exp(-pow((vUv.y - uHorizon) * 4.2, 2.0));
  float side = 1.0 - 0.45 * pow(abs(vUv.x - 0.55) * 1.6, 2.0);
  vec3 c = mix(black, brown, smoothstep(0.0, 1.0, band) * 0.9 * side);
  c = mix(c, copper, pow(band, 4.0) * 0.45 * side);
  // Fade the bottom to pure ground so the foreground separates cleanly.
  c = mix(black * 0.7, c, smoothstep(0.0, 0.35, vUv.y));
  gl_FragColor = vec4(c, 1.0);
}
`;
