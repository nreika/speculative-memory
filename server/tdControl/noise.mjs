// Horizontal glitch noise on the output image: a faithful browser port of noise_window.py (same numbers, same rhythm).
// The canvas sits on top of the image layers inside #frames and shows the picture itself with the noise applied, computed per pixel like the
// Python version: grain (gaussian, sd 14) added to the picture, streak lines blended in (`reg * (1 - a) + v * a`), bands rolled sideways, flicker
// in bursts, and the calm / burst / freeze rhythm with its frame counts and delays. It stays inside #frames, so black fades and HIDE act on it.
// Differences from the Python window: the picture keeps its colours (the grain is the same grey value on every channel; smear lines take the
// picture's own colour), and strength 1..100 scales grain and line count (50 = exactly the original).
const MAX_SIDE = 900;            // internal resolution (long side), like MAX_SIDE in noise_window.py; the canvas is scaled up with hard pixels
const GRAIN_SD = 14;             // rng.normal(0, 14, ...)
const LINE_GRAIN_SD = 10;        // rng.normal(0, 10, reg.shape) inside a line
const TABLE = 1 << 20, MASK = TABLE - 1;

const rand = Math.random;
const ri = (low, high) => Math.floor(low + rand() * (high - low));      // numpy integers(low, high): high excluded
const uniform = (low, high) => low + rand() * (high - low);
const clamp = (v, low, high) => Math.min(Math.max(v, low), high);
function normal(mean, sd) {
  const u = 1 - rand(), v = rand();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function poisson(lambda) {
  const limit = Math.exp(-lambda);
  let count = 0, p = 1;
  do { count++; p *= rand(); } while (p > limit);
  return count - 1;
}
export const NOISE_MODES = ['calm', 'burst', 'freeze'];
/** next_mode(): rng.choice(["calm","burst","freeze"], p=[0.5, 0.35, 0.15]) */
export function pickMode() {
  const r = rand();
  return r < 0.5 ? 'calm' : r < 0.85 ? 'burst' : 'freeze';
}
/** mode_left */
export function modeFrames(mode) { return mode === 'calm' ? ri(10, 90) : mode === 'burst' ? ri(3, 30) : ri(1, 8); }
/** delay between two frames (ms) */
export function modeDelayMs(mode) { return mode === 'calm' ? ri(25, 120) : mode === 'burst' ? ri(10, 40) : ri(80, 400); }
/** spawn(): number of new streaks for one frame; `k` is strength / 50 (1 = original). */
export function spawnCount(mode, k) {
  const n = mode === 'calm' ? poisson(1.5) : mode === 'burst' ? ri(15, 90) : poisson(4);
  return Math.round(n * k);
}
export function strengthFactor(view) {
  const n = view?.noise;
  if (n?.enabled !== true) return 0;
  const s = Number.isFinite(n.strength) ? clamp(n.strength, 1, 100) : 50;
  return s / 50;
}

/** One horizontal line that stays a few frames and wobbles sideways (class Streak). */
class Streak {
  constructor(W, H, cx, cy, spreadY) {
    const r = rand();
    this.th = r < 0.75 ? ri(1, 3) : r < 0.95 ? ri(3, 9) : ri(10, 28);
    this.y = Math.round(clamp(normal(cy, spreadY), 0, H - this.th));
    this.len = rand() < 0.6 ? ri(20, 120) : ri(120, 500);
    this.x = Math.round(clamp(normal(cx, W * 0.22) - this.len / 2, -Math.floor(this.len / 2), W - 10));
    this.smear = rand() < 0.6;
    this.anchor = rand();
    this.val = this.th >= 10 ? ri(60, 140) : rand() < 0.8 ? ri(0, 40) : ri(220, 256);
    this.alpha = uniform(0.6, 1);
    const t = rand();
    this.taper = t < 0.35 ? 'left' : t < 0.7 ? 'right' : t < 0.9 ? 'both' : 'none';
    this.life = ri(1, 7);
    const gap = uniform(0, 0.25);
    this.tex = new Uint8Array(this.len);
    for (let i = 0; i < this.len; i++) this.tex[i] = rand() > gap ? 1 : 0;
  }
  profile(i) {
    const t = this.len > 1 ? i / (this.len - 1) : 0;
    const a = this.taper === 'right' ? (1 - t) ** 1.5 : this.taper === 'left' ? t ** 1.5 : this.taper === 'both' ? Math.sin(t * Math.PI) : 1;
    return a * this.alpha * this.tex[i];
  }
}

/**
 * @param host      element the canvas is added to (the #frames box that holds the image layers)
 * @param getImage  () => the <img> currently showing the picture, or null when nothing is shown
 */
export function createNoise(host, getImage) {
  const canvas = document.createElement('canvas');
  canvas.id = 'noise';
  canvas.hidden = true;
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);
  const ctx = canvas.getContext('2d');
  const work = document.createElement('canvas');
  const workCtx = work.getContext('2d', { willReadFrequently: true });
  const lineTable = new Int8Array(4096);
  for (let i = 0; i < lineTable.length; i++) lineTable[i] = clamp(Math.round(normal(0, LINE_GRAIN_SD)), -127, 127);

  let k = 0, timer = null, W = 0, H = 0, imgKey = null, pix = null, out = null, row = null;
  let grain = null, grainK = 0;
  let mode = 'calm', modeLeft = 0, centers = [], streaks = [], drawn = false;

  /** Gaussian grain values (sd 14 * k), read with a random offset every frame. */
  function buildGrain() {
    grain = new Int8Array(TABLE);
    for (let i = 0; i < TABLE; i++) grain[i] = clamp(Math.round(normal(0, GRAIN_SD * k)), -127, 127);
    grainK = k;
  }

  /** Reads the picture when it changed; false when there is nothing to draw on. */
  function sync() {
    const img = getImage();
    if (!img || !img.naturalWidth || !img.complete) return false;
    const key = img.src + '|' + img.naturalWidth + 'x' + img.naturalHeight;
    if (key !== imgKey) {
      const s = MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight);
      const w = Math.max(16, Math.round(img.naturalWidth * s)), h = Math.max(16, Math.round(img.naturalHeight * s));
      let data;
      work.width = w; work.height = h;
      workCtx.drawImage(img, 0, 0, w, h);
      try { data = workCtx.getImageData(0, 0, w, h).data; } catch { return false; }
      imgKey = key; W = w; H = h; pix = data;
      canvas.width = W; canvas.height = H;
      out = ctx.createImageData(W, H);
      row = new Uint8ClampedArray(W * 4);
      streaks = []; drawn = false; modeLeft = 0;
    }
    // Cover exactly the area the image occupies (object-fit: contain).
    const bw = host.clientWidth, bh = host.clientHeight;
    if (bw && bh) {
      const scale = Math.min(bw / img.naturalWidth, bh / img.naturalHeight), cw = img.naturalWidth * scale, ch = img.naturalHeight * scale;
      const st = canvas.style;
      st.left = Math.round((bw - cw) / 2) + 'px'; st.top = Math.round((bh - ch) / 2) + 'px';
      st.width = Math.round(cw) + 'px'; st.height = Math.round(ch) + 'px';
    }
    return true;
  }

  /** next_mode(): new rhythm state and 1-3 places where lines gather. */
  function nextMode() {
    mode = pickMode();
    modeLeft = modeFrames(mode);
    centers = [];
    for (let i = ri(1, 4); i > 0; i--) centers.push([uniform(0.15, 0.85) * W, uniform(0.2, 0.85) * H, uniform(15, 120)]);
  }

  /** One streak drawn into the frame: pixel = pixel * (1 - a) + v * a. Returns whether it lives on. */
  function drawStreak(s) {
    const o = out.data;
    const x = s.x + ri(-6, 7), x0 = Math.max(x, 0), x1 = Math.min(x + s.len, W);
    if (x0 < x1) {
      const ax = Math.round(clamp(x + s.anchor * s.len, 0, W - 1));
      for (let r = 0; r < s.th; r++) {
        const yy = s.y + r;
        let vr = s.val, vg = s.val, vb = s.val;
        if (s.smear) { const p = (yy * W + ax) * 4; vr = pix[p] * 0.85; vg = pix[p + 1] * 0.85; vb = pix[p + 2] * 0.85; }
        for (let c = x0; c < x1; c++) {
          const a = s.profile(c - x);
          if (a <= 0) continue;
          const n = lineTable[(rand() * 4096) | 0], i = (yy * W + c) * 4, b = 1 - a;
          o[i] = o[i] * b + (vr + n) * a;
          o[i + 1] = o[i + 1] * b + (vg + n) * a;
          o[i + 2] = o[i + 2] * b + (vb + n) * a;
        }
      }
    }
    s.life -= 1;
    return s.life > 0;
  }

  /** make_frame() */
  function render() {
    if (!grain || grainK !== k) buildGrain();
    const o = out.data, total = W * H, offset = ri(0, TABLE);
    o.set(pix);
    // picture + grain
    for (let p = 0, i = 0; p < total; p++, i += 4) {
      const n = grain[(offset + p) & MASK];
      o[i] += n; o[i + 1] += n; o[i + 2] += n;
    }
    // streaks
    for (let n = spawnCount(mode, k); n > 0; n--) {
      const [cx, cy, sy] = centers[ri(0, centers.length)];
      streaks.push(new Streak(W, H, cx, cy, sy));
    }
    streaks = streaks.filter(drawStreak);
    // now and then a band is shifted sideways as a whole (np.roll)
    if (rand() < (mode === 'burst' ? 0.5 : 0.04) * Math.min(k, 1.5)) {
      for (let n = ri(1, 4); n > 0; n--) {
        const y = ri(0, H - 30), h = ri(2, 30), sx = ((ri(-80, 80) % W) + W) % W;
        if (!sx) continue;
        for (let r = y; r < y + h; r++) {
          const start = r * W * 4;
          row.set(o.subarray(start, start + W * 4));
          o.set(row.subarray(0, (W - sx) * 4), start + sx * 4);
          o.set(row.subarray((W - sx) * 4), start);
        }
      }
    }
    // in bursts the whole picture sometimes flashes
    if (mode === 'burst' && rand() < 0.15) {
      const f = uniform(0.7, 1.3);
      for (let i = 0; i < o.length; i += 4) { o[i] *= f; o[i + 1] *= f; o[i + 2] *= f; }
    }
    ctx.putImageData(out, 0, 0);
    drawn = true;
  }

  /** tick() */
  function tick() {
    timer = null;
    if (k <= 0) return;
    if (sync()) {
      canvas.hidden = false;
      if (modeLeft <= 0) nextMode();
      modeLeft -= 1;
      // freeze: usually keep the previous frame, so the picture seems to catch
      if (!(mode === 'freeze' && drawn && rand() < 0.8)) render();
    } else canvas.hidden = true;
    timer = setTimeout(tick, modeDelayMs(mode));
  }

  return {
    /** Apply the output's view (`view.noise`); safe to call as often as the view is refreshed. */
    update(view) {
      k = strengthFactor(view);
      if (k > 0) { if (!timer) timer = setTimeout(tick, 0); }
      else { clearTimeout(timer); timer = null; canvas.hidden = true; drawn = false; streaks = []; }
    },
    /** Draw at once from the picture that is showing now (call when the picture was swapped, so the old one never lingers). */
    refresh() {
      if (k <= 0 || !sync()) return;
      if (modeLeft <= 0) nextMode();
      canvas.hidden = false;
      render();
    },
    get active() { return k > 0; },
  };
}
