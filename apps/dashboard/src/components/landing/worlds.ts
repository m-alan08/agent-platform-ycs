/**
 * The three dots of our icon, drawn large: each AI as a world of its own, engraved in its colour. Close
 * to flat they are the faces beside messages, and at the end the dots in the bubble. One fragment
 * shader, no library.
 */

/** Centre and radius in CSS pixels. `flat`: 0 engraved, 1 a plain disc. */
export interface World {
  x: number;
  y: number;
  r: number;
  flat: number;
  /** Where its tail is, from its centre: a dot that goes fast is drawn out like a drop. */
  tail?: readonly [number, number];
}
export interface Picture {
  worlds: World[];
  /** Where the light comes from, each from -1 to 1. */
  light: readonly [number, number];
  /** How far they have turned. */
  turn: number;
  /** The bubble that everything is in: centre and half its width. Before it is seen it is everywhere. */
  bubble: { x: number; y: number; a: number } | null;
}

const VERTEX = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size;
uniform float dpr;
uniform vec4 worlds[3];
uniform vec2 tails[3];
uniform vec3 colours[3];
uniform vec2 light;
uniform float turn;
uniform vec4 bubble;
out vec4 colour;
const float PI = 3.14159265;
const float PHI = 1.61803399;

// The nearest of n points that lie evenly on a sphere (Keinert and others, "Spherical Fibonacci Mapping").
float nearest(vec3 p, float n) {
  float phi = min(atan(p.y, p.x), PI);
  float k = max(2., floor(log(n * PI * sqrt(5.) * (1. - p.z * p.z)) / log(PHI + 1.)));
  float f = pow(PHI, k) / sqrt(5.);
  vec2 F = vec2(round(f), round(f * PHI));
  vec2 ka = 2. * F / n;
  vec2 kb = 2. * PI * (fract((F + 1.) * PHI) - (PHI - 1.));
  mat2 inv = mat2(ka.y, -ka.x, kb.y, -kb.x) / (ka.y * kb.x - ka.x * kb.y);
  vec2 c = floor(inv * vec2(phi, p.z - 1. + 1. / n));
  float d = 8.;
  for (int s = 0; s < 4; s++) {
    float i = clamp(dot(F, vec2(s % 2, s / 2) + c), 0., n - 1.);
    float a = 2. * PI * fract(i * PHI);
    float z = 1. - (2. * i + 1.) / n;
    vec3 q = vec3(vec2(cos(a), sin(a)) * sqrt(max(0., 1. - z * z)), z);
    d = min(d, distance(q, p));
  }
  return d;
}
vec3 about(vec3 v, vec3 axis, float a) {
  return v * cos(a) + cross(axis, v) * sin(a) + axis * dot(axis, v) * (1. - cos(a));
}
float edge(float d, float w) { return clamp(.5 - d / w, 0., 1.); }

// How much ink there is: more where there is light. Each AI is cut in its own hand.
// The last number fills it until it is a plain disc.
float ink(int i, vec3 n, float lit, float px, float more) {
  float away = 1. / max(n.z, .12);
  if (i == 0) {
    vec3 q = about(n, normalize(vec3(.25, 1., .1)), turn);
    float gap = 3.5 / sqrt(1100.);
    return edge(nearest(q.xzy, 1100.) - gap * (.64 * sqrt(lit) + more), px * away);
  }
  if (i == 1) {
    vec3 q = about(n, normalize(vec3(-.45, 1., .3)), -turn * .8);
    float land = sin(q.x * 3.1 + 1.) * sin(q.y * 2.7 + 2.) * sin(q.z * 3.3) + .5 * sin(q.x * 6. + q.z * 5.) * sin(q.y * 7.);
    float h = (q.y + land * .13) * 17.;
    float w = max(length(vec2(dFdx(h), dFdy(h))), 1e-4);
    float line = abs(fract(h) - .5);
    return clamp(.5 + (lit * .47 + more * .6 - line) / min(w, 1.), 0., 1.) * step(w, 4.);
  }
  vec3 q = about(n, normalize(vec3(.6, 1., -.2)), turn * .9);
  float lat = acos(clamp(q.y, -1., 1.));
  float s = atan(q.z, q.x) / (2. * PI) + lat * 9.5;
  // The angle jumps once around. The slope is taken without that.
  float w = min(length(vec2(dFdx(lat), dFdy(lat))) * 9.5 + .02, 1.);
  return clamp(.5 + (lit * .47 + more * .6 - abs(fract(s) - .5)) / w, 0., 1.);
}

// The outline of the icon, 1 being half its width.
float outline(vec2 p) {
  vec2 r = vec2(1., .853);
  float k = length(p / r);
  float d = k * (k - 1.) / max(length(p / (r * r)), 1e-3);
  vec2 a = vec2(-.35, .80), b = vec2(-.81, .985), c = vec2(-.685, .56);
  vec2 e0 = b - a, e1 = c - b, e2 = a - c, v0 = p - a, v1 = p - b, v2 = p - c;
  vec2 q0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0., 1.);
  vec2 q1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0., 1.);
  vec2 q2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0., 1.);
  float s = sign(e0.x * e2.y - e0.y * e2.x);
  vec2 t = min(min(vec2(dot(q0, q0), s * (v0.x * e0.y - v0.y * e0.x)),
                   vec2(dot(q1, q1), s * (v1.x * e1.y - v1.y * e1.x))),
                   vec2(dot(q2, q2), s * (v2.x * e2.y - v2.y * e2.x)));
  return min(d, -sqrt(t.x) * sign(t.y));
}

// A drop: a circle of 1 and a smaller one, h away, in one skin (after Inigo Quilez, "uneven capsule").
const float END = .42;
float drop(vec2 p, float h) {
  float b = (1. - END) / h;
  float a = sqrt(1. - b * b);
  float k = dot(p, vec2(-b, a));
  if (k < 0.) return length(p) - 1.;
  if (k > a * h) return length(p - vec2(0., h)) - END;
  return dot(p, vec2(a, b)) - 1.;
}

void main() {
  vec2 at = vec2(gl_FragCoord.x, size.y * dpr - gl_FragCoord.y) / dpr;
  float px = 1. / dpr;
  vec3 c = vec3(0.);
  vec3 sun = normalize(vec3(light.x, -light.y, .55));
  for (int i = 0; i < 3; i++) {
    vec4 w = worlds[i];
    vec2 p = (at - w.xy) / w.z;
    float one = px / w.z;
    float rr = dot(p, p);
    vec2 t = tails[i] / w.z;
    float far = length(t);
    if (far > 1. - END) c = mix(c, colours[i], edge(drop(vec2(abs(p.x * t.y - p.y * t.x), dot(p, t)) / far, far), one));
    if (rr > 1.3) continue;
    float disc = edge(sqrt(rr) - 1., one);
    vec3 n = vec3(p.x, -p.y, sqrt(max(1. - rr, 1e-3)));
    float lit = smoothstep(-.12, 1.05, dot(normalize(n), sun));
    float drawn = ink(i, normalize(n), lit, one, w.w);
    c = mix(c, colours[i], disc * mix(drawn, 1., smoothstep(.85, 1., w.w)));
  }
  if (bubble.w > 0.) {
    float d = outline((at - bubble.xy) / bubble.z) * bubble.z;
    c = mix(vec3(1.), c, edge(d, px));
  }
  colour = vec4(c, 1.);
}`;

/** As in the icon. */
export const COLOURS = ['#ff7a45', '#1fc7a6', '#5b8cff'] as const;
const part = (hex: string, i: number) => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;

export interface Painter {
  resize: (width: number, height: number) => void;
  draw: (p: Picture) => void;
}

/** Null where a browser cannot do it: then the page stays as it is without. */
export function painter(canvas: HTMLCanvasElement): Painter | null {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [kind, text] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, 'p');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const u = (name: string) => gl.getUniformLocation(program, name);
  const [size, dpr, worlds, light, turn, bubble] = [
    ...[u('size'), u('dpr'), u('worlds'), u('light'), u('turn'), u('bubble')],
  ];
  const tails = u('tails');
  gl.uniform3fv(
    u('colours'),
    COLOURS.flatMap((c) => [0, 1, 2].map((i) => part(c, i))),
  );
  return {
    resize(width, height) {
      // Three million points at most: more would cost much, and nobody sees it.
      const density = Math.min(
        devicePixelRatio || 1,
        2,
        Math.max(1, Math.sqrt(3e6 / (width * height))),
      );
      canvas.width = Math.round(width * density);
      canvas.height = Math.round(height * density);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(size!, width, canvas.height / density);
      gl.uniform1f(dpr!, density);
    },
    draw(p) {
      gl.uniform4fv(
        worlds!,
        p.worlds.flatMap((w) => [w.x, w.y, Math.max(w.r, 0.5), w.flat]),
      );
      gl.uniform2fv(
        tails,
        p.worlds.flatMap((w) => [...(w.tail ?? [0, 0])]),
      );
      gl.uniform2f(light!, p.light[0], p.light[1]);
      gl.uniform1f(turn!, p.turn);
      gl.uniform4f(bubble!, p.bubble?.x ?? 0, p.bubble?.y ?? 0, p.bubble?.a ?? 1, p.bubble ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
