import * as THREE from 'three';

/** Values every material shares. uHaze is the fog reach: 3300 m near the ground, more from high up so the whole city stays clear. */
export const shared = {
  uHaze: { value: 3300 },
  uPixels: { value: 1 }, // viewport height / (2 tan(fov/2))
  uEye: { value: new THREE.Vector3() }, // main camera, also while the river mirror is drawn
  uNear: { value: 900 }, // detailed trees inside this distance, simple crowns outside
  uMask: { value: null as THREE.Texture | null }, // per tile: r = buildings streamed, g = trees streamed
  uGrid: { value: new THREE.Vector4() }, // first column, first row, tile size
  uOverview: { value: 0 }, // 0 near the ground, 1 at citywide height
};
type Shader = { vertexShader: string; fragmentShader: string };
export const material = (s: Shader, extra: THREE.ShaderMaterialParameters = {}) =>
  new THREE.ShaderMaterial({ side: THREE.DoubleSide, ...s, ...extra, uniforms: { ...shared, ...extra.uniforms } });
/** Max blending: overlapping carriageways and junctions merge without seams. */
export const roadMaterial = () => material(road, {
  depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
});

/** Sky colour and fog are one function, so distance always dissolves into the sky behind it. */
export const ATMOSPHERE = /* glsl */ `
  uniform float uHaze;
  vec3 skyColor(vec3 d) {
    float h = max(d.y, 0.0);
    vec3 c = mix(vec3(0.050, 0.098, 0.245), vec3(0.019, 0.050, 0.170), smoothstep(0.0, 0.24, h));
    c = mix(c, vec3(0.005, 0.012, 0.052), smoothstep(0.10, 0.60, h));
    // Pink anti-twilight band all round, warm afterglow towards the December sunset (WSW).
    c += vec3(0.080, 0.022, 0.048) * exp(-pow((h - 0.075) / 0.075, 2.0));
    float west = max(dot(normalize(d.xz + 1e-5), normalize(vec2(-0.87, 0.5))), 0.0);
    c += vec3(0.85, 0.30, 0.10) * pow(west, 3.0) * exp(-h * 9.0);
    return c;
  }
  vec3 applyFog(vec3 c, vec3 world) {
    vec3 v = world - cameraPosition;
    float dist = length(v);
    float low = mix(1.0, 0.55, smoothstep(0.0, 160.0, world.y));
    float f = 1.0 - exp(-pow(dist / uHaze, 1.55) * low);
    vec3 d = v / dist;
    return mix(c, skyColor(vec3(d.x, max(d.y, 0.0), d.z)) * mix(0.8, 1.0, f), f);
  }
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
`;

const WORLD_VERT = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

export const sky = {
  vertexShader: /* glsl */ `
    varying vec3 vDir;
    void main() {
      vDir = position;
      gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
      gl_Position.z = gl_Position.w * 0.99999;
    }`,
  fragmentShader: /* glsl */ `
    ${ATMOSPHERE}
    varying vec3 vDir;
    void main() {
      vec3 d = normalize(vDir);
      gl_FragColor = vec4(skyColor(d), 1.0);
    }`,
};

export const ground = {
  vertexShader: WORLD_VERT,
  fragmentShader: /* glsl */ `
    ${ATMOSPHERE}
    uniform vec3 uColor;
    uniform float uGrain;
    varying vec3 vWorld;
    void main() {
      float near = exp(-distance(vWorld, cameraPosition) / 900.0);
      float n = noise(vWorld.xz / 38.0) * 0.6 + noise(vWorld.xz / 7.0) * 0.4 * near + 0.2 * (1.0 - near);
      gl_FragColor = vec4(applyFog(uColor * (1.0 + uGrain * (n - 0.5)), vWorld), 1.0);
    }`,
};

export const road = {
  vertexShader: /* glsl */ `
    attribute vec3 aRoad; // across [-1,1], metres along, rank 0 motorway .. 3 local, 4 rail
    attribute vec2 aOffset; // from the centre line to this edge
    uniform float uPixels;
    varying vec3 vRoad;
    varying vec3 vWorld;
    void main() {
      vRoad = aRoad;
      vWorld = position;
      // Never thinner than a pixel or so, or main roads would break up when seen from high above.
      float pixel = distance(position, cameraPosition) / uPixels;
      float least = pixel * (aRoad.z < 0.5 ? 1.0 : aRoad.z < 1.5 ? 0.75 : aRoad.z < 2.5 ? 0.55 : aRoad.z > 3.5 ? 0.6 : 0.35);
      vWorld.xz += aOffset * max(1.0, least / max(length(aOffset), 0.1));
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    ${ATMOSPHERE}
    varying vec3 vRoad;
    varying vec3 vWorld;
    void main() {
      float rank = vRoad.z;
      float glow = rank < 0.5 ? 1.15 : rank < 1.5 ? 1.0 : rank < 2.5 ? 0.62 : 0.34;
      vec3 asphalt = vec3(0.012, 0.018, 0.038);
      vec3 lamp = vec3(0.60, 0.27, 0.085) * glow;
      if (rank > 3.5) { asphalt = vec3(0.02, 0.05, 0.07); lamp = vec3(0.05, 0.16, 0.18); }
      // Pools of street light, averaged out once they are smaller than a pixel.
      float along = vRoad.y / 42.0;
      float pool = 0.5 + 0.5 * cos(along * 6.2831853);
      pool = mix(pool * pool, 0.375, smoothstep(0.15, 0.6, fwidth(along)));
      float across = 1.0 - smoothstep(0.35, 1.0, abs(vRoad.x));
      gl_FragColor = vec4(applyFog(asphalt + lamp * across * (0.13 + 0.62 * pool), vWorld), 1.0);
    }`,
};

export const building = {
  vertexShader: /* glsl */ `
    attribute vec2 aCell;  // window grid coordinates on walls
    attribute vec4 aInfo;  // seed, solid height, kind (0 wall, 1 roof), floodlit
    varying vec2 vCell;
    flat varying vec4 vInfo;
    varying vec3 vNormalW;
    varying vec3 vWorld;
    void main() {
      vCell = aCell; vInfo = vec4(aInfo.x * 0.00148, aInfo.y * 0.1, aInfo.zw); vNormalW = normal; vWorld = position;
      gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    ${ATMOSPHERE}
    varying vec2 vCell;
    flat varying vec4 vInfo;
    varying vec3 vNormalW;
    varying vec3 vWorld;
    void main() {
      float seed = vInfo.x, h = vInfo.y;
      float tall = smoothstep(14.0, 45.0, h);
      vec3 n = normalize(vNormalW);
      vec3 base = mix(vec3(0.030, 0.042, 0.078), vec3(0.058, 0.074, 0.120), hash(vec2(seed, 3.1)));
      float west = max(dot(n, normalize(vec3(-0.87, 0.25, 0.5))), 0.0);
      vec3 light = vec3(0.30, 0.42, 0.80) * (0.55 + 0.75 * max(n.y, 0.0)) + vec3(0.95, 0.42, 0.34) * west * 0.40;
      vec3 c = base * light;

      if (vInfo.z < 0.5) {
        c += vec3(0.075, 0.030, 0.009) * exp(-max(vWorld.y, 0.0) / 6.0); // street light on the lowest floors
        vec2 id = floor(vCell), f = fract(vCell), w = fwidth(vCell);
        float r = hash(id + seed * 17.0);
        float floorLit = step(0.80, hash(vec2(id.y, seed * 5.0))) * tall;
        float share = mix(0.27, 0.36, tall) + 0.35 * floorLit;
        vec2 lo = mix(vec2(0.33, 0.30), vec2(0.14, 0.24), tall), hi = 1.0 - lo * vec2(1.0, 0.75);
        vec2 aa = max(w, 0.02);
        vec2 m = smoothstep(lo - aa, lo + aa, f) * (1.0 - smoothstep(hi - aa, hi + aa, f));
        float sharp = m.x * m.y * step(1.0 - share, r) * (0.45 + 0.9 * hash(id * 1.7 + seed));
        float mean = (hi.x - lo.x) * (hi.y - lo.y) * share * 0.9;
        float blur = smoothstep(0.35, 1.0, max(w.x, w.y));
        float lit = mix(sharp, mean, blur) * step(0.001, vCell.x + vCell.y);
        float tone = mix(hash(id * 2.3 + seed * 3.0), 0.5, blur);
        vec3 warm = mix(vec3(1.0, 0.40, 0.09), vec3(1.0, 0.66, 0.31), tone);
        c += warm * lit * mix(0.90, 1.10, tall) * (1.0 - vInfo.w * 0.5);
        // Lit parapet line.
        float edge = 1.0 - smoothstep(0.0, 0.9, abs(h - vWorld.y));
        c += mix(vec3(0.10, 0.12, 0.19), vec3(0.62, 0.36, 0.15), tall) * edge * 0.55;
      } else {
        c *= 0.85 + 0.4 * hash(vec2(seed, 9.0));
      }
      // The State Capitol is floodlit white.
      if (vInfo.w > 0.5) {
        float columns = vCell.x > 0.0 ? 0.72 + 0.28 * smoothstep(0.2, 0.5, abs(fract(vCell.x * 1.5) - 0.5) * 2.0) : 1.0;
        float facing = 0.42 + 0.58 * max(dot(n, normalize(vec3(-0.85, 0.15, 0.5))), 0.0);
        float rise = 0.70 + 0.45 * smoothstep(12.0, 50.0, vWorld.y);
        c += vec3(0.80, 0.62, 0.40) * (vInfo.z < 0.5 ? 0.62 * columns * facing * rise : 0.085);
      }
      // MSAA can extrapolate varyings past a silhouette; never let one sample feed the bloom.
      gl_FragColor = vec4(applyFog(clamp(c, 0.0, 3.0), vWorld), 1.0);
    }`,
};

/** Every building as one turned box: the middle distance (a tile at a time) and the overview (large and tall ones only). */
export const massing = {
  vertexShader: /* glsl */ `
    attribute vec4 aBox;  // x, z, sides
    attribute vec4 aForm; // turn, height, seed, floodlit
    #ifdef OVERVIEW
    attribute vec2 aTile;
    uniform sampler2D uMask;
    uniform vec4 uGrid;
    #endif
    varying vec2 vCell;
    flat varying vec4 vInfo;
    varying vec3 vNormalW;
    varying vec3 vWorld;
    void main() {
      float c = cos(aForm.x), s = sin(aForm.x), h = aForm.y;
      vec2 p = position.xz * aBox.zw;
      vWorld = vec3(aBox.x + p.x * c + p.y * s, position.y * h, aBox.y - p.x * s + p.y * c);
      vNormalW = vec3(normal.x * c + normal.z * s, normal.y, -normal.x * s + normal.z * c);
      float len = abs(normal.x) > 0.5 ? aBox.w : aBox.z;
      float across = floor(len / (h > 20.0 ? 3.4 : 4.2));
      vCell = across > 0.5 && normal.y < 0.5 ? 1.0 + uv * vec2(across, max(1.0, floor(h / 3.4 + 0.5))) : vec2(0.0);
      vInfo = vec4(aForm.z * 0.00148, h, step(0.5, normal.y), aForm.w);
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      #ifdef OVERVIEW
      if (texelFetch(uMask, ivec2(aTile - uGrid.xy), 0).r > 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      #endif
    }`,
  fragmentShader: building.fragmentShader,
};

/** Overview only: one soft dot a 75 m cell, for the glow of houses or the shade of tree crowns. Hidden once the tile itself is there. */
export const dots = {
  vertexShader: /* glsl */ `
    attribute vec2 aDot; // amount, share of evergreens
    uniform sampler2D uMask;
    uniform vec4 uGrid;
    uniform float uPixels;
    uniform float uTrees;
    varying vec2 vDot;
    varying vec3 vWorld;
    void main() {
      vDot = aDot; vWorld = position;
      vec4 e = viewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * e;
      gl_PointSize = clamp((uTrees > 0.5 ? 120.0 : 150.0) * uPixels / -e.z, 1.5, 64.0);
      vec2 tile = floor(vec2(position.x, -position.z) / uGrid.z) - uGrid.xy;
      vec4 m = texelFetch(uMask, ivec2(tile), 0);
      if ((uTrees > 0.5 ? m.g : m.r) > 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    ${ATMOSPHERE}
    uniform float uTrees;
    varying vec2 vDot;
    varying vec3 vWorld;
    void main() {
      // Seen closer up the dots would read as objects, so they dim and only tint the ground.
      float gain = mix(0.22, 1.0, smoothstep(5000.0, 22000.0, distance(vWorld, cameraPosition)));
      float soft = pow(max(1.0 - 2.0 * length(gl_PointCoord - 0.5), 0.0), 0.8);
      if (uTrees > 0.5) {
        vec3 c = mix(vec3(0.150, 0.150, 0.110), vec3(0.060, 0.170, 0.110), vDot.y);
        gl_FragColor = vec4(applyFog(c, vWorld), soft * (1.0 - exp(-vDot.x / 5.0)) * 0.70 * gain * exp(-pow(distance(vWorld, cameraPosition) / uHaze, 1.55)));
      } else {
        vec3 c = mix(vec3(0.400, 0.205, 0.085), vec3(0.260, 0.190, 0.150), hash(floor(vWorld.xz / 75.0)));
        gl_FragColor = vec4(c * 0.62 * gain * soft * (1.0 - exp(-vDot.x / 9.0)) * exp(-pow(distance(vWorld, cameraPosition) / uHaze, 1.55)), 1.0);
      }
    }`,
};

/** City limits, a thin line with a halo. It fades out on the way down to the streets. */
export const limits = {
  vertexShader: /* glsl */ `
    attribute vec3 aRoad;
    attribute vec2 aOffset;
    uniform float uPixels;
    varying float vAcross;
    varying vec3 vWorld;
    void main() {
      vAcross = aRoad.x;
      vWorld = position;
      vWorld.xz += normalize(aOffset + 1e-6) * max(14.0, 5.0 * distance(position, cameraPosition) / uPixels);
      gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform float uOverview;
    varying float vAcross;
    void main() {
      float d = abs(vAcross);
      float g = 0.30 * (1.0 - smoothstep(0.08, 0.24, d)) + 0.07 * pow(max(1.0 - d, 0.0), 2.0);
      gl_FragColor = vec4(vec3(0.42, 0.66, 1.0) * g * uOverview, 1.0);
    }`,
};

/** How leaves and bark take the light. Shared by the detailed trees and the simple crowns, so the switch between them does not show. */
const TREE_LIGHT = /* glsl */ `
  vec3 treeLight(vec3 base, vec3 n, vec3 v, float lamp, float up, float rise, float leafy) {
    float west = max(dot(n, normalize(vec3(-0.87, 0.25, 0.5))), 0.0);
    vec3 light = vec3(0.52, 0.59, 0.84) * (0.62 + 0.80 * (0.5 + 0.5 * n.y)) + vec3(1.05, 0.52, 0.38) * west * 0.62;
    vec3 c = base * light * 1.22;
    // Street lamps stand 8 m up: warm on the trunk and the lower crown, gone by the top of a tall tree.
    float pool = lamp * exp(-abs(up - 6.0) / 5.5);
    c += (base + 0.014) * vec3(1.0, 0.56, 0.24) * (1.7 * pool + 0.34 * exp(-max(up, 0.0) / 7.0));
    // Soft uplight from below and a cool rim from the sky.
    c += (base + 0.010) * vec3(1.0, 0.62, 0.30) * 0.42 * exp(-max(rise, 0.0) * 2.4) * (0.6 + 0.4 * max(-n.y, 0.0));
    c += (0.35 * base + 0.012) * vec3(0.55, 0.72, 1.10) * pow(max(1.0 - abs(dot(n, v)), 0.0), 2.5) * leafy;
    // MSAA can extrapolate varyings past a silhouette; never let one sample feed the bloom.
    return clamp(c, 0.0, 1.5);
  }
`;

/** Simple crowns for the middle distance: one low ball or cone and a stem. Hidden inside uNear, where the detailed tree stands. */
export const crown = {
  vertexShader: /* glsl */ `
    attribute vec4 aTree;  // x, ground y, z, height
    attribute vec4 aLook;  // width, archetype, lamp, random
    uniform vec4 uForm[10]; // crown centre, half height, taper, cover
    uniform vec3 uTint[10];
    uniform vec3 uEye;
    uniform float uNear;
    varying vec4 vTint;
    varying vec4 vLight; // lamp, random, rise, leafy
    varying vec3 vN;
    varying vec3 vWorld;
    void main() {
      int k = int(aLook.y + 0.5);
      vec4 f = uForm[k];
      float stem = step(1.5, position.y);
      vec3 p = position, n = normal;
      if (stem > 0.5) { p.y -= 2.0; p *= vec3(0.06, f.x, 0.06); }
      else {
        float wide = mix(1.0, 0.5 - 0.5 * p.y, f.z);
        p = vec3(p.x * wide * 0.5, f.x + p.y * f.y, p.z * wide * 0.5);
        n = normalize(vec3(normal.x, normal.y * aLook.x / (2.0 * f.y * aTree.w) + f.z * 0.4, normal.z));
      }
      float a = aLook.w * 6.283, c = cos(a), s = sin(a);
      p.xz = mat2(c, -s, s, c) * p.xz;
      vWorld = aTree.xyz + p * vec3(aLook.x, aTree.w, aLook.x);
      vN = vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
      vTint = vec4(uTint[k], stem > 0.5 ? 1.0 : f.w);
      vLight = vec4(aLook.z, aLook.w, p.y, 1.0 - stem);
      gl_Position = distance(aTree.xyz, uEye) < uNear ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    ${ATMOSPHERE}
    ${TREE_LIGHT}
    varying vec4 vTint;
    varying vec4 vLight;
    varying vec3 vN;
    varying vec3 vWorld;
    void main() {
      vec3 n = normalize(vN + vec3(0.0, 1e-4, 0.0)), v = normalize(cameraPosition - vWorld);
      vec3 base = vTint.rgb * (0.80 + 0.40 * vLight.y);
      float facing = abs(dot(n, v));
      float alpha = vTint.a > 0.99 ? 1.0 : vTint.a * smoothstep(0.05, 0.8, facing) + 0.24 * (hash(gl_FragCoord.xy) - 0.5);
      gl_FragColor = vec4(applyFog(treeLight(base, n, v, vLight.x, vWorld.y, vLight.z, vLight.w), vWorld), clamp(alpha, 0.0, 1.0));
    }`,
};

/** Trees: aPart 0 bark, 1 foliage, 2 bare twigs. Twig shells use alpha to coverage, so no sorting is needed. */
export const tree = {
  vertexShader: /* glsl */ `
    attribute float aPart;
    attribute vec2 aLight; // street lamp exposure, per-tree random value
    varying float vPart;
    varying vec2 vLight;
    varying vec3 vN;
    varying vec3 vWorld;
    varying float vRise;
    void main() {
      mat3 m = mat3(instanceMatrix);
      vN = m * (normal / vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2])));
      vec4 w = instanceMatrix * vec4(position, 1.0);
      vPart = aPart; vLight = aLight; vWorld = w.xyz; vRise = position.y;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */ `
    ${ATMOSPHERE}
    ${TREE_LIGHT}
    uniform vec3 uBark;
    uniform vec3 uLeaf;
    uniform float uTwigs;
    varying float vPart;
    varying vec2 vLight;
    varying vec3 vN;
    varying vec3 vWorld;
    varying float vRise;
    void main() {
      vec3 toEye = cameraPosition - vWorld;
      float dist = length(toEye);
      vec3 v = toEye / dist;
      vec3 n = normalize(vN + vec3(0.0, 1e-4, 0.0));
      if (vPart < 0.5 && dot(n, v) < 0.0) n = -n;
      float near = exp(-dist / 260.0);
      float leafy = step(0.5, vPart);
      // Mottling in metres; it fades to its mean before it can shimmer.
      float grain = mix(0.5, noise(vWorld.xz * 1.7 + vWorld.y * vec2(1.1, -1.4)), near);
      vec3 base = mix(uBark, uLeaf, leafy) * (0.80 + 0.40 * vLight.y) * (0.55 + 0.90 * grain);

      vec3 c = treeLight(base, n, v, vLight.x, vWorld.y, vRise, leafy);

      float alpha = 1.0;
      if (vPart > 1.5) {
        // Looking through a ball of twigs: densest in the middle, dissolving at the outline.
        float facing = abs(dot(n, v));
        float ragged = noise(vec2(vWorld.x + vWorld.z, vWorld.y) * 0.9 + vLight.y * 40.0);
        alpha = uTwigs * smoothstep(0.12, 0.95, facing + 0.35 * (ragged - 0.5)) * mix(1.0, 0.2 + 1.6 * grain, near);
        // Right beside a tree the shell would be a cloud of specks, so only the limbs are left.
        alpha *= smoothstep(12.0, 75.0, dist);
        // Four samples give only five levels of cover; dithering hides the steps, which would draw a rim.
        alpha = max(0.0, alpha + 0.24 * (hash(gl_FragCoord.xy) - 0.5) * step(0.004, alpha));
      }
      gl_FragColor = vec4(applyFog(c, vWorld), alpha);
    }`,
};

export const edges = {
  vertexShader: /* glsl */ `
    attribute float aTall;
    varying float vTall;
    varying vec3 vWorld;
    void main() {
      vTall = aTall; vWorld = position;
      gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      gl_Position.z -= 0.00002 * gl_Position.w;
    }`,
  fragmentShader: /* glsl */ `
    varying float vTall;
    varying vec3 vWorld;
    void main() {
      float fade = exp(-distance(vWorld, cameraPosition) / mix(420.0, 1100.0, vTall));
      vec3 c = mix(vec3(0.16, 0.22, 0.40), vec3(0.95, 0.60, 0.28), vTall);
      gl_FragColor = vec4(c * fade * 0.55, 1.0);
    }`,
};

export const gold = {
  vertexShader: /* glsl */ `
    varying vec3 vWorld;
    varying vec3 vN;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz; vN = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */ `
    ${ATMOSPHERE}
    varying vec3 vWorld;
    varying vec3 vN;
    void main() {
      float flood = 0.32 + 0.68 * exp(-max(vWorld.y, 0.0) / 26.0) + 0.45 * smoothstep(38.0, 49.0, vWorld.y);
      float side = 0.40 + 0.60 * abs(dot(vN, normalize(vec3(0.35, 0.1, 0.93))));
      vec3 c = vec3(0.78, 0.36, 0.045) * flood * side * step(-0.5, vWorld.y) + vec3(0.02, 0.025, 0.04);
      gl_FragColor = vec4(applyFog(c, vWorld), 1.0);
    }`,
};

/** Passed to three's Reflector, which supplies tDiffuse and textureMatrix. */
export const water = {
  name: 'BlueHourWater',
  uniforms: {
    color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */ `
    ${ATMOSPHERE}
    uniform sampler2D tDiffuse;
    uniform float uTime;
    varying vec4 vUv;
    varying vec3 vWorld;
    void main() {
      vec3 v = cameraPosition - vWorld;
      float dist = length(v);
      vec2 p = vWorld.xz;
      float n1 = noise(p / 9.0 + vec2(uTime * 0.22, uTime * 0.13));
      float n2 = noise(p / 3.1 - vec2(uTime * 0.31, uTime * 0.17));
      float ripple = ((n1 - 0.5) + 0.6 * (n2 - 0.5)) * exp(-dist / 1400.0);
      vec2 uv = vUv.xy / vUv.w + vec2(ripple * 0.010, ripple * 0.030);
      // Vertical smear: lights on moving water stretch towards the viewer.
      vec3 r = vec3(0.0);
      float total = 0.0;
      for (int i = -4; i <= 4; i++) {
        float k = float(i), g = exp(-k * k / 7.0);
        r += min(texture2D(tDiffuse, uv + vec2(0.0, k * 0.0045)).rgb, vec3(2.5)) * g;
        total += g;
      }
      r /= total;
      float fresnel = 0.30 + 0.62 * pow(1.0 - clamp(v.y / dist, 0.0, 1.0), 3.0);
      vec3 c = vec3(0.004, 0.012, 0.034) + r * fresnel * vec3(0.80, 0.90, 1.0) * (0.92 + ripple * 0.5);
      gl_FragColor = vec4(applyFog(c, vWorld), 1.0);
    }`,
};

export const points = {
  vertexShader: /* glsl */ `
    uniform float uPixels;
    uniform float uHaze;
    varying float vGain;
    varying vec3 vWorld;
    void main() {
      vWorld = position;
      vec4 e = viewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * e;
      float s = 2.0 * uPixels / -e.z;
      gl_PointSize = clamp(s, 1.6, 9.0);
      vGain = min(1.0, s * s / 2.56) * exp(e.z / (0.79 * uHaze));
    }`,
  fragmentShader: /* glsl */ `
    varying float vGain;
    varying vec3 vWorld;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      gl_FragColor = vec4(vec3(1.0, 0.58, 0.24) * 1.5 * vGain * pow(max(1.0 - d, 0.0), 1.3), 1.0);
    }`,
};

export const glow = {
  vertexShader: /* glsl */ `
    attribute vec4 aGlow; // rgb, strength
    attribute vec2 aSide; // sprite or ribbon coordinates
    varying vec4 vGlow;
    varying vec2 vSide;
    void main() {
      vGlow = aGlow; vSide = aSide;
      gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform float uGain;
    varying vec4 vGlow;
    varying vec2 vSide;
    void main() {
      float d = min(length(vSide), 1.0);
      float g = pow(1.0 - d, 2.2) + 0.9 * smoothstep(0.30, 0.12, d);
      gl_FragColor = vec4(vGlow.rgb * vGlow.a * g * uGain, 1.0);
    }`,
};

export const finish = {
  uniforms: { tDiffuse: { value: null }, uSeed: { value: 0 } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uSeed;
    varying vec2 vUv;
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      vec2 q = vUv - 0.5;
      c *= 1.0 - 0.42 * smoothstep(0.30, 0.75, length(q * vec2(0.85, 1.0)));
      // Fine grain keeps the sky gradient from banding in 8-bit video.
      c += (hash(gl_FragCoord.xy + uSeed) + hash(gl_FragCoord.yx + uSeed * 1.7) - 1.0) * 0.008;
      gl_FragColor = vec4(c, 1.0);
    }`,
};
