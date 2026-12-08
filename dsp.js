// Audio analysis for the drum tuner. Pure functions, no DOM: imported by app.js in the
// browser and by tests/test_dsp.mjs in Node.
//
// Lug tap:   strongest spectral peak in a band around the expected lug pitch, refined by
//            zero-padded FFT and parabolic interpolation on the log magnitude.
// Center hit: fundamental, decay time (T60) and envelope wobble (beating) at that
//            frequency, and the level of the strongest overtone relative to it.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const cents = (hz, refHz) => 1200 * Math.log2(hz / refHz);
export const hzToMidi = hz => 69 + 12 * Math.log2(hz / 440);
export const midiToHz = m => 440 * Math.pow(2, (m - 69) / 12);
export const midiName = m => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

export function hzToNote(hz) {
  const m = hzToMidi(hz);
  const r = Math.round(m);
  return { name: midiName(r), midi: r, cents: (m - r) * 100 };
}

// "F#2", "Bb1", "A2" -> midi number; null when unparsable.
export function parseNote(s) {
  const t = String(s).trim().match(/^([A-Ga-g])([#b]?)(-?\d)$/);
  if (!t) return null;
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[t[1].toUpperCase()];
  const acc = t[2] === '#' ? 1 : t[2] === 'b' ? -1 : 0;
  return (Number(t[3]) + 1) * 12 + base + acc;
}

// Tapping order for n lugs (indices from 0). Even n: opposite pairs, each pair the one
// farthest from every lug tapped so far (6 lugs: 1 4 2 5 3 6, 8 lugs: 1 5 3 7 2 6 4 8).
// Odd n: a star, stepping floor(n/2) lugs each time (5 lugs: 1 3 5 2 4).
export function starOrder(n) {
  if (n % 2 === 1) return Array.from({ length: n }, (_, i) => (i * Math.floor(n / 2)) % n);
  const dist = (a, b) => { const d = Math.abs(a - b) % n; return Math.min(d, n - d); };
  const order = [];
  const done = new Set();
  while (order.length < n) {
    let best = -1, bestScore = -1;
    for (let i = 0; i < n / 2; i++) {
      if (done.has(i)) continue;
      const score = order.length ? Math.min(...order.map(o => dist(i, o))) : 0;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    order.push(best, best + n / 2);
    done.add(best);
  }
  return order;
}

// ---------------------------------------------------------------- FFT
const twiddleCache = new Map();
function twiddles(n) {
  if (!twiddleCache.has(n)) {
    const c = new Float64Array(n / 2), s = new Float64Array(n / 2);
    for (let k = 0; k < n / 2; k++) { c[k] = Math.cos(-2 * Math.PI * k / n); s[k] = Math.sin(-2 * Math.PI * k / n); }
    twiddleCache.set(n, [c, s]);
  }
  return twiddleCache.get(n);
}

export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const [cs, sn] = twiddles(n);
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const wr = cs[k * step], wi = sn[k * step];
        const a = i + k, b = a + half;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

const nextPow2 = n => 1 << Math.ceil(Math.log2(Math.max(2, n)));

// Hann-windowed, zero-padded magnitude spectrum of x[start, start+len). minN is the
// smallest FFT size: 65536 for analysis, smaller for the live display.
export function spectrum(x, sr, start, len, minN = 65536) {
  const nfft = Math.max(minN, nextPow2(len) * 2);
  const re = new Float64Array(nfft), im = new Float64Array(nfft);
  for (let i = 0; i < len; i++) re[i] = x[start + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (len - 1)));
  fft(re, im);
  const mag = new Float64Array(nfft / 2);
  for (let k = 0; k < nfft / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
  return { mag, binHz: sr / nfft, lobeHz: 2 * sr / len };
}

// Local maxima in [fmin, fmax], each the largest within +-one main-lobe width, at least
// -30 dB below the strongest. Frequency and amplitude refined by a parabola through the
// log magnitudes of the three top bins. Sorted strongest first.
export function findPeaks({ mag, binHz, lobeHz }, fmin, fmax) {
  const k0 = Math.max(2, Math.floor(fmin / binHz)), k1 = Math.min(mag.length - 3, Math.ceil(fmax / binHz));
  const w = Math.max(1, Math.round(lobeHz / binHz));
  const out = [];
  for (let k = k0; k <= k1; k++) {
    const m = mag[k];
    if (m <= mag[k - 1] || m < mag[k + 1]) continue;
    let isMax = true;
    for (let j = Math.max(0, k - w); j <= Math.min(mag.length - 1, k + w); j++) {
      if (mag[j] > m) { isMax = false; break; }
    }
    if (!isMax) continue;
    const a = Math.log(mag[k - 1] + 1e-30), b = Math.log(m + 1e-30), c = Math.log(mag[k + 1] + 1e-30);
    const den = a - 2 * b + c;
    const p = den !== 0 ? 0.5 * (a - c) / den : 0;
    out.push({ hz: (k + p) * binHz, amp: Math.exp(b - 0.25 * (a - c) * p) });
  }
  out.sort((u, v) => v.amp - u.amp);
  if (!out.length) return out;
  const floor = out[0].amp * 10 ** (-30 / 20);
  return out.filter(p => p.amp >= floor);
}

// Spectrum for plotting: n log-spaced points between flo and fhi, each the largest bin in
// its slice (so narrow peaks are not lost), in dB relative to norm, floored at -90 dB.
export function spectrumView(spec, flo, fhi, norm, n = 160) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = flo * (fhi / flo) ** (i / n), b = flo * (fhi / flo) ** ((i + 1) / n);
    const k0 = Math.max(0, Math.floor(a / spec.binHz));
    const k1 = Math.min(spec.mag.length - 1, Math.max(k0, Math.ceil(b / spec.binHz) - 1));
    let m = 0;
    for (let k = k0; k <= k1; k++) if (spec.mag[k] > m) m = spec.mag[k];
    pts.push([Math.round(Math.sqrt(a * b) * 10) / 10, Math.max(-90, Math.round(20 * Math.log10(m / norm + 1e-12)))]);
  }
  return pts;
}

// Everything the UI needs to draw an evaluated hit: the spectrum relative to the chosen
// peak, the band searched, the candidate peaks and which one was chosen.
function makeView(spec, bandLo, bandHi, peaks, chosen, extra = {}) {
  const lo = Math.max(20, bandLo / 1.25), hi = bandHi * 1.25;
  return {
    lo, hi, bandLo, bandHi, chosen: chosen.hz,
    pts: spectrumView(spec, lo, hi, chosen.amp),
    peaks: peaks.slice(0, 8).map(p => ({ hz: Math.round(p.hz * 100) / 100, db: Math.round(20 * Math.log10(p.amp / chosen.amp) * 10) / 10 })),
    ...extra,
  };
}

function median(arr) {
  const s = Array.from(arr).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

// Index of the attack: first sample reaching 25 % of the buffer's peak.
export function findOnset(x) {
  let peak = 0;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  const thr = 0.25 * peak;
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) >= thr) return { index: i, peak };
  return { index: 0, peak };
}

// ---------------------------------------------------------------- clipping (DEC-0016)
// A sample at or above CLIP_LEVEL is taken as clipped. Clipping in the attack is harmless when
// the windows that are read start after it, so readings move past it (up to maxSettle) and
// only clipping inside the windows actually read is flagged.
export const CLIP_LEVEL = 0.99;
// Time after the onset just past the last clipped sample, s; 0 when nothing clipped.
export function clipEnd(x, sr, on) {
  for (let i = x.length - 1; i >= on; i--) if (Math.abs(x[i]) >= CLIP_LEVEL) return (i + 1 - on) / sr;
  return 0;
}
// Whether any sample in [start, start + len) clipped.
export function clippedIn(x, start, len) {
  for (let i = Math.max(0, start), e = Math.min(x.length, start + len); i < e; i++) if (Math.abs(x[i]) >= CLIP_LEVEL) return true;
  return false;
}
// Timing with minDelay moved just past the clipping (5 ms margin), never past maxSettle.
function pastClip(P, clipS) {
  return clipS + 0.005 <= P.minDelay ? P : { ...P, minDelay: Math.min(P.maxSettle, clipS + 0.005) };
}

function bandSnrDb(spec, hz, amp, fmin, fmax) {
  const k0 = Math.max(1, Math.floor(fmin / spec.binHz)), k1 = Math.min(spec.mag.length - 1, Math.ceil(fmax / spec.binHz));
  return 20 * Math.log10(amp / (median(spec.mag.subarray(k0, k1 + 1)) + 1e-30));
}

// ---------------------------------------------------------------- open drum (DEC-0011)
// With the reso muted, the batter also squeezes the air in the shell, which adds stiffness.
// With both heads free, the drum's lowest mode moves both heads the same way and hardly
// squeezes the air. Model: muted batter^2 = open drum^2 + A, with A fixed for a drum
// (assumed; A is in Hz^2 and grows with the air stiffness of the shell).
// Not used by the app since DEC-0017, which compares every center stroke with the target note;
// kept for the tests and for comparing drum-hit records.
export const airTerm = (batterHz, drumHz) => batterHz ** 2 - drumHz ** 2;
// Muted batter pitch that makes the open drum sound at drumHz, or null when impossible.
export const mutedBatterFor = (drumHz, A) => (drumHz ** 2 + A > 0 ? Math.sqrt(drumHz ** 2 + A) : null);
// Open drum pitch the model predicts for a muted batter at batterHz, or null when impossible.
export const openFromBatter = (batterHz, A) => (batterHz ** 2 - A > 0 ? Math.sqrt(batterHz ** 2 - A) : null);

// ---------------------------------------------------------------- settled pitch (DEC-0006)
// A struck head starts sharp and glides down while the vibration is loud (tension rises with
// amplitude), more on a hard hit or a slack head. Tuning by ear and with tuners judges the
// note after this glide, so the pitch is read from the point where it has settled.
//   minDelay  never read earlier than this after the onset (stick noise, attack)
//   maxSettle never wait longer than this, so a fast-decaying tap keeps enough signal
//   len       length of the final reading window
//   trackWin  window for following the pitch over time
//   tolCents  settled = every later point within this of the settled pitch
//   trackMax  follow the pitch this long after the onset (DEC-0007)
export const TIMING = {
  lug: { minDelay: 0.04, maxSettle: 0.6, len: 0.35, trackWin: 0.08, trackMax: 1.5, tolCents: 3 },
  center: { minDelay: 0.06, maxSettle: 1.0, len: 0.6, trackWin: 0.12, trackMax: 1.5, tolCents: 3 },
};
// Recording length after the trigger, s. Long enough for the pitch track to cover a glide
// that lasts up to about a second.
export const RECORD_S = { lug: 1.2, center: 1.6 };

// Least squares for a few coefficients (normal equations, Gaussian elimination).
function lsq(rows, y) {
  const m = rows[0].length;
  const M = Array.from({ length: m }, () => new Array(m + 1).fill(0));
  for (let i = 0; i < rows.length; i++) for (let j = 0; j < m; j++) {
    M[j][m] += rows[i][j] * y[i];
    for (let k = 0; k < m; k++) M[j][k] += rows[i][j] * rows[i][k];
  }
  for (let c = 0; c < m; c++) {
    let p = c;
    for (let r = c + 1; r < m; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < m; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= m; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[m] / r[i]);
}

// Glide models, pitch in cents against amplitude a (relative to the loudest track point).
// Tension modulation makes the offset grow with a^2; the a term absorbs other shapes.
//   flat  the pitch has already settled (fitted on the middle third only)
//   a2    cents = c0 + k a^2          a12  cents = c0 + k1 a + k2 a^2
// c0 is the pitch at a -> 0, the note the head settles to however hard it was hit.
const GLIDE_MODELS = { flat: () => [1], a2: a => [1, a * a], a12: a => [1, a, a * a] };

// Settled pitch from a track (DEC-0007). Each model is fitted on the first 2/3 of the track
// and scored by how well it predicts the last 1/3 (RMS cents); the best one is refitted on the
// whole track. Returns { model, c0 (cents vs refHz), holdout (RMS cents) }.
export function settledPitch(track, refHz) {
  const top = Math.max(...track.map(q => q.db));
  const a = track.map(q => 10 ** ((q.db - top) / 20)), y = track.map(q => cents(q.hz, refHz));
  const n = a.length, cut = Math.floor(n * 2 / 3), third = Math.floor(n / 3);
  const tail = median(y.slice(cut));
  if (n < 12) return { model: 'flat', c0: median(y.slice(Math.floor(n / 2))), holdout: null };
  const score = {};
  let best = null;
  for (const [model, f] of Object.entries(GLIDE_MODELS)) {
    const from = model === 'flat' ? third : 0;
    const c = lsq(a.slice(from, cut).map(f), y.slice(from, cut));
    if (!c) continue;
    let e = 0;
    for (let i = cut; i < n; i++) e += (f(a[i]).reduce((s, v, j) => s + v * c[j], 0) - y[i]) ** 2;
    score[model] = e = Math.sqrt(e / (n - cut));
    if (model !== 'flat' && (!best || e < best.e)) best = { model, e, f };
  }
  // A glide model has to clearly beat "already settled": flat misses the end of the track by
  // more than 1 cent RMS and by twice the glide model's error. Otherwise window jitter on a
  // steady note would be extrapolated.
  const flatE = score.flat ?? Infinity;
  if (!best || !(flatE > 1 && flatE > 2 * best.e)) return { model: 'flat', c0: tail, holdout: flatE };
  const c = lsq(a.map(best.f), y);
  // Guard: an extrapolation further from the end of the track than twice the glide seen in
  // the track (+5 cents) is not trusted.
  const span = Math.max(...y) - Math.min(...y);
  if (!c || Math.abs(c[0] - tail) > 2 * span + 5) return { model: 'flat', c0: tail, holdout: best.e };
  return { model: best.model, c0: c[0], holdout: best.e };
}

// Pitch of the peak near hz in short windows every 10 ms from the onset, while it is within
// 30 dB of its loudest. Each point: t (window centre, s), hz, db.
export function trackPitch(x, sr, on, hz, win, maxT) {
  const n = Math.round(win * sr), hop = Math.round(0.01 * sr);
  const lo = hz * 2 ** (-150 / 1200), hi = hz * 2 ** (150 / 1200);
  const pts = [];
  for (let s = on; s + n <= x.length && s - on <= maxT * sr; s += hop) {
    const pk = findPeaks(spectrum(x, sr, s, n, 16384), lo, hi)[0];
    if (pk) pts.push({ t: (s - on) / sr + win / 2, hz: pk.hz, db: 20 * Math.log10(pk.amp + 1e-12) });
  }
  if (!pts.length) return pts;
  const top = Math.max(...pts.map(p => p.db));
  const out = [];
  for (const p of pts) { if (p.db < top - 30) break; out.push(p); }
  return out;
}

// Settled pitch near hz (settledPitch, DEC-0007) and where the track reaches it: the first
// point after which every point stays within tolCents, clamped to [minDelay, maxSettle].
// glideCents = first track point vs settled; leftCents = last track point vs settled (glide
// still present when the track ends). settledHz is null when the track is too short.
export function findSettle(x, sr, on, hz, p) {
  // At least 12 periods per window, so low notes are not tracked with a window too short
  // to resolve them (a 70 Hz lug gets 171 ms instead of 80 ms).
  const win = Math.max(p.trackWin, 12 / hz);
  const all = trackPitch(x, sr, on, hz, win, p.trackMax);
  const track = all.filter(q => q.t >= p.minDelay + win / 2);
  if (track.length < 4) return { settleS: p.minDelay, glideCents: null, leftCents: null, track: [], model: null, settledHz: null, steady: 0, trackN: track.length };
  const fit = settledPitch(track, hz);
  const settled = hz * 2 ** (fit.c0 / 1200);
  let i = track.length - 1;
  while (i > 0 && Math.abs(cents(track[i - 1].hz, settled)) <= p.tolCents) i--;
  const settleS = Math.min(p.maxSettle, Math.max(p.minDelay, track[i].t));
  // Steadiness: share of 10 ms steps in which the pitch moves by 10 cents or less. A ringing
  // mode moves smoothly; a noise peak jumps about.
  let steps = 0;
  for (let k = 1; k < track.length; k++) if (Math.abs(cents(track[k].hz, track[k - 1].hz)) <= 10) steps++;
  return {
    settleS, settledHz: settled, model: fit.model, holdout: fit.holdout,
    steady: steps / (track.length - 1), trackN: track.length,
    glideCents: cents(all[0].hz, settled),
    leftCents: cents(track[track.length - 1].hz, settled),
    track: all.map(q => [Math.round(q.t * 1000), Math.round(cents(q.hz, settled) * 10) / 10]),
  };
}

// The reading: the settled-window spectrum when the pitch had settled in the track (more
// precise, long window), the extrapolated settled pitch when it was still gliding.
const readHz = (st, chosen) => (st.settledHz && st.model !== 'flat' ? st.settledHz : chosen.hz);
const modelWhy = { flat: 'settled within the recording', a2: 'extrapolated from the glide (pitch vs loudness squared)', a12: 'extrapolated from the glide (pitch vs loudness)' };

// End of the useful signal, s after the onset (DEC-0010): the last 10 ms frame that is within
// 40 dB of the loudest frame and at least 10 dB above the noise floor. Floor = the quieter of
// the frames before the onset and the quietest tenth after it. Windows that run past this end
// read noise, and a noise peak can then win.
export function signalEnd(x, sr, on) {
  const hop = Math.round(0.01 * sr);
  const rms = (a, b) => { let e = 0; for (let i = a; i < b; i++) e += x[i] * x[i]; return Math.sqrt(e / Math.max(1, b - a)); };
  const pre = [], post = [];
  for (let s = 0; s + hop <= on; s += hop) pre.push(rms(s, s + hop));
  for (let s = on; s + hop <= x.length; s += hop) post.push(rms(s, s + hop));
  if (!post.length) return 0;
  const sorted = [...post].sort((a, b) => a - b);
  let floor = sorted[Math.floor(sorted.length * 0.1)];
  if (pre.length >= 2) floor = Math.min(floor, median(pre));
  const top = Math.max(...post), thr = Math.max(floor * 10 ** (10 / 20), top * 10 ** (-40 / 20));
  let k = post.length - 1;
  while (k > 0 && post[k] < thr) k--;
  return (k + 1) * hop / sr;
}

// Final reading window: from the settle point (or from minDelay when the pitch is
// extrapolated, so the window covers the strong part), and never past the end of the useful
// signal; at least 100 ms when the recording allows.
function settledWindow(x, sr, on, settleS, p, endS, extrap) {
  const minS = p.minDelay, stopS = Math.max(minS + 0.1, Math.min(endS, (x.length - on) / sr));
  let startS = extrap ? minS : settleS;
  if (stopS - startS < 0.1) startS = Math.max(minS, stopS - 0.1);
  const start = on + Math.round(startS * sr);
  return { start, len: Math.max(1, Math.min(Math.round(Math.min(p.len, stopS - startS) * sr), x.length - start)) };
}
// Window for choosing the mode: from minDelay over len, stopped at the end of the signal.
function coarseWindow(x, sr, on, p, endS) {
  const start = on + Math.round(p.minDelay * sr);
  const s = Math.max(0.1, Math.min(p.len, endS - p.minDelay));
  return { start, len: Math.min(Math.round(s * sr), x.length - start) };
}
// Accept a reading: a clear peak (12 dB over the band median) that also rings as a steady
// tone for at least 60 ms (most 10 ms steps within 10 cents).
function verdict(snrDb, st, what) {
  if (snrDb < 12) return `weak or noisy ${what}`;
  if (st.trackN < 6 || st.steady < 0.7) return 'no steady tone (noise or a click?)';
  return '';
}

// Lug tap. opts.expectedHz centres the search band; opts.refHz (median of the other lugs
// of this head) is preferred when a peak within 300 cents of it is no more than 10 dB
// below the strongest, so one lug does not jump to a different mode than its neighbours.
// The mode is chosen from a window starting minDelay after the onset; its pitch is then read
// from the settle point on.
export function analyseLugTap(x, sr, opts = {}) {
  const { index: on, peak } = findOnset(x);
  if (peak < 1e-4) return { ok: false, reason: 'silence' };
  if (x.length - on < (TIMING.lug.minDelay + 0.1) * sr) return { ok: false, reason: 'recording too short' };
  const clipS = clipEnd(x, sr, on), P = pastClip(TIMING.lug, clipS);
  const endS = signalEnd(x, sr, on);
  const { start: start0, len: len0 } = coarseWindow(x, sr, on, P, endS);
  const fmin = opts.expectedHz ? Math.max(30, opts.expectedHz / 2.5) : 50;
  const fmax = Math.min(sr / 2 - 200, opts.expectedHz ? opts.expectedHz * 2.5 : 1500);
  const coarse = findPeaks(spectrum(x, sr, start0, len0), fmin, fmax);
  if (!coarse.length) return { ok: false, reason: 'no peak in range' };
  let pick = coarse[0], usedRef = false;
  if (opts.refHz) {
    const near = coarse.filter(p => p.amp >= coarse[0].amp * 10 ** (-10 / 20) && Math.abs(cents(p.hz, opts.refHz)) <= 300);
    if (near.length && near[0] !== coarse[0]) { pick = near[0]; usedRef = true; }
  }
  const st = findSettle(x, sr, on, pick.hz, P);
  const { start, len } = settledWindow(x, sr, on, st.settleS, P, endS, st.model && st.model !== 'flat');
  const spec = spectrum(x, sr, start, len);
  const peaks = findPeaks(spec, fmin, fmax);
  const chosen = findPeaks(spec, pick.hz * 2 ** (-100 / 1200), pick.hz * 2 ** (100 / 1200))[0] || pick;
  if (!peaks.some(p => p.hz === chosen.hz)) peaks.push(chosen);
  peaks.sort((a, b) => b.amp - a.amp);
  const snrDb = bandSnrDb(spec, chosen.hz, chosen.amp, fmin, fmax);
  const settleMs = ((start - on) / sr) * 1000;
  const reason = verdict(snrDb, st, 'tap');
  return {
    ok: !reason, reason, ringMs: Math.round(endS * 1000), steady: st.steady,
    hz: readHz(st, chosen), snrDb, usedRef, clipped: clippedIn(x, start0, len0) || clippedIn(x, start, len),
    clipMs: Math.round(clipS * 1000), glideCents: st.glideCents, settleMs,
    settleModel: st.model, leftCents: st.leftCents,
    peaks: peaks.slice(0, 6).map(p => ({ hz: p.hz, db: 20 * Math.log10(p.amp / peaks[0].amp) })),
    view: makeView(spec, fmin, fmax, peaks, chosen, {
      kind: 'lug', refHz: opts.refHz || null, refFrom: opts.refFrom || null, expectedHz: opts.expectedHz || null,
      why: usedRef ? `held to the mode of the ${opts.refFrom || 'other lugs'}` : 'strongest peak in the search band',
      track: st.track, settleMs: Math.round(settleMs), glideCents: st.glideCents,
      model: st.model, leftCents: st.leftCents, settledHz: readHz(st, chosen), modelWhy: modelWhy[st.model] || '',
      ringMs: Math.round(endS * 1000), peakDb: 20 * Math.log10(peak),
    }),
  };
}

// Magnitude of x at frequency hz over a Hann window starting at start (single-bin DFT).
function toneMag(x, start, len, hz, sr) {
  const w = 2 * Math.PI * hz / sr;
  let re = 0, im = 0;
  for (let i = 0; i < len; i++) {
    const v = x[start + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (len - 1)));
    re += v * Math.cos(w * i); im -= v * Math.sin(w * i);
  }
  return Math.hypot(re, im);
}

// Center hit. Returns the fundamental, its T60 decay, how much its envelope wobbles around
// a straight exponential decay (beating from uneven tension shows up here), and the
// strongest overtone in dB relative to the fundamental.
export const CENTER_PICK_DB = 20;
export function analyseCenterHit(x, sr, opts = {}) {
  const { index: on, peak } = findOnset(x);
  if (peak < 1e-4) return { ok: false, reason: 'silence' };
  if (x.length - on < (TIMING.center.minDelay + 0.15) * sr) return { ok: false, reason: 'recording too short' };
  const clipS = clipEnd(x, sr, on), P = pastClip(TIMING.center, clipS);
  const endS = signalEnd(x, sr, on);
  const { start: start0, len: len0 } = coarseWindow(x, sr, on, P, endS);
  const fLo = opts.expectedHz ? opts.expectedHz * 0.6 : 35;
  const fHi = opts.expectedHz ? opts.expectedHz * 1.6 : 400;
  const coarse = findPeaks(spectrum(x, sr, start0, len0), fLo, fHi);
  if (!coarse.length) return { ok: false, reason: 'no fundamental in range' };
  // DEC-0017: with a target, the mode is the one nearest the target among the peaks within
  // CENTER_PICK_DB of the strongest in the band. A drum can ring a second strong low mode
  // (107 Hz under a 175 Hz head on the user's tom), and which of the two is loudest flips with
  // the hit and with how late the window starts, so "strongest" jumped between them.
  const strong = coarse.filter(p => p.amp >= coarse[0].amp * 10 ** (-CENTER_PICK_DB / 20));
  const pick = opts.expectedHz
    ? strong.reduce((a, b) => (Math.abs(cents(b.hz, opts.expectedHz)) < Math.abs(cents(a.hz, opts.expectedHz)) ? b : a))
    : coarse[0];
  const pickedNearest = pick !== coarse[0];
  const st = findSettle(x, sr, on, pick.hz, P);
  const { start, len } = settledWindow(x, sr, on, st.settleS, P, endS, st.model && st.model !== 'flat');
  const spec = spectrum(x, sr, start, len);
  const all = findPeaks(spec, 30, Math.min(4000, sr / 2 - 200));
  // The fundamental is the peak that was tracked (within 100 cents of the pick), so the
  // spectrum, the pitch track and the reading all describe the same mode.
  const fund = findPeaks(spec, pick.hz * 2 ** (-100 / 1200), pick.hz * 2 ** (100 / 1200))[0] || pick;
  if (!all.some(p => Math.abs(p.hz - fund.hz) < 0.01)) { all.push(fund); all.sort((a, b) => b.amp - a.amp); }
  const settleMs = ((start - on) / sr) * 1000;
  const snrDb = bandSnrDb(spec, fund.hz, fund.amp, fLo, fHi);
  const over = all.filter(p => p.hz > fund.hz * 1.3);
  const overtone = over.length ? { hz: over[0].hz, db: 20 * Math.log10(over[0].amp / fund.amp) } : null;
  // Plot from the fundamental band up to 4x the band top, so the main overtones show.
  const shown = all.filter(p => p.hz >= fLo / 1.25 && p.hz <= fHi * 4);
  const view = makeView(spec, fLo, fHi, shown, fund, {
    kind: 'center', expectedHz: opts.expectedHz || null, hi: fHi * 4, overtoneHz: overtone ? overtone.hz : null,
    why: pickedNearest
      ? `nearest the target among peaks within ${CENTER_PICK_DB} dB of the strongest (${coarse[0].hz.toFixed(1)} Hz), followed through the ring`
      : opts.expectedHz ? 'strongest peak in the fundamental band and nearest the target, followed through the ring'
        : 'strongest peak in the fundamental band, followed through the ring',
    track: st.track, settleMs: Math.round(settleMs), glideCents: st.glideCents,
    model: st.model, leftCents: st.leftCents, settledHz: readHz(st, fund), modelWhy: modelWhy[st.model] || '',
    ringMs: Math.round(endS * 1000), peakDb: 20 * Math.log10(peak),
  });
  view.pts = spectrumView(spec, view.lo, view.hi, fund.amp);

  // Envelope at the fundamental: 50 ms windows every 5 ms.
  const win = Math.round(0.05 * sr), hop = Math.round(0.005 * sr);
  const env = [];
  for (let s = on; s + win <= x.length && s - on < 1.5 * sr; s += hop) {
    env.push({ t: (s - on) / sr, db: 20 * Math.log10(toneMag(x, s, win, fund.hz, sr) + 1e-12) });
  }
  const top = Math.max(...env.map(e => e.db));
  const iTop = env.findIndex(e => e.db === top);
  let iEnd = env.length;
  for (let i = iTop; i < env.length; i++) if (env[i].db < top - 45) { iEnd = i; break; }
  // The decay is fitted only on windows that start after the clipping: clipping flattens the
  // envelope and makes the ring look longer than it is.
  const seg = env.slice(iTop + 4, iEnd).filter(e => e.t >= clipS);
  let decayS = null, wobbleDb = 0, wobbleHz = null;
  if (seg.length >= 10) {
    const n = seg.length, mt = seg.reduce((a, e) => a + e.t, 0) / n, md = seg.reduce((a, e) => a + e.db, 0) / n;
    let sxy = 0, sxx = 0;
    for (const e of seg) { sxy += (e.t - mt) * (e.db - md); sxx += (e.t - mt) ** 2; }
    const slope = sxy / sxx;
    if (slope < 0) decayS = 60 / -slope;
    const res = seg.map(e => e.db - (md + slope * (e.t - mt)));
    wobbleDb = Math.sqrt(res.reduce((a, r) => a + r * r, 0) / n);
    // Beat rate: sign changes of the 5-frame smoothed residual, two per beat.
    const sm = res.map((_, i) => { const a = res.slice(Math.max(0, i - 2), i + 3); return a.reduce((p, q) => p + q, 0) / a.length; });
    let flips = 0;
    for (let i = 1; i < sm.length; i++) if (Math.sign(sm[i]) !== Math.sign(sm[i - 1])) flips++;
    const dur = seg[n - 1].t - seg[0].t;
    if (dur > 0) wobbleHz = flips / 2 / dur;
  }
  const reason = verdict(snrDb, st, 'hit');
  return {
    ok: !reason, reason, ringMs: Math.round(endS * 1000), steady: st.steady,
    hz: readHz(st, fund), snrDb, decayS, wobbleDb, wobbleHz, overtone, view,
    clipped: clippedIn(x, start0, len0) || clippedIn(x, start, len), clipMs: Math.round(clipS * 1000),
    glideCents: st.glideCents, settleMs, settleModel: st.model, leftCents: st.leftCents,
  };
}
