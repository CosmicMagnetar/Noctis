/* Anime chibi characters for the 3D office: original, and every part editable.
   Bodies, heads, hair styles and outfits are smooth meshes sculpted by assets/gen/chibi_blend.py
   (Blender, headless) into one rigged kit, ui/office3d/models/chibi.glb. Here a look picks the parts,
   tints them with cel shading, a rim light and ink outlines, and paints the face on: anime eyes
   (gradient iris, highlights, lashes), brows, a mouth for each mood and blush. Hats and extras are
   small meshes on the head bone. Motion is procedural on the bones: walk, sit, type, use a machine,
   think, cheer, slump, sit on the floor; eyes blink and the face follows the mood.

   const kit = await loadChibiKit();
   makeChibi(look, kit) -> { root, look, update(dt), setState(name), setMood(name), dispose() }
   The root stands on y = 0 and faces +z; about 1.5 m tall at size 'normal'. */
import * as THREE from './vendor/three/three.module.js';
import { GLTFLoader } from './vendor/three/GLTFLoader.js';
import * as SkeletonUtils from './vendor/three/SkeletonUtils.js';

export const CHIBI_PARTS = {
  hair: ['short', 'spiky', 'bob', 'long', 'twintails', 'ponytail', 'bun', 'buns', 'braid', 'messy', 'none'],
  dye: ['solid', 'split', 'tips'],
  eyes: ['round', 'gentle', 'sharp', 'sparkle', 'sleepy', 'cat', 'droopy', 'dot', 'bean'],
  eyePair: ['same', 'odd'],
  expression: ['calm', 'cheerful', 'sleepy', 'serious', 'shy'],
  nose: ['dot', 'button', 'line', 'none'],
  brows: ['soft', 'bold', 'thin', 'none'],
  mouth: ['smile', 'cat', 'open', 'small', 'grin', 'pout', 'tiny', 'smirk', 'tongue'],
  top: ['tee', 'hoodie', 'sweater', 'cardigan', 'jacket', 'bomber', 'coat', 'shirt', 'labcoat', 'overalls', 'dress'],
  bottom: ['pants', 'shorts', 'skirt'],
  shoes: ['sneakers', 'boots'],
  pattern: ['none', 'stripes', 'dots', 'cable', 'plaid'],
  hat: ['none', 'beanie', 'cap', 'bucket', 'beret', 'headband', 'crown', 'clips', 'cat-ears', 'headphones', 'cat-phones', 'headset', 'flower', 'ribbon'],
  glasses: ['none', 'round', 'square', 'half', 'sun'],
  extra: ['none', 'scarf', 'plaid-scarf', 'neck-phones', 'necklace', 'star-clip', 'freckles'],
  faceExtra: ['none', 'bandage', 'mask', 'stickers', 'earrings'],
  carry: ['none', 'backpack', 'mug', 'bag', 'laptop'],
  pet: ['none', 'cat', 'bird'],
  size: ['small', 'normal', 'tall'],
};
export const CHIBI_COLORS = ['skin', 'hairColor', 'hairColor2', 'eyeColor', 'eyeColor2', 'topColor', 'innerColor', 'bottomColor', 'shoeColor', 'hatColor', 'glassesColor', 'gearColor', 'petColor'];

export const DEFAULT_CHIBI = {
  hair: 'short', dye: 'solid', eyes: 'round', eyePair: 'same', expression: 'calm', nose: 'dot', brows: 'soft', mouth: 'smile', glasses: 'none', top: 'hoodie', bottom: 'pants', shoes: 'sneakers',
  pattern: 'none', hat: 'none', extra: 'none', faceExtra: 'none', carry: 'none', pet: 'none', size: 'normal', blush: true,
  gearColor: '#e8875c', petColor: '#f0a860',
  skin: '#fdd6bd', hairColor: '#4a7bff', eyeColor: '#3a8bff', topColor: '#263460', bottomColor: '#3a3f4f', shoeColor: '#f3f1ee', hatColor: '#f5c25b', glassesColor: '#3a2a3e',
  hairColor2: '#8fc4ff', eyeColor2: '#e0a030', innerColor: '#f3f1ee',
};

/** Every agent looks different by default. The person's changes (~/.kaizen/looks.json) go on top. */
export const CHIBI_LOOKS = {
  // Shared Noctis silhouettes. Saved office looks still take precedence.
  kai: { hair: 'spiky', hairColor: '#3d302e', eyes: 'sharp', eyeColor: '#d99a46', hat: 'none', innerColor: '#f2dfbb', top: 'coat', topColor: '#242a39', bottom: 'pants', bottomColor: '#2c3142', shoes: 'boots', shoeColor: '#242a39', extra: 'scarf', hatColor: '#c99758', mouth: 'smile', size: 'tall' },
  claude: { hair: 'braid', hairColor: '#e8875c', eyes: 'gentle', eyeColor: '#a8642a', glasses: 'round', glassesColor: '#7a3e26', hat: 'headset', hatColor: '#2b3550', top: 'cardigan', topColor: '#efe3cf', pattern: 'cable', innerColor: '#b5502f', bottom: 'skirt', bottomColor: '#5a3b30', shoes: 'boots', shoeColor: '#5a3b30', mouth: 'cat', expression: 'cheerful' },
  codex: { hair: 'messy', hairColor: '#3c4a66', eyes: 'sharp', eyeColor: '#8fb8ff', glasses: 'square', top: 'coat', topColor: '#2f3f66', innerColor: '#1c1d24', bottom: 'pants', bottomColor: '#23262f', shoes: 'boots', shoeColor: '#23262f', mouth: 'smirk', brows: 'thin', expression: 'serious' },
  gemini: { hair: 'buns', dye: 'split', hairColor: '#5ab8f0', hairColor2: '#aee0ff', eyes: 'sparkle', eyePair: 'odd', eyeColor: '#e0a030', eyeColor2: '#3a8fe8', hat: 'headphones', hatColor: '#2f6fd8', top: 'shirt', topColor: '#f4f6fb', innerColor: '#2a4fb0', bottom: 'skirt', bottomColor: '#2a3a6a', extra: 'necklace', mouth: 'open', expression: 'cheerful' },
  hermes: { hair: 'messy', hairColor: '#9b74f0', eyes: 'sharp', eyeColor: '#b48cff', hat: 'headset', hatColor: '#e0b040', top: 'bomber', topColor: '#4a2a8a', innerColor: '#f3f1ee', bottom: 'pants', bottomColor: '#2a2440', extra: 'star-clip', mouth: 'grin' },
  opencode: { hair: 'messy', hairColor: '#2fbf86', eyes: 'gentle', eyeColor: '#2fbf6a', top: 'hoodie', topColor: '#1a1d1f', innerColor: '#3fdc8a', bottom: 'pants', bottomColor: '#24282a', extra: 'neck-phones', hatColor: '#2a2f33', mouth: 'smile' },
  other: { hair: 'messy', hairColor: '#e8c68a', eyes: 'gentle', eyeColor: '#b08a4a', top: 'sweater', topColor: '#efe6d4', pattern: 'cable', bottom: 'pants', bottomColor: '#4a3f35', extra: 'plaid-scarf', hatColor: '#8a5a3a', mouth: 'smile', expression: 'cheerful' },
  // No portrait yet: looks in the same spirit, each with its own colour.
  aider: { hair: 'ponytail', hairColor: '#e0b23a', dye: 'tips', hairColor2: '#f5e3a0', eyes: 'bean', eyeColor: '#7a9a3a', top: 'overalls', topColor: '#f3efe6', bottomColor: '#3f6db3', hat: 'cap', hatColor: '#e05a3a', shoes: 'boots', shoeColor: '#6b4a2f' },
  goose: { hair: 'bun', hairColor: '#ecebf2', eyes: 'dot', mouth: 'tiny', eyeColor: '#6a7a8a', top: 'sweater', topColor: '#f3a640', pattern: 'stripes', bottom: 'pants', bottomColor: '#4a4f5f', extra: 'scarf', hatColor: '#d6453d' },
  qwen: { hair: 'long', dye: 'tips', hairColor: '#6f5bd8', hairColor2: '#ff9ad5', eyes: 'droopy', eyeColor: '#8b78f0', top: 'jacket', topColor: '#3b2f7a', innerColor: '#f3f1ee', bottom: 'skirt', bottomColor: '#2a2350', hat: 'none', hatColor: '#6f5bd8', brows: 'thin' },
  grok: { hair: 'spiky', hairColor: '#302f35', eyes: 'sharp', eyeColor: '#d59b68', skin: '#d49d7c', top: 'jacket', topColor: '#27282b', faceExtra: 'earrings', mouth: 'smirk' },
  // You: the person using Noctis, walking the office. Change it in Looks.
  you: { hair: 'short', hairColor: '#5a3a2a', eyes: 'round', eyeColor: '#6a4a3a', top: 'tee', topColor: '#ff8a5c', bottom: 'pants', bottomColor: '#34405a', mouth: 'smile', expression: 'cheerful' },
};
const HEX = /^#[0-9a-f]{6}$/i;
/** The look an agent wears: its default, then only the saved values that are still valid parts and colours. */
export function lookFor(char, saved) {
  const out = { ...DEFAULT_CHIBI, ...(CHIBI_LOOKS[char] || CHIBI_LOOKS.other) };
  // Glasses used to be an extra; they are their own part now.
  if (saved?.extra === 'glasses') saved = { ...saved, extra: 'none', glasses: saved.glasses || 'round' };
  for (const [k, v] of Object.entries(saved || {})) {
    if (CHIBI_PARTS[k]?.includes(v) || (CHIBI_COLORS.includes(k) && HEX.test(v)) || (k === 'blush' && typeof v === 'boolean')) out[k] = v;
  }
  return out;
}

// ---------- shading: three-step cel ramp, a soft rim light, outlines ----------

let ramp;
function toonRamp() {
  if (ramp) return ramp;
  const data = new Uint8Array([120, 120, 120, 255, 200, 200, 200, 255, 245, 245, 245, 255, 255, 255, 255, 255]);
  ramp = new THREE.DataTexture(data, 4, 1, THREE.RGBAFormat);
  ramp.minFilter = ramp.magFilter = THREE.NearestFilter;
  ramp.needsUpdate = true;
  return ramp;
}
/** Cel-shaded material with a rim of light on the edges facing away from the camera. */
function toon(color, { rim = 0.35, map = null, vertexColors = false, side = THREE.FrontSide, dye = null } = {}) {
  const m = new THREE.MeshToonMaterial({ color, gradientMap: toonRamp(), map, vertexColors, side });
  // Anime colours stay as picked: film tone mapping (the office uses ACES) would wash them out.
  m.toneMapped = false;
  m.onBeforeCompile = (s) => {
    s.uniforms.rimStrength = { value: rim };
    if (dye) {
      // Two-tone hair: the second colour on the left half (split) or toward the ends (tips), by kit position.
      s.uniforms.dyeColor = { value: new THREE.Color(dye.color) };
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vKitPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKitPos = position;');
      const amt = dye.mode === 'split' ? 'smoothstep(-0.012, 0.012, vKitPos.x)' : 'smoothstep(1.02, 0.72, vKitPos.y)';
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vKitPos;\nuniform vec3 dyeColor;')
        .replace('#include <color_fragment>', `#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, dyeColor, ${amt});`);
    }
    s.fragmentShader = s.fragmentShader
      .replace('void main() {', 'uniform float rimStrength;\nvoid main() {')
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>
        float rimF = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 3.0);
        float litF = 1.0;
        #if NUM_DIR_LIGHTS > 0
          // Anime shading: the side away from the key light is tinted cool rather than greyed,
          // and the rim light only shows on the lit side.
          litF = smoothstep(-0.04, 0.1, dot(normal, directionalLights[0].direction));
          gl_FragColor.rgb *= mix(vec3(0.9, 0.86, 1.0), vec3(1.0), litF);
        #endif
        gl_FragColor.rgb += rimStrength * rimF * mix(0.35, 1.0, litF) * vec3(1.0, 0.97, 0.92);`);
  };
  m.customProgramCacheKey = () => `chibi-rim-${rim}-${dye ? dye.mode : ''}`;
  return m;
}
const flat = (color, extra = {}) => new THREE.MeshBasicMaterial({ color, ...extra });

const shade = (hex, k) => '#' + new THREE.Color(hex).multiplyScalar(k).getHexString();
const tint = (hex, toward, k) => '#' + new THREE.Color(hex).lerp(new THREE.Color(toward), k).getHexString();

// ---------- expressions ----------

/** Resting faces a look can pick: lid (0 open .. 1 shut), lid slant, brow slant and lift, eye size, extra blush. */
const EXPRESSION = {
  calm: { lid: 0, lidTilt: 0, brow: 0, lift: 0, open: 1, blush: 0 },
  cheerful: { lid: 0.05, lidTilt: -0.1, brow: -0.05, lift: 0.5, open: 1.04, blush: 0.15 },
  sleepy: { lid: 0.45, lidTilt: 0.05, brow: 0.12, lift: -0.2, open: 1, blush: 0 },
  serious: { lid: 0.24, lidTilt: -0.22, brow: -0.32, lift: -0.3, open: 0.97, blush: 0 },
  shy: { lid: 0.14, lidTilt: 0.18, brow: 0.32, lift: 0.3, open: 0.96, blush: 0.3 },
};
/** What a mood adds on top. */
const MOOD_FACE = {
  neutral: { lid: 0, lidTilt: 0, brow: 0, lift: 0, open: 1 },
  happy: { lid: 0, lidTilt: 0, brow: -0.05, lift: 0.6, open: 1 },
  sad: { lid: 0.28, lidTilt: 0.32, brow: 0.38, lift: 0.2, open: 0.96 },
  surprised: { lid: -1, lidTilt: 0, brow: -0.05, lift: 1, open: 1.14 },
  focused: { lid: 0.18, lidTilt: -0.18, brow: -0.26, lift: -0.3, open: 1 },
  proud: { lid: 0.16, lidTilt: -0.1, brow: -0.08, lift: 0.5, open: 1 },
  curious: { lid: -0.1, lidTilt: 0.08, brow: 0.1, lift: 0.65, open: 1.07 },
  concerned: { lid: 0.12, lidTilt: 0.28, brow: 0.45, lift: 0.7, open: 1 },
  thinking: { lid: 0.12, lidTilt: 0.06, brow: 0.12, lift: 0.4, open: 1 },
};

// Portrait personalities carry through to the same reactions in the office and the editor.
export const REACTION_LABELS = { type: 'Working', sitFloor: 'Waiting', wave: 'Asking for help', cheer: 'Succeeded', sad: 'Hit an error' };
const REACTION_PROFILES = {
  kai:      { type: 'focused', sitFloor: 'thinking', wave: 'thinking', cheer: 'proud', sad: 'focused' },
  you:      { type: 'thinking', sitFloor: 'neutral', wave: 'happy', cheer: 'happy', sad: 'surprised' },
  claude:   { type: 'thinking', sitFloor: 'neutral', wave: 'concerned', cheer: 'happy', sad: 'concerned' },
  codex:    { type: 'focused', sitFloor: 'focused', wave: 'neutral', cheer: 'proud', sad: 'focused' },
  gemini:   { type: 'curious', sitFloor: 'curious', wave: 'surprised', cheer: 'happy', sad: 'surprised' },
  hermes:   { type: 'focused', sitFloor: 'neutral', wave: 'curious', cheer: 'proud', sad: 'surprised' },
  opencode: { type: 'focused', sitFloor: 'thinking', wave: 'neutral', cheer: 'proud', sad: 'thinking' },
  aider:    { type: 'focused', sitFloor: 'curious', wave: 'happy', cheer: 'happy', sad: 'focused' },
  goose:    { type: 'curious', sitFloor: 'neutral', wave: 'surprised', cheer: 'happy', sad: 'sad' },
  qwen:     { type: 'thinking', sitFloor: 'thinking', wave: 'curious', cheer: 'proud', sad: 'concerned' },
  grok:     { type: 'curious', sitFloor: 'focused', wave: 'curious', cheer: 'proud', sad: 'thinking' },
};
const STATE_MOOD = { cheer: 'happy', hop: 'happy', wave: 'happy', sad: 'sad', type: 'focused', interact: 'focused', think: 'thinking' };

export function reactionMood(char, state, reaction = state) {
  return (Object.hasOwn(REACTION_PROFILES, char) && REACTION_PROFILES[char][reaction]) ||
    (Object.hasOwn(STATE_MOOD, reaction) && STATE_MOOD[reaction]) || 'neutral';
}

// ---------- painted textures: eyes, blush, patterns ----------

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** One anime eye: lashes on top, a gradient iris, a pupil and two highlights. `kind` shapes it. */
function eyeTexture(color, kind, mirror) {
  return canvasTex(128, 160, (g, w, h) => {
    g.save();
    if (mirror) { g.translate(w, 0); g.scale(-1, 1); }
    if (kind === 'dot' || kind === 'bean') {
      // Simple cozy eyes: a dark oval (round dot or tall bean) with one shine.
      const cx = w / 2, cy = h * 0.56, rx = w * (kind === 'dot' ? 0.2 : 0.17), ry = h * (kind === 'dot' ? 0.17 : 0.27);
      g.fillStyle = shade(color, 0.22);
      g.beginPath(); g.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#ffffff';
      g.beginPath(); g.ellipse(cx - rx * 0.3, cy - ry * 0.35, rx * 0.32, ry * 0.26, -0.3, 0, Math.PI * 2); g.fill();
      g.restore();
      return;
    }
    const tall = kind === 'sleepy' ? 0.62 : kind === 'gentle' || kind === 'droopy' ? 0.84 : kind === 'cat' ? 0.9 : 1;
    const cx = w / 2, cy = h * 0.56, rx = w * 0.36, ry = h * 0.36 * tall;
    // The white of the eye.
    g.fillStyle = '#ffffff';
    g.beginPath(); g.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); g.fill();
    // Iris: dark at the top, bright at the bottom.
    const grad = g.createLinearGradient(0, cy - ry, 0, cy + ry);
    grad.addColorStop(0, shade(color, 0.35));
    grad.addColorStop(0.55, color);
    grad.addColorStop(1, tint(color, '#ffffff', 0.55));
    g.fillStyle = grad;
    g.beginPath(); g.ellipse(cx, cy + ry * 0.05, rx * 0.84, ry * 0.9, 0, 0, Math.PI * 2); g.fill();
    // Pupil (a slit for sharp eyes).
    g.fillStyle = shade(color, 0.18);
    g.beginPath(); g.ellipse(cx, cy + ry * 0.08, kind === 'sharp' || kind === 'cat' ? rx * 0.14 : rx * 0.36, ry * 0.46, 0, 0, Math.PI * 2); g.fill();
    // Highlights.
    g.fillStyle = '#ffffff';
    g.beginPath(); g.ellipse(cx - rx * 0.34, cy - ry * 0.3, rx * 0.26, ry * 0.2, -0.4, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(cx + rx * 0.32, cy + ry * 0.38, rx * 0.12, 0, Math.PI * 2); g.fill();
    if (kind === 'sparkle') {
      g.beginPath(); g.arc(cx + rx * 0.28, cy - ry * 0.45, rx * 0.1, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(cx - rx * 0.2, cy + ry * 0.5, rx * 0.07, 0, Math.PI * 2); g.fill();
    }
    // Upper lash line: thick, sweeping out to a flick.
    g.strokeStyle = '#2a1a2e';
    g.lineCap = 'round';
    g.lineWidth = h * 0.07;
    g.beginPath();
    const top = cy - ry * (kind === 'sharp' ? 0.85 : 0.95);
    g.moveTo(cx - rx * 1.05, cy - ry * 0.25);
    const outer = { gentle: 0.25, droopy: 0.55, cat: -0.12 }[kind] ?? 0.05;
    g.quadraticCurveTo(cx - rx * 0.2, top - ry * 0.25, cx + rx * 1.0, top + ry * outer);
    g.stroke();
    g.lineWidth = h * 0.04;
    const flick = kind === 'cat' ? 0.4 : kind === 'droopy' ? -0.1 : 0.12;
    g.beginPath(); g.moveTo(cx + rx * 0.95, top + ry * (outer + 0.05)); g.lineTo(cx + rx * 1.28, top + ry * (outer - flick)); g.stroke();
    // A light lower lash.
    g.lineWidth = h * 0.018;
    g.globalAlpha = 0.6;
    g.beginPath(); g.ellipse(cx, cy + ry * 0.05, rx * 0.8, ry * 0.92, 0, Math.PI * 0.2, Math.PI * 0.8); g.stroke();
    g.restore();
  });
}
/** A closed, happy eye: an upward arc. */
const closedEye = canvasTex(128, 160, (g, w, h) => {
  g.strokeStyle = '#2a1a2e'; g.lineWidth = h * 0.06; g.lineCap = 'round';
  g.beginPath(); g.arc(w / 2, h * 0.68, w * 0.32, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
});
const blushTex = canvasTex(64, 40, (g, w, h) => {
  const r = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
  r.addColorStop(0, 'rgba(255,120,140,0.75)'); r.addColorStop(1, 'rgba(255,120,140,0)');
  g.fillStyle = r; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(230,80,110,0.55)'; g.lineWidth = 2;
  for (const x of [0.3, 0.5, 0.7]) { g.beginPath(); g.moveTo(w * x + 4, h * 0.3); g.lineTo(w * x - 4, h * 0.7); g.stroke(); }
});
function patternTex(kind, color) {
  if (kind === 'none') return null;
  const t = canvasTex(64, 64, (g, w, h) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    g.fillStyle = tint(color, '#ffffff', 0.55);
    if (kind === 'stripes') for (let y = 0; y < h; y += 16) g.fillRect(0, y, w, 7);
    if (kind === 'dots') for (let y = 8; y < h; y += 16) for (let x = (y / 16) % 2 ? 0 : 8; x < w; x += 16) { g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fill(); }
    if (kind === 'cable') {
      // Knit cables: twisted ropes in a darker tone, with purl ridges between.
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
      g.strokeStyle = '#d4d4d4'; g.lineWidth = 3;
      for (const x of [16, 48]) for (let y = -8; y < h + 8; y += 16) { g.beginPath(); g.moveTo(x - 7, y); g.quadraticCurveTo(x + 7, y + 8, x - 7, y + 16); g.stroke(); g.beginPath(); g.moveTo(x + 7, y); g.quadraticCurveTo(x - 7, y + 8, x + 7, y + 16); g.stroke(); }
      g.fillStyle = '#e4e4e4'; for (const x of [0, 32]) g.fillRect(x - 1.5, 0, 3, h);
    }
    if (kind === 'plaid') {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
      g.globalAlpha = 0.45; g.fillStyle = '#b8b8b8';
      for (const o of [0, 32]) { g.fillRect(o, 0, 14, h); g.fillRect(0, o, w, 14); }
      g.globalAlpha = 1; g.fillStyle = '#7a7a7a';
      for (const o of [22, 54]) { g.fillRect(o, 0, 2, h); g.fillRect(0, o, w, 2); }
      g.fillStyle = '#f0d9a0'; for (const o of [8]) { g.fillRect(o, 0, 1.5, h); g.fillRect(0, o, w, 1.5); }
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(kind === 'cable' ? 2 : 3, kind === 'cable' ? 2 : 3);
  return t;
}

// ---------- the kit: smooth bodies, hair and outfits sculpted in Blender (assets/gen/chibi_blend.py) ----------

const SIZE = { small: 0.9, normal: 1, tall: 1.1 };
const R = 0.33;                              // head radius, as in the Blender script
const HEAD_C = new THREE.Vector3(0, 1.2, 0);  // head centre in the kit (metres, y up, facing +z)
const FS = R / 0.27;                         // face decals and hat parts were sized for a 0.27 m head

let kitPromise;
/** Loads the kit once. Resolves to the glTF scene; every character is a clone of it. */
export function loadChibiKit(url = new URL('./office3d/models/chibi.glb', import.meta.url).href) {
  kitPromise ||= new GLTFLoader().loadAsync(url).then((g) => g.scene);
  return kitPromise;
}

/** Ink outline for a skinned mesh: a back-face copy pushed out along the normals before skinning. */
/** Ink hulls push out along normals averaged over every copy of a vertex, so split normals (hems,
    seams, hard edges) never tear the outline into streaks or gaps. */
function inkNormals(geo) {
  if (geo.attributes.inkNormal) return;
  const pos = geo.attributes.position, nor = geo.attributes.normal;
  const sum = new Map(), key = (i) => `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
  for (let i = 0; i < pos.count; i++) {
    const k = key(i), v = sum.get(k) || [0, 0, 0];
    v[0] += nor.getX(i); v[1] += nor.getY(i); v[2] += nor.getZ(i);
    sum.set(k, v);
  }
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = sum.get(key(i)), l = Math.hypot(x, y, z) || 1;
    out.set([x / l, y / l, z / l], i * 3);
  }
  geo.setAttribute('inkNormal', new THREE.BufferAttribute(out, 3));
}
const inkMat = (width, base) => {
  // Lines take a dark tone of the colour they outline (softer than black), never lighter than a deep plum.
  const color = base ? new THREE.Color('#3a2a3e').lerp(new THREE.Color(base).multiplyScalar(0.4), 0.45) : new THREE.Color('#3a2a3e');
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 inkNormal;')
      // Even outlines: grow the push with distance (perspective) so a line keeps about the same width on screen.
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 inkView = modelViewMatrix * vec4(transformed, 1.0);
        float inkScale = (projectionMatrix[2][3] == -1.0 ? -inkView.z : 1.0) / projectionMatrix[1][1];
        transformed += normalize(inkNormal) * ${width.toFixed(4)} * clamp(inkScale / ${INK_REF.toFixed(2)}, 0.6, 2.4);`);
  };
  m.customProgramCacheKey = () => `chibi-ink-${width}`;
  return m;
};
const INK_REF = 1.0; // the camera distance / zoom the widths below were tuned at (the creator's close-up)
const INK = { Body: 0.006, Head: 0.006, Hair: 0.0028, Top: 0.005, Bottom: 0.005, Shoe: 0.005, Extra: 0.005 };

/** Which kit meshes a look shows. */
function meshesFor(look) {
  const on = new Set(['Body', 'Head']);
  if (look.hair !== 'none') on.add('Hair_' + ({ braid: 'long', buns: 'bob' }[look.hair] || look.hair));
  const top = look.top;
  if (top === 'tee' || top === 'dress' || top === 'overalls') on.add('Top_tee'); else on.add('Top_long');
  if (top === 'hoodie') on.add('Extra_hood');
  if (top === 'labcoat' || top === 'coat') on.add('Extra_coat');
  if (top === 'overalls') on.add('Top_vest');
  if (top === 'dress') on.add('Bottom_dress');
  else on.add({ pants: 'Bottom_pants', shorts: 'Bottom_shorts', skirt: 'Bottom_skirt' }[look.bottom] || 'Bottom_pants');
  if (top === 'overalls' && look.bottom === 'skirt') on.add('Bottom_shorts');
  on.add(look.shoes === 'boots' ? 'Shoe_boots' : 'Shoe_sneakers');
  return on;
}

const BONES = ['hips', 'spine', 'chest', 'neck', 'head', 'upper_armL', 'forearmL', 'thighL', 'shinL', 'upper_armR', 'forearmR', 'thighR', 'shinR', 'tailL', 'tailR', 'tailC', 'hairback'];

/** Builds one character. The kit must be loaded first (await loadChibiKit()). */
export function makeChibi(input = {}, kit, char = 'other') {
  if (!kit) throw new Error('makeChibi needs the loaded kit');
  const look = { ...DEFAULT_CHIBI, ...input };
  const root = new THREE.Group();
  const model = cloneSkinned(kit);
  root.add(model);
  const patMap = patternTex(look.pattern, look.topColor);
  const mats = {
    Skin: toon(look.skin, { rim: 0.22 }),  // glows a little from within (below), so faces stay soft, never muddy
    Hair: toon(look.hairColor, { rim: 0.32, side: THREE.DoubleSide, dye: look.dye !== 'solid' ? { mode: look.dye, color: look.hairColor2 } : null }),
    hairA: toon(look.hairColor, { rim: 0.32 }),
    hairB: toon(look.dye === 'solid' ? look.hairColor : look.hairColor2, { rim: 0.32 }),
    inner: toon(look.innerColor, { rim: 0.2, side: THREE.DoubleSide }),
    Top: toon(look.topColor, { map: patMap, side: THREE.DoubleSide }),
    Bottom: toon(look.bottomColor, { side: THREE.DoubleSide }),
    Shoe: toon(look.shoeColor),
    Coat: toon(look.top === 'coat' ? look.topColor : '#f6f7fb', { side: THREE.DoubleSide }),
    hat: toon(look.hatColor),
    Tie: toon(look.hatColor, { rim: 0.2 }),
    get Spikes() { return this.Hair; },
    white: toon('#fbfbff', { rim: 0.2 }),
    dark: flat('#2a1a2e'),
  };
  mats.Skin.emissive = new THREE.Color(look.skin).multiplyScalar(0.28);
  // Faces are lit almost flat, as in anime: no hard shadow line across the cheeks.
  mats.Face = toon(look.skin, { rim: 0.12 });
  mats.Face.emissive = new THREE.Color(look.skin).multiplyScalar(0.55);
  // A dress takes the top colour; overalls take the bottom colour on the bib.
  const on = meshesFor(look);
  const meshes = [];
  model.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const m of meshes) {
    const name = m.name.replace(/_\d+$/, '');
    const owner = on.has(name) ? name : on.has(m.parent?.name) ? m.parent.name : null;
    m.visible = !!owner;
    if (!owner) continue;
    const slot = m.material.name || 'Skin';
    // Spikes would poke through a cap or beanie: the hat squashes them.
    if (slot === 'Spikes' && ['cap', 'beanie', 'bucket', 'beret'].includes(look.hat)) { m.visible = false; continue; }
    m.material = owner === 'Bottom_dress' ? mats.Top : owner === 'Head' ? mats.Face : mats[slot] || mats.Skin;
    m.castShadow = true;
    m.frustumCulled = false;
    inkNormals(m.geometry);
    const ink = m.clone();
    ink.material = inkMat(INK[owner.split('_')[0]] ?? 0.005, '#' + m.material.color.getHexString());
    ink.castShadow = false;
    ink.userData.ink = true;
    m.parent.add(ink);
  }
  // Bones by name (the exporter drops the dots: upper_arm.L becomes upper_armL).
  const bone = {};
  model.traverse((o) => { if (o.isBone) bone[o.name.replace('.', '')] = o; });
  model.updateMatrixWorld(true);
  const rest = {};
  for (const n of BONES) {
    const b = bone[n];
    if (!b) continue;
    rest[n] = { local: b.quaternion.clone(), world: b.getWorldQuaternion(new THREE.Quaternion()), pos: b.position.clone() };
  }

  // Face: painted eyes, brows, mouth and blush, laid on the head surface by casting rays at it.
  const headMesh = meshes.find((m) => m.name.replace(/_\d+$/, '') === 'Head' && !m.userData.ink);
  const face = new THREE.Group();
  root.add(face);
  const ray = new THREE.Raycaster();
  const onFace = (obj, x, y, depth = 0.004) => {
    const dir = new THREE.Vector3(x, y, Math.sqrt(Math.max(0.01, 1 - x * x - y * y))).normalize();
    const from = HEAD_C.clone().addScaledVector(dir, R * 2);
    ray.set(from, dir.clone().negate());
    const hit = headMesh && ray.intersectObject(headMesh, false)[0];
    const p = hit ? hit.point : HEAD_C.clone().addScaledVector(dir, R);
    const n = hit?.face ? hit.face.normal.clone().transformDirection(headMesh.matrixWorld) : dir;
    obj.position.copy(p).addScaledVector(n, depth);
    obj.lookAt(obj.position.clone().add(n));
    obj.scale.multiplyScalar(FS);
    face.add(obj);
    return obj;
  };
  const eyeW = 0.12, eyeH = 0.15;
  const eyes = [-1, 1].map((s) => {
    const open = new THREE.Mesh(new THREE.PlaneGeometry(eyeW, eyeH), new THREE.MeshBasicMaterial({ map: eyeTexture(look.eyePair === 'odd' && s > 0 ? look.eyeColor2 : look.eyeColor, look.eyes, s < 0), transparent: true, depthWrite: false }));
    const shut = new THREE.Mesh(new THREE.PlaneGeometry(eyeW, eyeH), new THREE.MeshBasicMaterial({ map: closedEye, transparent: true, depthWrite: false }));
    shut.visible = false;
    // Upper lid: skin that comes down over the eye for expressions, with a lash line on its edge.
    const lidTop = eyeH * 0.33, lidH = eyeH * 0.72;
    const lidPivot = new THREE.Group(); lidPivot.position.set(0, lidTop, 0.0015);
    const lidGeo = new THREE.PlaneGeometry(eyeW * 1.05, lidH); lidGeo.translate(0, -lidH / 2, 0);
    const lid = new THREE.Mesh(lidGeo, mats.Face); lid.scale.y = 0.001;
    const lash = new THREE.Mesh(new THREE.PlaneGeometry(eyeW * 1.02, eyeH * 0.045), mats.dark); lash.position.z = 0.0005; lash.visible = false;
    lidPivot.add(lid, lash);
    const g = new THREE.Group(); g.add(open, shut, lidPivot);
    onFace(g, s * 0.36, -0.08, 0.006);
    g.rotateZ(s * -0.04);
    return { g, open, shut, lid, lash, lidPivot, lidH, side: s, amt: 0, tilt: 0 };
  });
  const browMat = toon(shade(look.hairColor, 0.6));
  const brows = look.brows === 'none' ? [] : [-1, 1].map((s) => {
    const b = new THREE.Mesh(new THREE.CapsuleGeometry(look.brows === 'bold' ? 0.01 : look.brows === 'thin' ? 0.0038 : 0.0065, look.brows === 'thin' ? 0.05 : 0.045, 4, 8), browMat);
    b.rotation.z = Math.PI / 2 + s * 0.12;
    const g = new THREE.Group(); g.add(b);
    onFace(g, s * 0.36, 0.17, 0.006); // just under the bang tips
    g.userData.side = s;
    return g;
  });
  const mouths = {};
  const arc = (r, t, open = Math.PI) => new THREE.Mesh(new THREE.TorusGeometry(r, t, 6, 20, open), mats.dark);
  mouths.smile = arc(0.022, 0.0045); mouths.smile.rotation.z = Math.PI;
  mouths.cat = new THREE.Group(); for (const s of [-1, 1]) { const a = arc(0.013, 0.004); a.rotation.z = Math.PI; a.position.x = s * 0.013; mouths.cat.add(a); }
  mouths.small = arc(0.012, 0.004); mouths.small.rotation.z = Math.PI;
  mouths.open = new THREE.Group();
  { const m = new THREE.Mesh(new THREE.CircleGeometry(0.026, 24, Math.PI, Math.PI), flat('#8a2d40')); m.scale.y = 1.1; mouths.open.add(m); const tongue = new THREE.Mesh(new THREE.CircleGeometry(0.012, 16), flat('#ff8f9f')); tongue.position.set(0, -0.016, 0.001); mouths.open.add(tongue); }
  mouths.sad = arc(0.02, 0.0045);
  mouths.grin = new THREE.Group();
  { const m = new THREE.Mesh(new THREE.CircleGeometry(0.03, 24, Math.PI, Math.PI), flat('#ffffff')); m.scale.y = 0.75; mouths.grin.add(m); const lip = arc(0.03, 0.0042); lip.rotation.z = Math.PI; lip.scale.y = 0.75; mouths.grin.add(lip); const top = new THREE.Mesh(new THREE.CapsuleGeometry(0.0038, 0.056, 4, 8), mats.dark); top.rotation.z = Math.PI / 2; mouths.grin.add(top); }
  mouths.smirk = arc(0.02, 0.0042, Math.PI * 0.7); mouths.smirk.rotation.z = Math.PI * 1.22; mouths.smirk.position.x = 0.008;
  mouths.tongue = new THREE.Group();
  { const a = arc(0.02, 0.0042); a.rotation.z = Math.PI; mouths.tongue.add(a); const tg = new THREE.Mesh(new THREE.CircleGeometry(0.009, 16, Math.PI, Math.PI), flat('#ff8f9f')); tg.position.set(0.006, -0.02, 0.001); tg.scale.y = 1.3; mouths.tongue.add(tg); }
  mouths.tiny = new THREE.Mesh(new THREE.CircleGeometry(0.009, 16), flat('#8a2d40'));
  mouths.pout = new THREE.Group();
  { const a = arc(0.009, 0.004); a.position.y = -0.004; mouths.pout.add(a); }
  mouths.o = new THREE.Mesh(new THREE.RingGeometry(0.006, 0.012, 16), mats.dark);
  mouths.flat = new THREE.Mesh(new THREE.CapsuleGeometry(0.0035, 0.025, 4, 8), mats.dark); mouths.flat.rotation.z = Math.PI / 2;
  for (const m of Object.values(mouths)) { const g = new THREE.Group(); g.add(m); onFace(g, 0, -0.42, 0.004); m.userData.holder = g; g.visible = false; }
  const showMouth = (k) => { for (const [n, m] of Object.entries(mouths)) m.userData.holder.visible = n === k; };
  const blushes = [];
  if (look.blush || look.expression === 'shy') for (const s of [-1, 1]) {
    const b = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.055), new THREE.MeshBasicMaterial({ map: blushTex, transparent: true, depthWrite: false }));
    onFace(b, s * 0.5, -0.27, 0.006);
    blushes.push(b);
  }
  if (look.extra === 'freckles') for (const s of [-1, 1]) for (const [dx, dy] of [[0, 0], [0.05, 0.03], [0.09, -0.01], [0.04, -0.04]]) {
    onFace(new THREE.Mesh(new THREE.CircleGeometry(0.0045, 8), flat(shade(look.skin, 0.72))), s * (0.42 + dx), -0.2 + dy, 0.004);
  }
  if (look.faceExtra === 'bandage') {
    // A plaster across one cheek: a pale strip with a darker pad.
    const g = new THREE.Group();
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.07, 0.022), flat('#f4dcc4')); g.add(strip);
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(0.022, 0.018), flat('#e2b894')); pad.position.z = 0.0005; g.add(pad);
    for (const dx of [-0.026, 0.026]) for (const dy of [-0.005, 0.005]) { const d = new THREE.Mesh(new THREE.CircleGeometry(0.0018, 6), flat('#d9b08c')); d.position.set(dx, dy, 0.0008); g.add(d); }
    onFace(g, -0.46, -0.22, 0.004); g.rotateZ(0.35);
  }
  if (look.faceExtra === 'stickers') {
    // Two little star stickers on one cheek.
    const star = (r) => { const sh = new THREE.Shape(); for (let i = 0; i < 10; i++) { const a = Math.PI / 2 + (i / 10) * Math.PI * 2, rr = i % 2 ? r * 0.45 : r; i ? sh.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) : sh.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); } return new THREE.ShapeGeometry(sh); };
    onFace(new THREE.Mesh(star(0.016), flat(look.hatColor)), 0.47, -0.2, 0.004);
    onFace(new THREE.Mesh(star(0.01), flat(look.innerColor)), 0.56, -0.12, 0.004);
  }
  const noseMat = toon(shade(look.skin, 0.8));
  if (look.nose === 'dot') onFace(new THREE.Mesh(new THREE.SphereGeometry(0.007, 10, 8), noseMat), 0, -0.27, 0.002);
  if (look.nose === 'button') { const n = new THREE.Mesh(new THREE.SphereGeometry(0.016, 16, 12), toon(shade(look.skin, 0.94), { rim: 0.1 })); n.scale.z = 0.5; onFace(n, 0, -0.27, 0.0); }
  if (look.nose === 'line') { const n = new THREE.Mesh(new THREE.CapsuleGeometry(0.0028, 0.022, 4, 6), toon(shade(look.skin, 0.7))); n.rotation.z = 0.35; onFace(n, 0.02, -0.25, 0.002); }

  /** Glasses: frames on the face in one of four shapes, light lenses with a glint, a bridge and arms back to the ears. */
  function buildGlasses() {
    const kind = look.glasses, frameMat = toon(look.glassesColor, { rim: 0.25 });
    const w = kind === 'round' ? 0.06 : 0.07, h = kind === 'round' ? 0.06 : kind === 'sun' ? 0.05 : 0.052, rr = kind === 'round' ? 0.06 : 0.022;
    const outline = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
      if (kind === 'round') { outline.push(new THREE.Vector3(c * w, sn * h, 0)); continue; }
      // A rounded rectangle traced by angle (superellipse), a little wider at the top.
      const e = 0.35, x = Math.sign(c) * Math.abs(c) ** e * w * (sn > 0 ? 1 : 0.94), y = Math.sign(sn) * Math.abs(sn) ** e * h;
      outline.push(new THREE.Vector3(x, y, 0));
    }
    const thick = (kind === 'half' ? 0.0075 : 0.0055);
    const lensShape = new THREE.Shape(outline.map((p) => new THREE.Vector2(p.x, p.y)));
    const lensMat = new THREE.MeshBasicMaterial({ color: kind === 'sun' ? '#1d1b29' : '#cfe8ff', transparent: true, opacity: kind === 'sun' ? 0.85 : 0.16, depthWrite: false, toneMapped: false });
    const glint = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: kind === 'sun' ? 0.55 : 0.4, depthWrite: false, toneMapped: false });
    const frames = [-1, 1].map((s) => {
      const g = new THREE.Group();
      const ring = kind === 'half' ? outline.filter((p) => p.y > -h * 0.15) : outline;
      g.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ring, kind !== 'half'), 64, thick, 8, kind !== 'half'), frameMat));
      if (kind === 'half') g.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(outline.filter((p) => p.y <= -h * 0.1)), 32, 0.0018, 6), frameMat));
      g.add(new THREE.Mesh(new THREE.ShapeGeometry(lensShape), lensMat));
      const gl = new THREE.Mesh(new THREE.PlaneGeometry(0.012, 0.05), glint); gl.position.set(-w * 0.35, h * 0.25, 0.001); gl.rotation.z = -0.6; g.add(gl);
      onFace(g, s * 0.36, -0.07, 0.04);
      g.updateMatrixWorld(true);
      return { g, s };
    });
    const at = (f, x, y) => new THREE.Vector3(x, y, 0).applyMatrix4(f.g.matrixWorld);
    // Bridge between the inner edges, arched a little.
    const li = at(frames[0], w * 0.98, h * 0.1), ri = at(frames[1], -w * 0.98, h * 0.1);
    const mid = li.clone().lerp(ri, 0.5); mid.y += 0.012; mid.z += 0.006;
    face.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([li, mid, ri]), 16, thick * FS * 0.9, 8), frameMat));
    // Arms from the outer edges back along the head to the ears.
    for (const f of frames) {
      const o = at(f, f.s * w, h * 0.35);
      const ear = HEAD_C.clone().add(new THREE.Vector3(f.s * R * 1.04, -0.01, -0.03));
      const midA = o.clone().lerp(ear, 0.5); midA.x = f.s * Math.max(Math.abs(midA.x), R * 1.03);
      face.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([o, midA, ear]), 16, thick * FS * 0.8, 6), frameMat));
    }
  }

  // Hats and extras, placed around the head centre.
  const top = new THREE.Group();
  top.position.copy(HEAD_C);
  root.add(top);
  const part = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.castShadow = true; return m; };
  const sphere = (r, w = 24, h = 16) => new THREE.SphereGeometry(r, w, h);
  const hatGeo = (cut) => new THREE.SphereGeometry(R * 1.2, 40, 20, 0, Math.PI * 2, 0, Math.PI * cut);
  if (look.hat === 'beanie') { const b = part(hatGeo(0.42), mats.hat); b.rotation.x = -0.25; top.add(b); const rim = part(new THREE.TorusGeometry(R * 1.12, 0.032, 10, 40), toon(shade(look.hatColor, 0.8))); rim.rotation.x = Math.PI / 2 - 0.25; rim.position.set(0, R * 0.36, -0.03); top.add(rim); const p = part(sphere(0.05 * FS), mats.hat); p.position.set(0, R * 1.22, -0.08 * FS); top.add(p); }
  if (look.hat === 'cap') {
    // Six-panel cap: a soft crown with stitched seams, a button on top, a band, and a curved brim in the trim colour.
    const crown = new THREE.Group(); crown.rotation.x = -0.12; top.add(crown);
    crown.add(part(hatGeo(0.36), mats.hat));
    const seam = toon(shade(look.hatColor, 0.78));
    const rr = R * 1.205;
    for (let i = 0; i < 6; i++) {
      const phi = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const pts = Array.from({ length: 12 }, (_, j) => { const th = (j / 11) * Math.PI * 0.36; return new THREE.Vector3(-Math.cos(phi) * Math.sin(th) * rr, Math.cos(th) * rr, Math.sin(phi) * Math.sin(th) * rr); });
      crown.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.0035, 5), seam));
    }
    const btn = part(sphere(0.022, 16, 10), seam); btn.scale.y = 0.6; btn.position.set(0, rr, 0); crown.add(btn);
    const band = part(new THREE.TorusGeometry(R * 1.2 * Math.sin(Math.PI * 0.36) - 0.004, 0.008, 8, 48), seam); band.rotation.x = Math.PI / 2; band.position.y = R * 1.2 * Math.cos(Math.PI * 0.36) - 0.004; crown.add(band);
    const brimGeo = new THREE.CylinderGeometry(0.21 * FS, 0.21 * FS, 0.016, 40, 1, false, -Math.PI / 2, Math.PI);
    const pos = brimGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) { const x = pos.getX(i); pos.setY(i, pos.getY(i) - (x * x) * 2.2); } // curve the brim down at the sides
    brimGeo.computeVertexNormals();
    const v = part(brimGeo, toon(shade(look.hatColor, 0.9), { rim: 0.15 })); v.position.set(0, R * 0.72, R * 0.6); v.rotation.x = 0.22; crown.add(v);
  }
  if (look.hat === 'bucket') {
    // A soft bucket hat: a rounded crown, a stitched band and a brim that flares all round.
    const prof = [[0, 0.2], [0.17, 0.19], [0.25, 0.14], [0.29, 0.06], [0.31, -0.02], [0.33, -0.05], [0.42, -0.1], [0.44, -0.115], [0.43, -0.12], [0.33, -0.075], [0.3, -0.04]].map(([x, y]) => new THREE.Vector2(x * R / 0.27 * 1.0, y * R / 0.27));
    const b = part(new THREE.LatheGeometry(prof, 48), toon(look.hatColor, { side: THREE.DoubleSide })); b.position.y = R * 0.78; b.rotation.x = -0.12; top.add(b);
    const band = part(new THREE.TorusGeometry(0.31 * R / 0.27, 0.014, 8, 48), toon(look.innerColor, { rim: 0.15 })); band.rotation.x = Math.PI / 2 - 0.12; band.position.set(0, R * 0.78 - 0.01, -0.005); top.add(band);
  }
  if (look.hat === 'beret') {
    const b = part(sphere(R * 1.08, 40, 20), mats.hat); b.scale.set(1.05, 0.38, 1.05); b.position.set(R * 0.12, R * 0.9, -R * 0.05); b.rotation.z = -0.22; top.add(b);
    const rim = part(new THREE.TorusGeometry(R * 0.86, 0.02, 8, 40), toon(shade(look.hatColor, 0.82))); rim.rotation.x = Math.PI / 2; rim.rotation.y = 0.22; rim.position.set(R * 0.06, R * 0.78, -R * 0.03); top.add(rim);
    const stem = part(new THREE.CylinderGeometry(0.008, 0.012, 0.035, 8), toon(shade(look.hatColor, 0.7))); stem.position.set(R * 0.2, R * 1.32, -R * 0.05); top.add(stem);
  }
  if (look.hat === 'headband') {
    // A padded band over the crown, ear to ear, with a small bow on one side.
    const rb = R * 1.17;
    const arc = Array.from({ length: 33 }, (_, i) => { const a = -0.15 + (Math.PI + 0.3) * i / 32; return new THREE.Vector3(Math.cos(a) * rb, Math.sin(a) * rb, 0); });
    const hb = part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arc), 64, 0.026, 12), mats.hat); hb.scale.z = 0.6; hb.rotation.x = 0.45; top.add(hb);
    const bow = new THREE.Group(); bow.position.set(-rb * 0.62, rb * 0.72, rb * 0.42); bow.rotation.set(0.45, 0, 0.5); top.add(bow);
    for (const s2 of [-1, 1]) { const l = part(new THREE.ConeGeometry(0.035, 0.07, 12), mats.hat); l.rotation.z = s2 * Math.PI / 2; l.position.x = s2 * 0.035; bow.add(l); }
    bow.add(part(sphere(0.018), toon(shade(look.hatColor, 0.85))));
  }
  if (look.hat === 'crown') {
    // A flower crown: small five-petal flowers and leaves round the hairline.
    const leaf = toon('#5aa86a', { rim: 0.1 }), centre = toon('#fff1a8');
    const petals = [look.hatColor, tint(look.hatColor, '#ffffff', 0.55), look.innerColor];
    const ring = new THREE.Group(); ring.position.y = R * 0.58; ring.rotation.x = -0.2; top.add(ring);
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.PI / 2;
      const p = new THREE.Vector3(Math.cos(a) * R * 0.95, 0, Math.sin(a) * R * 0.95);
      const fl = new THREE.Group(); fl.position.copy(p); fl.lookAt(p.clone().multiplyScalar(2).add(new THREE.Vector3(0, R * 0.6, 0))); fl.scale.setScalar(1.35); ring.add(fl);
      const pm = toon(petals[i % 3], { rim: 0.2 });
      for (let k = 0; k < 5; k++) { const pa = (k / 5) * Math.PI * 2; const pe = part(sphere(0.019, 10, 8), pm); pe.scale.set(1, 1, 0.45); pe.position.set(Math.cos(pa) * 0.02, Math.sin(pa) * 0.02, 0); fl.add(pe); }
      const c = part(sphere(0.011, 8, 6), centre); c.position.z = 0.006; fl.add(c);
      const lf = part(sphere(0.02, 8, 6), leaf); lf.scale.set(1.6, 0.6, 0.4); lf.position.set(0.03, -0.02, -0.004); lf.rotation.z = 0.5; fl.add(lf);
    }
  }
  if (look.hat === 'clips') for (const [x, y, rz] of [[-0.5, 0.42, 0.5], [-0.38, 0.52, 0.5], [0.52, 0.4, -0.45]]) {
    // Bar clips holding the bangs back, with a small bead.
    const dir = new THREE.Vector3(x, y, Math.sqrt(Math.max(0.05, 1 - x * x - y * y))).normalize();
    const cl = part(new THREE.CapsuleGeometry(0.011, 0.07, 4, 10), mats.hat); cl.position.copy(dir).multiplyScalar(R * 1.13); cl.lookAt(cl.position.clone().multiplyScalar(2)); cl.rotateZ(Math.PI / 2 + rz); top.add(cl);
    const bead = part(sphere(0.012, 10, 8), toon(look.innerColor, { rim: 0.3 })); bead.position.copy(dir).multiplyScalar(R * 1.15); top.add(bead);
  }
  if (look.hat === 'cat-ears') for (const s of [-1, 1]) { const e = part(new THREE.ConeGeometry(0.075 * FS, 0.15 * FS, 4), mats.Hair); e.position.set(s * R * 0.62, R * 1.08, -0.03); e.rotation.set(0, Math.PI / 4, -s * 0.3); top.add(e); const inner = part(new THREE.ConeGeometry(0.04 * FS, 0.09 * FS, 4), toon('#ffb3c4')); inner.position.set(s * R * 0.62, R * 1.06, 0.01); inner.rotation.copy(e.rotation); top.add(inner); }
  const phones = ['headphones', 'cat-phones', 'headset'].includes(look.hat);
  if (phones) {
    // A padded band over the hair, sliders, and cups with soft cushions and a light ring on the outside.
    const pad = toon('#2b2b36', { rim: 0.15 }), rb = R * 1.21, f = FS;
    const arcPts = (r, a0, a1, z = 0) => Array.from({ length: 33 }, (_, i) => { const a = a0 + (a1 - a0) * i / 32; return new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, z); });
    top.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arcPts(rb, -0.08, Math.PI + 0.08)), 64, 0.017 * f, 12), mats.hat));
    top.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arcPts(rb - 0.02 * f, Math.PI * 0.28, Math.PI * 0.72)), 32, 0.02 * f, 12), pad));
    const cupGeo = new THREE.LatheGeometry([[0, -0.032], [0.06, -0.032], [0.076, -0.022], [0.082, 0], [0.076, 0.022], [0.05, 0.032], [0, 0.034]].map(([x, y]) => new THREE.Vector2(x * f, y * f)), 32);
    for (const s of [-1, 1]) {
      const cx = s * (rb + 0.01 * f);
      const cup = part(cupGeo, mats.hat); cup.rotation.z = -s * Math.PI / 2; cup.position.set(cx, -0.05 * f, 0); top.add(cup);
      const cushion = part(new THREE.TorusGeometry(0.058 * f, 0.022 * f, 12, 32), pad); cushion.rotation.y = Math.PI / 2; cushion.position.set(cx - s * 0.036 * f, -0.05 * f, 0); top.add(cushion);
      const ring = part(new THREE.TorusGeometry(0.048 * f, 0.006 * f, 8, 32), look.hat === 'headphones' ? toon(tint(look.hatColor, '#ffffff', 0.6)) : toon(look.innerColor, { rim: 0.1 })); ring.rotation.y = Math.PI / 2; ring.position.set(cx + s * 0.034 * f, -0.05 * f, 0); top.add(ring);
      const slider = part(new THREE.CapsuleGeometry(0.01 * f, 0.05 * f, 4, 8), pad); slider.position.set(s * (rb + 0.006 * f), 0.03 * f, 0); top.add(slider);
    }
    if (look.hat === 'cat-phones') for (const s of [-1, 1]) {
      // Cat ears riding the band, lined in the accent colour.
      const ang = Math.PI / 2 - s * 0.62, at = new THREE.Vector3(Math.cos(ang) * rb, Math.sin(ang) * rb, 0);
      const e = part(new THREE.ConeGeometry(0.07 * f, 0.13 * f, 4), mats.hat); e.position.copy(at).multiplyScalar(1.06); e.rotation.set(0, Math.PI / 4, ang - Math.PI / 2); top.add(e);
      const inner = part(new THREE.ConeGeometry(0.038 * f, 0.08 * f, 4), toon(look.innerColor, { rim: 0.1 })); inner.position.copy(e.position).add(new THREE.Vector3(0, -0.006, 0.028 * f)); inner.rotation.copy(e.rotation); top.add(inner);
    }
    if (look.hat === 'headset') {
      // A thin boom mic from the right cup round to the corner of the mouth.
      const cx = -(rb + 0.01 * f);
      const pts = [new THREE.Vector3(cx, -0.07 * f, 0.03 * f), new THREE.Vector3(cx + 0.01, -0.16 * f, 0.14 * f), new THREE.Vector3(-R * 0.45, -R * 0.62, R * 0.78)];
      top.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.006 * f, 6), toon('#2b2b36')));
      const tip = part(new THREE.CapsuleGeometry(0.013 * f, 0.02 * f, 4, 8), toon(look.hatColor)); tip.position.copy(pts[2]); tip.rotation.z = Math.PI / 2; top.add(tip);
    }
  }
  if (look.hat === 'flower') { for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; const p = part(sphere(0.035), mats.hat); p.position.set(R * 0.66 + Math.cos(a) * 0.045, R * 0.8 + Math.sin(a) * 0.045, R * 0.46); top.add(p); } const c = part(sphere(0.025), toon('#fff3a0')); c.position.set(R * 0.66, R * 0.8, R * 0.5); top.add(c); }
  if (look.hat === 'ribbon') for (const s of [-1, 1]) { const loop = part(new THREE.ConeGeometry(0.06 * FS, 0.1 * FS, 16), mats.hat); loop.rotation.z = s * Math.PI / 2; loop.position.set(s * 0.06 * FS, R * 1.12, -0.02); top.add(loop); }
  if (look.glasses !== 'none') buildGlasses();
  // A side braid over the shoulder: woven lobes down a curve, a tie and a tuft; it swings from its top.
  const braid = new THREE.Group();
  if (look.hair === 'braid') {
    braid.position.set(R * 0.66, -R * 0.42, R * 0.8);
    const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.005, -0.15, -0.06), new THREE.Vector3(-0.025, -0.32, -0.1), new THREE.Vector3(-0.05, -0.48, -0.1)]);
    const n = 11, dyeTips = look.dye === 'tips';
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1), p = curve.getPointAt(u), tan = curve.getTangentAt(u);
      const r = 0.05 - u * 0.018;
      const lobe = part(sphere(r, 16, 12), dyeTips && u > 0.55 ? mats.hairB : mats.hairA);
      lobe.scale.set(1.15, 1.45, 0.9);
      lobe.position.copy(p).add(new THREE.Vector3((i % 2 ? 1 : -1) * r * 0.35, 0, 0));
      lobe.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tan.clone().negate());
      lobe.rotateZ((i % 2 ? 1 : -1) * 0.45);
      braid.add(lobe);
    }
    const end = curve.getPointAt(1), tan = curve.getTangentAt(1);
    const tieB = part(new THREE.TorusGeometry(0.026, 0.01, 8, 20), mats.Tie); tieB.position.copy(end).addScaledVector(tan, 0.02); tieB.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), tan); braid.add(tieB);
    const tuft = part(new THREE.ConeGeometry(0.035, 0.1, 12), dyeTips ? mats.hairB : mats.hairA); tuft.position.copy(end).addScaledVector(tan, 0.07); tuft.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), tan.clone().negate()); tuft.rotateX(Math.PI); braid.add(tuft);
    top.add(braid);
  }
  if (look.hair === 'buns') for (const s of [-1, 1]) {
    // Double buns: with split dye each takes its side's colour.
    const b = part(sphere(0.12, 28, 20), s > 0 ? mats.hairB : mats.hairA); b.position.set(s * R * 0.64, R * 1.02, -R * 0.1); b.scale.set(1, 0.92, 1); top.add(b);
    const swirl = part(new THREE.TorusGeometry(0.07, 0.022, 10, 28), s > 0 ? mats.hairB : mats.hairA); swirl.position.copy(b.position).add(new THREE.Vector3(s * 0.04, 0.05, 0)); swirl.rotation.set(Math.PI / 2, 0, s * 0.6); top.add(swirl);
    const tieT = part(new THREE.TorusGeometry(0.085, 0.014, 8, 28), mats.Tie); tieT.position.copy(b.position).add(new THREE.Vector3(-s * 0.04, -0.07, 0)); tieT.rotation.set(Math.PI / 2, 0, s * 0.6); top.add(tieT);
  }
  if (look.extra === 'star-clip') { const st = part(new THREE.OctahedronGeometry(0.035), toon('#ffd84a')); st.position.set(-R * 0.72, R * 0.62, R * 0.6); top.add(st); }
  if (look.faceExtra === 'mask') {
    // A soft face mask over the nose and mouth, with loops to the ears.
    const m = part(new THREE.SphereGeometry(R * 1.035, 40, 16, Math.PI / 2 - 0.82, 1.64, Math.PI * 0.55, Math.PI * 0.2), toon(tint(look.innerColor, '#ffffff', 0.72), { side: THREE.DoubleSide, rim: 0.15 }));
    m.scale.set(1, 1, 1.02); top.add(m);
    const fold = toon(tint(look.innerColor, '#ffffff', 0.5));
    for (const th of [0.6, 0.66, 0.71]) { const f = part(new THREE.TorusGeometry(R * 1.04 * Math.sin(Math.PI * th), 0.0025, 4, 40, 1.5), fold); f.rotation.set(Math.PI / 2, 0, Math.PI / 2 - 0.75); f.position.y = R * 1.04 * Math.cos(Math.PI * th); top.add(f); }
    for (const s2 of [-1, 1]) {
      const pts = [new THREE.Vector3(s2 * R * 0.78, -R * 0.42, R * 0.6), new THREE.Vector3(s2 * R * 1.02, -R * 0.2, R * 0.2), new THREE.Vector3(s2 * R * 1.03, -R * 0.08, -0.02)];
      top.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, 0.004, 5), fold));
    }
  }
  if (look.faceExtra === 'earrings') for (const s2 of [-1, 1]) {
    // Small hoops with a bead, hanging from the ears.
    const gold = toon('#e8c04a', { rim: 0.4 });
    const hoop = part(new THREE.TorusGeometry(0.024, 0.005, 6, 20), gold); hoop.position.set(s2 * R * 0.98, -R * 0.42, 0.02); hoop.rotation.y = Math.PI / 2; top.add(hoop);
    const bead = part(sphere(0.008, 8, 6), toon(look.hatColor, { rim: 0.4 })); bead.position.set(s2 * R * 0.98, -R * 0.42 - 0.024, 0.02); top.add(bead);
  }
  // Face and hat follow the head bone from here on (attach keeps where they are now).
  if (bone.head) { bone.head.attach(face); bone.head.attach(top); }
  if ((look.extra === 'scarf' || look.extra === 'plaid-scarf') && bone.chest) {
    const scMat = look.extra === 'plaid-scarf' ? toon(look.hatColor, { map: patternTex('plaid', look.hatColor) }) : mats.hat;
    const sc = part(new THREE.TorusGeometry(0.075, 0.035, 12, 28), scMat); sc.rotation.x = Math.PI / 2; sc.position.set(0, 0.84, 0.005); root.add(sc);
    // Two tails of different lengths, softly rounded, with a fringe at each end.
    const tails = [[0.05, 0.16, 0.18], [0.0, 0.12, -0.05]].map(([x, len, rz]) => {
      const g = new THREE.Group(); g.position.set(x, 0.82, 0.095); g.rotation.set(0.12, 0, rz);
      const t2 = part(new THREE.CapsuleGeometry(0.026, len, 4, 10), scMat); t2.scale.z = 0.45; t2.position.y = -len / 2 - 0.02; g.add(t2);
      for (let i = 0; i < 4; i++) { const fr = part(new THREE.CylinderGeometry(0.004, 0.003, 0.03, 5), scMat); fr.position.set(-0.018 + i * 0.012, -len - 0.055, 0); g.add(fr); }
      root.add(g); return g;
    });
    bone.chest.attach(sc); for (const t2 of tails) bone.chest.attach(t2);
  }
  if (look.extra === 'neck-phones' && bone.chest) {
    // Headphones resting round the neck: a band behind, cups on the collarbones.
    const add = (m) => { root.add(m); bone.chest.attach(m); };
    const band = part(new THREE.TorusGeometry(0.1, 0.012, 8, 32, Math.PI * 1.1), mats.hat); band.rotation.set(Math.PI / 2, 0, Math.PI * 0.95); band.position.set(0, 0.86, 0.0); add(band);
    for (const s of [-1, 1]) {
      const cup = part(new THREE.CylinderGeometry(0.045, 0.045, 0.03, 24), mats.hat); cup.position.set(s * 0.085, 0.82, 0.07); cup.rotation.set(Math.PI / 2 - 0.5, 0, s * 0.5); add(cup);
      const glow = part(new THREE.TorusGeometry(0.034, 0.005, 6, 24), toon(look.innerColor, { rim: 0.1 })); glow.position.copy(cup.position).add(new THREE.Vector3(0, 0.01, 0.015)); glow.rotation.copy(cup.rotation); glow.rotateX(Math.PI / 2); add(glow);
    }
  }
  if (look.extra === 'necklace' && bone.chest) {
    const gold = toon('#e8c04a', { rim: 0.3 });
    const chain = part(new THREE.TorusGeometry(0.075, 0.0035, 6, 40, Math.PI), gold); chain.rotation.set(Math.PI / 2 + 0.55, 0, Math.PI); chain.position.set(0, 0.83, 0.03); root.add(chain); bone.chest.attach(chain);
    const gem = part(new THREE.OctahedronGeometry(0.018), toon(look.innerColor, { rim: 0.5 })); gem.scale.y = 1.4; gem.position.set(0, 0.765, 0.118); root.add(gem); bone.chest.attach(gem);
  }

  const gear = toon(look.gearColor, { rim: 0.2 }), gearDark = toon(shade(look.gearColor, 0.72)), strap = toon(shade(look.gearColor, 0.55));
  const onBone = (b, m) => { root.add(m); if (b) b.attach(m); return m; };
  if (look.carry === 'backpack') {
    // A rounded backpack with a front pocket, a flap and straps over both shoulders.
    const g = new THREE.Group(); g.position.set(0, 0.66, -0.15);
    const body = part(new THREE.CapsuleGeometry(0.1, 0.08, 6, 16), gear); body.scale.set(1.15, 1, 0.55); g.add(body);
    const flap = part(new THREE.SphereGeometry(0.105, 24, 10, 0, Math.PI * 2, 0, Math.PI * 0.42), gearDark); flap.scale.set(1.12, 0.9, 0.58); flap.position.y = 0.045; g.add(flap);
    const pocket = part(new THREE.CapsuleGeometry(0.05, 0.03, 4, 12), gearDark); pocket.scale.set(1.3, 1, 0.5); pocket.position.set(0, -0.05, -0.05); g.add(pocket);
    const zip = part(new THREE.TorusGeometry(0.01, 0.003, 6, 12), toon('#d9d4c8')); zip.position.set(0.03, -0.02, -0.08); g.add(zip);
    onBone(bone.chest, g);
    for (const s2 of [-1, 1]) {
      const pts = [new THREE.Vector3(s2 * 0.06, 0.74, -0.12), new THREE.Vector3(s2 * 0.1, 0.84, -0.02), new THREE.Vector3(s2 * 0.105, 0.78, 0.09), new THREE.Vector3(s2 * 0.085, 0.62, 0.1)];
      onBone(bone.chest, part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.012, 6), strap));
    }
  }
  if (look.carry === 'bag') {
    // A messenger bag: a strap across the chest and the bag on the hip.
    const pts = [new THREE.Vector3(0.1, 0.83, -0.02), new THREE.Vector3(0.02, 0.74, 0.115), new THREE.Vector3(-0.1, 0.6, 0.11), new THREE.Vector3(-0.15, 0.5, 0.06)];
    onBone(bone.chest, part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.01, 6), strap));
    const g = new THREE.Group(); g.position.set(-0.16, 0.45, 0.03); g.rotation.y = -0.5;
    const body = part(new THREE.BoxGeometry(0.14, 0.11, 0.05, 2, 2, 2), gear); g.add(body);
    const flap = part(new THREE.BoxGeometry(0.145, 0.07, 0.012), gearDark); flap.position.set(0, 0.025, 0.03); g.add(flap);
    const buckle = part(new THREE.BoxGeometry(0.02, 0.016, 0.006), toon('#e8c04a', { rim: 0.4 })); buckle.position.set(0, 0.0, 0.038); g.add(buckle);
    onBone(bone.hips, g);
  }
  if (look.carry === 'mug' && bone.handR) {
    // A coffee mug in the right hand, with a little steam.
    const g = new THREE.Group(); g.position.set(-0.225, 0.42, 0.045);
    g.add(part(new THREE.CylinderGeometry(0.03, 0.027, 0.065, 20), gear));
    const coffee = part(new THREE.CircleGeometry(0.027, 20), toon('#5a3624')); coffee.rotation.x = -Math.PI / 2; coffee.position.y = 0.028; g.add(coffee);
    const handle = part(new THREE.TorusGeometry(0.016, 0.005, 6, 16, Math.PI), gear); handle.position.set(0.03, 0, 0); handle.rotation.z = -Math.PI / 2; g.add(handle);
    onBone(bone.handR, g);
  }
  if (look.carry === 'laptop' && bone.handL) {
    // A closed laptop held in the left hand, with a sticker on the lid.
    const g = new THREE.Group(); g.position.set(0.235, 0.44, 0.03); g.rotation.set(0, Math.PI / 2, 0.08);
    g.add(part(new THREE.BoxGeometry(0.2, 0.14, 0.014), toon('#c9ccd6', { rim: 0.3 })));
    const st = part(new THREE.CircleGeometry(0.018, 16), flat(look.gearColor)); st.position.set(0.02, 0.01, 0.0075); g.add(st);
    onBone(bone.handL, g);
  }
  let pet = null;
  if (look.pet !== 'none') {
    // A small friend on the left shoulder: it breathes, looks about and (the cat) swishes its tail.
    const fur = toon(look.petColor, { rim: 0.3 }), furLight = toon(tint(look.petColor, '#ffffff', 0.55)), ink = flat('#1d1b29');
    const g = new THREE.Group(); g.position.set(0.245, 0.84, -0.03); g.scale.setScalar(1.6);
    const head = new THREE.Group();
    if (look.pet === 'cat') {
      const body = part(sphere(0.045, 18, 14), fur); body.scale.set(1, 0.9, 1.25); g.add(body);
      head.position.set(0, 0.05, 0.035); g.add(head);
      head.add(part(sphere(0.04, 18, 14), fur));
      for (const s2 of [-1, 1]) {
        const ear = part(new THREE.ConeGeometry(0.016, 0.03, 4), fur); ear.position.set(s2 * 0.024, 0.036, -0.004); ear.rotation.z = -s2 * 0.3; head.add(ear);
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.006, 8, 6), ink); eye.position.set(s2 * 0.016, 0.006, 0.036); head.add(eye);
      }
      const muzzle = part(sphere(0.016, 10, 8), furLight); muzzle.scale.set(1.3, 0.8, 0.8); muzzle.position.set(0, -0.012, 0.033); head.add(muzzle);
      const nose = new THREE.Mesh(new THREE.SphereGeometry(0.004, 6, 4), flat('#e88a9a')); nose.position.set(0, -0.004, 0.045); head.add(nose);
      const tail = new THREE.Group(); tail.position.set(0, -0.01, -0.05); g.add(tail);
      tail.add(part(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.02, -0.04, -0.03), new THREE.Vector3(0.03, -0.1, -0.02)]), 12, 0.009, 6), fur));
      g.userData.tail = tail;
    } else {
      const body = part(sphere(0.032, 16, 12), fur); body.scale.set(1, 1.1, 1.2); g.add(body);
      const belly = part(sphere(0.026, 12, 10), furLight); belly.position.set(0, -0.006, 0.014); g.add(belly);
      head.position.set(0, 0.042, 0.012); g.add(head);
      head.add(part(sphere(0.024, 14, 10), fur));
      const beak = part(new THREE.ConeGeometry(0.008, 0.02, 8), toon('#f0b43a')); beak.rotation.x = Math.PI / 2; beak.position.set(0, -0.002, 0.03); head.add(beak);
      for (const s2 of [-1, 1]) {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.0045, 8, 6), ink); eye.position.set(s2 * 0.013, 0.006, 0.019); head.add(eye);
        const wing = part(sphere(0.02, 10, 8), toon(shade(look.petColor, 0.8))); wing.scale.set(0.4, 0.9, 1.3); wing.position.set(s2 * 0.03, 0, -0.004); g.add(wing);
      }
      const tl = part(new THREE.ConeGeometry(0.014, 0.04, 6), toon(shade(look.petColor, 0.8))); tl.position.set(0, -0.01, -0.045); tl.rotation.x = -Math.PI / 2 - 0.5; g.add(tl);
    }
    g.userData.head = head;
    onBone(bone.chest, g);
    pet = g;
  }

  // Finished edges: a ribbed collar on round necks and cuffs on every sleeve, riding the bones.
  {
    const rib = toon(shade(look.topColor, 0.86));
    const J3 = { shoulder: [0.125, 0.785, 0], elbow: [0.185, 0.625, -0.005], wrist: [0.21, 0.495, 0] };
    const ring = (major, minor) => part(new THREE.TorusGeometry(major, minor, 10, 36), rib);
    const along = (a, b, t, sd) => { const A = new THREE.Vector3(J3[a][0] * sd, J3[a][1], J3[a][2]), B = new THREE.Vector3(J3[b][0] * sd, J3[b][1], J3[b][2]); return [A.clone().lerp(B, t), B.sub(A).normalize()]; };
    const long = !['tee', 'dress', 'overalls'].includes(look.top);
    for (const sd of [-1, 1]) {
      const [p, d] = long ? along('elbow', 'wrist', 0.9, sd) : along('shoulder', 'elbow', 0.55, sd);
      const c = ring(long ? 0.059 : 0.068, 0.009);
      c.position.copy(p); c.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d);
      root.add(c);
      const b = bone[(long ? 'forearm' : 'upper_arm') + (sd > 0 ? 'L' : 'R')];
      if (b) b.attach(c);
    }
    if (['coat', 'cardigan'].includes(look.top) && bone.chest) {
      // A rolled turtleneck in the inner colour.
      for (const [y, r] of [[0.85, 0.071], [0.872, 0.066]]) { const t = part(new THREE.TorusGeometry(r, 0.017, 10, 36), mats.inner); t.rotation.x = Math.PI / 2; t.position.set(0, y, 0.004); root.add(t); bone.chest.attach(t); }
    }
    if (['tee', 'sweater', 'dress', 'overalls'].includes(look.top) && bone.chest) {
      const col = ring(0.074, 0.011); col.rotation.x = Math.PI / 2; col.position.set(0, 0.842, 0.004); root.add(col); bone.chest.attach(col);
    }
  }

  // Outfit details on the chest: hoodie strings, lapels, an open front over the inner layer, buttons.
  if (bone.chest && ['hoodie', 'jacket', 'cardigan', 'coat', 'shirt', 'bomber'].includes(look.top)) {
    const add = (m, x, y, z, rz = 0, rx = 0) => { m.position.set(x, y, z); m.rotation.set(rx, 0, rz); root.add(m); bone.chest.attach(m); };
    const open = ['cardigan', 'coat', 'shirt', 'bomber'].includes(look.top);
    // Depth of the top's front surface by height (measured on the kit), so chest details sit on the cloth.
    const ZF = [[0.4, 0.088], [0.5, 0.09], [0.58, 0.097], [0.66, 0.094], [0.74, 0.088], [0.8, 0.076], [0.84, 0.067], [0.9, 0.05]];
    const zf = (y) => { for (let i = 1; i < ZF.length; i++) if (y <= ZF[i][0]) { const [y0, z0] = ZF[i - 1], [y1, z1] = ZF[i]; return z0 + (z1 - z0) * Math.max(0, (y - y0) / (y1 - y0)); } return ZF[ZF.length - 1][1]; };
    const onCloth = (pts, lift = 0.006) => { const g = new THREE.BufferGeometry().setFromPoints(pts.map(([x, y, dz = 0]) => new THREE.Vector3(x, y, zf(y) + lift + dz))); g.computeVertexNormals(); return g; };
    const strip = (a, b, n = 8) => Array.from({ length: n + 1 }, (_, i) => [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
    if (open) {
      // The inner layer showing through a V opening, edged by the top's front bands.
      const deep = look.top === 'cardigan' ? 0.62 : look.top === 'bomber' ? 0.6 : 0.56;
      // A fan of thin triangles from the V's point up to its top edge, each vertex on the cloth.
      const tri = [], L = strip([-0.06, 0.845], [0, deep], 10), Rr = strip([0.06, 0.845], [0, deep], 10);
      for (let i = 0; i < 10; i++) tri.push(L[i], Rr[i], L[i + 1], Rr[i], Rr[i + 1], L[i + 1]);
      add(new THREE.Mesh(onCloth(tri, 0.005), mats.inner), 0, 0, 0);
      const band = toon(look.top === 'cardigan' ? shade(look.topColor, 0.9) : shade(look.topColor, 0.75), { side: THREE.DoubleSide });
      for (const s of [-1, 1]) {
        const inEdge = strip([s * 0.06, 0.845], [0, deep], 10), outEdge = strip([s * 0.085, 0.84], [s * 0.016, deep - 0.025], 10), b = [];
        for (let i = 0; i < 10; i++) b.push(inEdge[i], outEdge[i], inEdge[i + 1], outEdge[i], outEdge[i + 1], inEdge[i + 1]);
        add(new THREE.Mesh(onCloth(b, 0.008), band), 0, 0, 0);
      }
      if (look.top === 'cardigan' || look.top === 'shirt') for (let i = 0; i < 3; i++) { const y = deep - 0.05 - i * 0.065; add(part(new THREE.SphereGeometry(0.009, 10, 8), toon(look.top === 'shirt' ? '#dfe3ee' : '#8a6a4a')), 0, y, zf(y) + 0.008); }
      if (look.top === 'coat' || look.top === 'shirt') for (const s of [-1, 1]) {
        // A pointed collar folded back on each side.
        add(new THREE.Mesh(onCloth([[s * 0.035, 0.865, 0.01], [s * 0.105, 0.835, 0.0], [s * 0.065, 0.755, 0.004]], 0.012), toon(shade(look.topColor, 0.88), { side: THREE.DoubleSide })), 0, 0, 0);
      }
    }
    if (look.top === 'bomber') {
      // Ribbed hem and accent stripes down the sleeves.
      const hem = part(new THREE.TorusGeometry(0.135, 0.016, 8, 36), toon(shade(look.topColor, 0.7))); hem.rotation.x = Math.PI / 2; hem.position.set(0, 0.5, 0.0); hem.scale.set(1, 0.78, 1); root.add(hem); (bone.spine || bone.chest).attach(hem);
      for (const sd of [-1, 1]) {
        const st = part(new THREE.BoxGeometry(0.014, 0.15, 0.014), mats.hat); st.position.set(sd * 0.205, 0.7, 0.03); st.rotation.z = sd * 0.36; root.add(st);
        const b = bone[sd > 0 ? 'upper_armL' : 'upper_armR']; if (b) b.attach(st);
      }
    }
    if (look.top === 'hoodie') {
      const cord = toon(look.innerColor !== DEFAULT_CHIBI.innerColor ? look.innerColor : tint(look.topColor, '#ffffff', 0.75));
      for (const s of [-1, 1]) {
        add(part(new THREE.CapsuleGeometry(0.0045, 0.085, 4, 6), cord), s * 0.03, 0.765, 0.112, s * 0.06, -0.12);
        add(part(new THREE.SphereGeometry(0.009, 8, 6), cord), s * 0.033, 0.712, 0.118);
      }
      // Zip and hem trim in the accent colour, when one is picked.
      if (look.innerColor !== DEFAULT_CHIBI.innerColor) add(new THREE.Mesh(onCloth([...strip([-0.004, 0.72], [-0.004, 0.47], 6)].flatMap((p, i, a) => i < a.length - 1 ? [p, [p[0] + 0.008, p[1]], a[i + 1], [p[0] + 0.008, p[1]], [a[i + 1][0] + 0.008, a[i + 1][1]], a[i + 1]] : []), 0.012), cord), 0, 0, 0);
    } else if (look.top === 'jacket') {
      const lapel = toon(shade(look.topColor, 0.78), { side: THREE.DoubleSide });
      for (const s of [-1, 1]) {
        const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(s * 0.065, 0.11, -0.01), new THREE.Vector3(s * 0.025, 0.12, -0.005)]);
        g.computeVertexNormals();
        add(new THREE.Mesh(g, lapel), s * 0.004, 0.7, 0.122);
      }
      add(part(new THREE.BoxGeometry(0.006, 0.25, 0.006), toon(shade(look.topColor, 0.55))), 0, 0.58, 0.117);
    }
  }

  // Soft shadow under the feet.
  const blob = new THREE.Mesh(new THREE.CircleGeometry(0.28, 24), new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.16, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.01;
  root.add(blob);
  root.scale.setScalar(SIZE[look.size] || 1);

  // ---------- motion: rotate bones about axes of the rest pose (x pitch, z roll, y turn) ----------
  const tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(), inv = new THREE.Quaternion();
  const target = {};
  function pose(n, x = 0, y = 0, z = 0) { target[n] = [x, y, z]; }
  function applyPose(k) {
    for (const n of BONES) {
      const b = bone[n], r = rest[n];
      if (!b) continue;
      const [x, y, z] = target[n] || [0, 0, 0];
      const cur = b.userData.rot || (b.userData.rot = [0, 0, 0]);
      cur[0] += (x - cur[0]) * k; cur[1] += (y - cur[1]) * k; cur[2] += (z - cur[2]) * k;
      // delta in the bone's own frame = restWorld^-1 * R(world axes) * restWorld
      tmpQ.setFromEuler(tmpE.set(cur[0], cur[1], cur[2], 'YXZ'));
      inv.copy(r.world).invert();
      b.quaternion.copy(r.local).multiply(inv.multiply(tmpQ).multiply(r.world));
    }
  }
  let sq = 0;
  let eyesShut = false;
  let state = 'idle', mood = 'neutral', t = Math.random() * 10, blinkIn = 2 + Math.random() * 3, blinking = 0, lift = 0;
  const MOOD_MOUTH = { neutral: look.mouth, happy: 'open', sad: 'sad', surprised: 'o', focused: 'flat', thinking: 'small', proud: 'smirk', curious: 'small', concerned: 'pout' };
  const setMood = (m) => { mood = m; showMouth(MOOD_MOUTH[m] || look.mouth); };
  setMood('neutral');

  // Reduced motion (api.still): poses still change, but nothing sways, bobs, bounces or blinks.
  let still = false;
  // Hair swing: a damped spring per axis, pushed by how the body moves (lags behind, bounces on landing).
  const swing = { x: 0, z: 0, vx: 0, vz: 0 }, lastPos = new THREE.Vector3(), nowPos = new THREE.Vector3(), velLocal = new THREE.Vector3(), rootQ = new THREE.Quaternion();
  let lastLift = 0, havePos = false;
  // Looking at someone: the head turns toward a point (world space) and the eyes dart a little further.
  let lookTarget = null, lookYaw = 0;
  // Talking: the mouth opens and closes in a speech rhythm.
  let talking = false, talkT = 0;
  function update(dt) {
    if (!still) t += dt;
    if (pet) {
      pet.userData.head.rotation.y = Math.sin(t * 0.7) * 0.5;
      pet.userData.head.rotation.x = Math.sin(t * 1.3) * 0.1;
      pet.scale.y = 1.6 * (1 + Math.sin(t * 3) * 0.03);
      if (pet.userData.tail) pet.userData.tail.rotation.z = Math.sin(t * 2.2) * 0.5;
    }
    const k = Math.min(1, dt * 10);
    for (const n of BONES) target[n] = [0, 0, 0];
    let drop = 0, bob = 0, squash = 0;
    const s = Math.sin(t * 9.5);
    const armsDown = (zL = 0.08, zR = 0.08) => { pose('upper_armL', 0, 0, zL); pose('upper_armR', 0, 0, -zR); };
    armsDown();
    switch (state) {
      case 'walk':
        pose('thighL', s * 0.55); pose('thighR', -s * 0.55); pose('shinL', Math.max(0, -s) * 0.7); pose('shinR', Math.max(0, s) * 0.7);
        pose('upper_armL', -s * 0.5, 0, 0.08); pose('upper_armR', s * 0.5, 0, -0.08); pose('forearmL', -0.3); pose('forearmR', -0.3);
        // A springy, bouncy trot: each step lifts the body and it squashes a little on landing.
        { const c = Math.abs(Math.cos(t * 9.5)); bob = c * 0.045; squash = (0.5 - c) * 0.05; }
        pose('spine', 0.08); pose('head', -0.06 + Math.abs(s) * 0.06, 0, s * 0.07); break;
      case 'sleep':
        drop = 0.09;
        bob = Math.sin(t * 1.35) * 0.009;
        pose('thighL', -1.5); pose('thighR', -1.5);
        pose('shinL', 1.5); pose('shinR', 1.5);
        pose('spine', 0.22); pose('head', 0.46, 0, -0.15);
        pose('upper_armL', -0.45, 0, 0.1); pose('upper_armR', -0.45, 0, -0.1);
        pose('forearmL', -0.75); pose('forearmR', -0.75); break;
      case 'sit': case 'type':
        drop = 0.05; pose('thighL', -1.5); pose('thighR', -1.5); pose('shinL', 1.5); pose('shinR', 1.5); pose('spine', 0.06);
        if (state === 'type') { pose('upper_armL', -0.95, 0, 0.1); pose('upper_armR', -0.95, 0, -0.1); pose('forearmL', -0.6 + Math.sin(t * 16) * 0.1); pose('forearmR', -0.6 + Math.sin(t * 16 + 1.6) * 0.1); pose('head', 0.16); }
        else { pose('upper_armL', -0.45, 0, 0.1); pose('upper_armR', -0.45, 0, -0.1); pose('forearmL', -0.9); pose('forearmR', -0.9); pose('head', 0, Math.sin(t * 0.6) * 0.2); }
        break;
      case 'sitFloor':
        drop = 0.37; pose('thighL', -1.45); pose('thighR', -1.45); pose('shinL', 0.25); pose('shinR', 0.25); pose('upper_armL', -0.3, 0, 0.1); pose('upper_armR', -0.3, 0, -0.1); pose('head', 0, Math.sin(t * 0.5) * 0.25, 0.08); break;
      case 'interact':
        pose('upper_armR', -1.25 + Math.sin(t * 6) * 0.15, 0, -0.1); pose('forearmR', -0.35); pose('head', 0.1); break;
      case 'think':
        pose('upper_armR', -1.5, 0, 0.3); pose('forearmR', -2.1); pose('head', -0.1, Math.sin(t * 0.8) * 0.12, 0.15); break;
      case 'cheer': {
        const j = Math.abs(Math.sin(t * 7));
        bob = j * 0.12; squash = (j - 0.5) * 0.06; pose('upper_armL', 0, 0, 2.7 + Math.sin(t * 14) * 0.2); pose('upper_armR', 0, 0, -2.7 - Math.sin(t * 14) * 0.2); pose('head', -0.15);
        pose('thighL', -j * 0.3); pose('thighR', -j * 0.3); pose('shinL', j * 0.6); pose('shinR', j * 0.6); break;
      }
      case 'wave':
        pose('upper_armR', 0, 0, -2.5 + Math.sin(t * 9) * 0.3); pose('forearmR', 0, 0, 0); pose('head', 0, 0, -0.12 + Math.sin(t * 4.5) * 0.05);
        bob = Math.sin(t * 4.5) * 0.008; break;
      case 'nod':
        pose('head', Math.max(0, Math.sin(t * 7)) * 0.35); pose('spine', Math.max(0, Math.sin(t * 7)) * 0.05); armsDown(0.12, 0.12); break;
      case 'hop': {
        const ph = (t * 2.2) % 1, up = Math.max(0, Math.sin(ph * Math.PI * 1.3));
        bob = up * 0.16; squash = ph > 0.77 ? -0.08 * Math.sin((ph - 0.77) / 0.23 * Math.PI) : up * 0.04;
        pose('upper_armL', 0, 0, 0.5 + up * 0.8); pose('upper_armR', 0, 0, -0.5 - up * 0.8);
        pose('thighL', -up * 0.25); pose('thighR', -up * 0.25); pose('shinL', up * 0.5); pose('shinR', up * 0.5); pose('head', -up * 0.12); break;
      }
      case 'sad':
        pose('spine', 0.15); pose('chest', 0.08); pose('head', 0.4); armsDown(0.03, 0.03); bob = -0.01; break;
      default:
        bob = Math.sin(t * 2) * 0.005; squash = Math.sin(t * 2) * 0.012; pose('head', 0, Math.sin(t * 0.7) * 0.22, Math.sin(t * 0.9) * 0.05); armsDown(0.1, 0.1);
    }
    // Look toward the target (not while walking): head yaw, with the eyes leading.
    let yawTo = 0;
    if (lookTarget && state !== 'walk' && state !== 'sleep') {
      root.getWorldPosition(nowPos); root.getWorldQuaternion(rootQ);
      const d = lookTarget.clone().sub(nowPos).applyQuaternion(rootQ.invert());
      yawTo = Math.max(-0.75, Math.min(0.75, Math.atan2(d.x, d.z)));
    }
    lookYaw += (yawTo - lookYaw) * Math.min(1, dt * 6);
    if (Math.abs(lookYaw) > 0.01) { const h = target.head || [0, 0, 0]; target.head = [h[0], h[1] * 0.3 + lookYaw * 0.75, h[2]]; }
    for (const e of eyes) e.open.material.map.offset.x = -Math.max(-0.07, Math.min(0.07, lookYaw * 0.12));
    // Hair swing from the body's movement in its own frame.
    root.getWorldPosition(nowPos);
    if (havePos && dt > 0 && !still) {
      root.getWorldQuaternion(rootQ);
      velLocal.copy(nowPos).sub(lastPos).divideScalar(dt).applyQuaternion(rootQ.invert());
      const vy = (lift - lastLift) / dt;
      const tx = Math.max(-0.6, Math.min(0.6, velLocal.z * 0.22 + vy * 1.2)) + Math.sin(t * 1.7) * 0.03;
      const tz = Math.max(-0.5, Math.min(0.5, -velLocal.x * 0.22)) + Math.sin(t * 1.3 + 1) * 0.025;
      swing.vx += ((tx - swing.x) * 60 - swing.vx * 7) * dt; swing.x += swing.vx * dt;
      swing.vz += ((tz - swing.z) * 60 - swing.vz * 7) * dt; swing.z += swing.vz * dt;
    } else if (still) { swing.x = swing.z = swing.vx = swing.vz = 0; }
    lastPos.copy(nowPos); lastLift = lift; havePos = true;
    pose('tailL', swing.x, 0, swing.z + 0.04); pose('tailR', swing.x, 0, swing.z - 0.04); pose('tailC', swing.x * 1.1, 0, swing.z);
    pose('hairback', swing.x * 0.55, 0, swing.z * 0.5);
    braid.rotation.set(swing.x * 0.8, 0, swing.z * 0.8);
    applyPose(k);
    if (still) { bob = 0; squash = 0; }
    lift += (bob - drop - lift) * k;
    model.position.y = lift;
    // Squash and stretch about the feet keeps the volume: taller is thinner.
    sq += (squash - sq) * k;
    model.scale.set(1 - sq * 0.5, 1 + sq, 1 - sq * 0.5);
    // Blinks; happy moods close the eyes into smiles.
    if (!still) blinkIn -= dt;
    if (blinkIn <= 0) { blinking = 0.12; blinkIn = (look.eyes === 'sleepy' ? 4 : 2.5) + Math.random() * 3; }
    blinking -= dt;
    const shut = state === 'sleep' || blinking > 0 || mood === 'happy' || eyesShut;
    // Expression: the look's resting face, then the mood on top (how far the lids come down, their
    // slant, the brows' slant and lift, how wide the eyes open).
    const ex = EXPRESSION[look.expression] || EXPRESSION.calm, md = MOOD_FACE[mood] || MOOD_FACE.neutral;
    const lidTo = Math.max(0, Math.min(0.85, ex.lid + md.lid + (look.eyes === 'sleepy' ? 0.15 : 0))), lidTiltTo = ex.lidTilt + md.lidTilt;
    for (const e of eyes) {
      e.open.visible = !shut; e.shut.visible = shut;
      e.amt += (lidTo - e.amt) * k; e.tilt += (lidTiltTo - e.tilt) * k;
      e.lid.visible = !shut && e.amt > 0.02; e.lash.visible = e.lid.visible;
      e.lid.scale.y = Math.max(0.001, e.amt); e.lash.position.y = -e.lidH * e.amt;
      e.lidPivot.rotation.z = -e.side * e.tilt;
      const open = ex.open * md.open; e.open.scale.set(open, open, 1);
    }
    for (const b of brows) {
      const c = b.children[0];
      c.rotation.z += (Math.PI / 2 + b.userData.side * (0.12 + ex.brow + md.brow) - c.rotation.z) * k;
      c.position.y += ((ex.lift + md.lift) * 0.03 - c.position.y) * k;
    }
    if (blushes.length) for (const b of blushes) b.material.opacity = Math.min(1, 0.75 + ex.blush + (mood === 'happy' ? 0.25 : 0));
    // Speech: syllables of open, half and closed mouth at an uneven pace.
    if (talking) {
      talkT += dt;
      const v = Math.sin(talkT * 13) + Math.sin(talkT * 7.3) * 0.6;
      showMouth(still ? 'small' : v > 0.7 ? 'open' : v > -0.2 ? 'small' : 'tiny');
    }
  }

  return {
    root,
    look,
    update,
    setState(s, reaction) { state = s; setMood(reactionMood(char, s, reaction)); },
    get mood() { return mood; },
    setMood,
    get state() { return state; },
    /** Turn the head (and eyes) toward a world point; null looks ahead again. */
    lookAt(p) { lookTarget = p ? p.clone() : null; },
    /** Mouth moves as in speech while on; back to the mood's mouth when off. */
    talk(on) { if (talking && !on) setMood(mood); talking = Boolean(on); talkT = 0; },
    get talking() { return talking; },
    /** Keep the eyes closed (portraits, sleeping). */
    set eyesShut(v) { eyesShut = Boolean(v); },
    get still() { return still; },
    set still(v) { still = Boolean(v); },
    dispose() { root.traverse((o) => { if (o.material?.map && o.material.map !== closedEye && o.material.map !== blushTex) o.material.map.dispose(); }); },
  };
}

/** SkeletonUtils.clone, which rebinds the skinned meshes to the copied bones. */
function cloneSkinned(scene) { return SkeletonUtils.clone(scene); }
