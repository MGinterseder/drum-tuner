// Drum tuner UI: drum presets, the drum drawing, microphone capture and tuning advice.
// Analysis lives in dsp.js. Everything is stored in localStorage under STORE.
import * as D from './dsp.js';
import { KIT } from './kit.js';
import * as QR from './qr.js';

const STORE = 'drumtuner.v1';
const NS = 'http://www.w3.org/2000/svg';
const $ = id => document.getElementById(id);

// Suggested fundamentals: starting points for a new drum, not a rule (README, "Assumptions").
const SUGGEST = {
  tom: [[8, 'E3'], [10, 'C3'], [12, 'A2'], [13, 'G2'], [14, 'F2']],
  floor: [[14, 'F2'], [16, 'D2'], [18, 'C2']],
  snare: [[12, 'C4'], [13, 'B3'], [14, 'A3']],
  kick: [[18, 'C2'], [20, 'A1'], [22, 'G1'], [24, 'F1']],
  other: [[10, 'C3'], [14, 'F2'], [20, 'A1']],
};
function suggestNote(type, size) {
  const t = SUGGEST[type] || SUGGEST.other;
  let best = t[0];
  for (const e of t) if (Math.abs(e[0] - size) < Math.abs(best[0] - size)) best = e;
  return best[1];
}

const uid = () => Math.random().toString(36).slice(2, 10);
const EXAMPLES = [
  { name: 'Rack tom 10"', type: 'tom', size: 10, lugs: 6, note: 'C3', resoInterval: 0, ratios: { batter: [], reso: [] } },
  { name: 'Rack tom 12"', type: 'tom', size: 12, lugs: 6, note: 'A2', resoInterval: 0, ratios: { batter: [], reso: [] } },
  { name: 'Floor tom 14"', type: 'floor', size: 14, lugs: 8, note: 'F2', resoInterval: 0, ratios: { batter: [], reso: [] } },
  { name: 'Snare 14"', type: 'snare', size: 14, lugs: 10, note: 'A3', resoInterval: 7, resoPreset: 'snare', ratios: { batter: [], reso: [] } },
  { name: 'Bass drum 22"', type: 'kick', size: 22, lugs: 10, note: 'G1', resoInterval: 0, ratios: { batter: [], reso: [] } },
].map(d => ({ id: uid(), ...d }));

// ---------------------------------------------------------------- state
let S = applyKit(load());
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE));
    if (s && Array.isArray(s.drums)) return { settings: {}, sessions: {}, ...s, settings: { tolCents: 6, autoAdvance: true, ...(s.settings || {}) } };
  } catch (e) { /* fall through to a fresh state */ }
  const drums = KIT && KIT.drums.length ? [] : EXAMPLES;
  return { drums, selectedId: drums.length ? drums[0].id : null, settings: { tolCents: 6, autoAdvance: true }, sessions: {} };
}
// The built-in kit (kit.js, DEC-0013) is applied once per kit version: its drums replace the
// stored drums of the same id (name, size, lugs, note, reso), learned ratios and air terms are
// the union of both, drums not in the kit are kept. Readings in progress are never touched.
function applyKit(s) {
  if (!KIT || !KIT.drums.length || s.kitVersion === KIT.version) return s;
  mergeDrums(s, KIT.drums, KIT.settings);
  s.kitVersion = KIT.version;
  localStorage.setItem(STORE, JSON.stringify(s));
  return s;
}
// Merge drums from the kit or from the other device (DEC-0014) into state s.
function mergeDrums(s, incoming, settings) {
  const merge = (a = [], b = []) => {
    const seen = new Set(), out = [];
    for (const e of [...a, ...b]) { const k = JSON.stringify(e); if (!seen.has(k)) { seen.add(k); out.push(e); } }
    return out.sort((x, y) => (x.t || 0) - (y.t || 0));
  };
  for (const k of incoming) {
    // Same id, else same name (a browser that started from the example drums has other ids).
    const kd = JSON.parse(JSON.stringify(k));
    const ex = s.drums.find(d => d.id === kd.id) || s.drums.find(d => d.name === kd.name && !incoming.some(q => q.id === d.id));
    if (!ex) { s.drums.push({ resoInterval: 0, ratios: { batter: [], reso: [] }, ...kd }); continue; }
    if (ex.id !== kd.id) {  // keep its readings under the kit's id
      if (s.sessions[ex.id]) { s.sessions[kd.id] = s.sessions[ex.id]; delete s.sessions[ex.id]; }
      if (s.selectedId === ex.id) s.selectedId = kd.id;
    }
    const ratios = { batter: merge(ex.ratios?.batter, kd.ratios?.batter), reso: merge(ex.ratios?.reso, kd.ratios?.reso) };
    Object.assign(ex, kd, { ratios, coupling: merge(ex.coupling, kd.coupling) });
  }
  if (!s.drums.some(d => d.id === s.selectedId)) s.selectedId = s.drums[0].id;
  if (settings) Object.assign(s.settings, settings);
}
const save = () => localStorage.setItem(STORE, JSON.stringify(S));

const drum = () => S.drums.find(d => d.id === S.selectedId) || S.drums[0];
function session(d = drum()) {
  let s = S.sessions[d.id];
  if (!s) s = S.sessions[d.id] = { targetMidi: D.parseNote(d.note), head: 'batter', heads: {} };
  for (const h of ['batter', 'reso']) {
    s.heads[h] ||= { lugs: [], center: null };
    const L = s.heads[h].lugs;
    while (L.length < d.lugs) L.push(null);
    L.length = d.lugs;
  }
  if (s.targetMidi == null) s.targetMidi = D.parseNote(d.note) ?? 45;
  return s;
}
const head = () => session().heads[session().head];

// How the reso head sits relative to the batter head (DEC-0005). Rules of thumb from common
// tuning practice; the amounts marked "starting guess" are assumed, not taken from a source.
const RESO_PRESETS = [
  { key: 'same', st: 0, label: 'Same pitch', hint: 'Longest sustain, most open tone. The usual starting point for toms.' },
  { key: 'third', st: 3, label: 'Minor third higher (+3)', hint: 'Shorter, focused note with a slight downward pitch bend: the classic rock tom sound.' },
  { key: 'lower', st: -3, label: 'Lower (−3)', hint: 'Deeper growl and a stronger pitch drop; can sound flabby. The amount is a starting guess.' },
  { key: 'kick', st: 2, label: 'Slightly higher (+2)', hint: 'Bass drum front head: same or slightly higher than the batter. With a port hole it matters less. The amount is a starting guess.' },
  { key: 'snare', st: 7, label: 'Much higher (+7)', hint: 'Snare bottom head: needs real tension for crisp wires. +7 (a fifth) is a starting guess; adjust by ear.' },
  { key: 'custom', st: null, label: 'Custom', hint: 'Any interval in semitones.' },
];
const DEFAULT_RESO = { tom: 'same', floor: 'same', snare: 'snare', kick: 'same', other: 'same' };
function resoPreset(d = drum()) {
  if (d.resoPreset && RESO_PRESETS.some(p => p.key === d.resoPreset)) return d.resoPreset;
  const p = RESO_PRESETS.find(q => q.st === (Number(d.resoInterval) || 0));
  return p ? p.key : 'custom';
}

// How the other head is muted (DEC-0015): a gel pad or a hand on it, drum upright in playing
// position. Learned ratios and air terms are kept only when taken this way; values recorded with
// the drum lying on a towel (sealed shell, much larger air term) carry no tag and are skipped.
const MUTE = 'light';

// Geometric mean of a head's latest lug readings (this round or the previous one), or null
// unless every lug has one.
function lugMean(h, s = session()) {
  const L = s.heads[h].lugs;
  if (!L.length || !L.every(Boolean)) return null;
  return { hz: geoMean(L.map(r => r.hz)), fresh: L.every(r => !r.stale), t: Math.max(...L.map(r => r.t || 0)) };
}

// The batter's muted center pitch as it is now: its last center hit while no lug has been
// re-measured since; otherwise worked out from the lugs (lug mean / lug-center ratio), so a
// drum hit after shifting the lugs needs no new center hit.
function batterNow(s = session(), d = drum()) {
  const c = s.heads.batter.center, lm = lugMean('batter', s);
  const outdated = c && s.heads.batter.lugs.some(r => r && r.t > c.t);
  if (c && !outdated) return { hz: c.hz, source: 'center' };
  const r = c?.ratio || learnedRatio(d, 'batter')?.r;
  if (lm && r) return { hz: lm.hz / r, source: 'lugs' };
  return c ? { hz: c.hz, source: 'center' } : null;
}

// What the reso target is built on: the batter head as measured by its last center hit
// (default), or the batter's target note.
function resoBase() {
  const d = drum(), s = session();
  const bc = s.heads.batter.center;
  if (d.resoFromMeasured !== false && bc) return { hz: bc.hz, source: 'measured' };
  return { hz: batterTarget().hz, source: 'target' };
}

// ---------------------------------------------------------------- whole drum (DEC-0008)
// The target note is the drum's note as played: batter hit with the reso free. With both
// heads open they ring together through the air inside the shell, so the drum's pitch is not
// the batter's muted pitch. The coupling k = drum pitch / batter muted center pitch is
// measured by a "drum hit" and kept per drum and reso interval; the batter's muted target is
// then target / k. Without a measured k, the batter is tuned to the target itself (k = 1).
const resoIv = (d = drum()) => Number(d.resoInterval) || 0;
function couplingHist(d = drum()) { d.coupling ||= []; return d.coupling; }
// Median air term A of the last 5 drum hits at the current interval, taken with the light mute
// (entries from before DEC-0011 carry no A, entries from before DEC-0015 no mute; both skipped).
function learnedCoupling(d = drum()) {
  const a = couplingHist(d).filter(e => e.A != null && e.mute === MUTE && Math.abs(e.iv - resoIv(d)) < 0.5).slice(-5).map(e => e.A).sort((x, y) => x - y);
  return a.length ? { A: a[Math.floor(a.length / 2)], n: a.length } : null;
}
// How well earlier drum hits predicted later ones: median |error| in cents, or null.
function modelCheck(d = drum()) {
  const e = couplingHist(d).filter(x => x.mute === MUTE && x.predErr != null).map(x => Math.abs(x.predErr));
  return e.length ? { med: medianOf(e), n: e.length } : null;
}
// Coupling in use: this session's drum hit when it measured one at the current interval,
// else the learned one, else none.
function coupling() {
  const dh = session().drumHit;
  if (dh && dh.A != null && Math.abs(dh.iv - resoIv()) < 0.5) return { A: dh.A, source: 'hit' };
  const l = learnedCoupling();
  return l ? { A: l.A, source: 'history', n: l.n } : null;
}
// Muted-batter target fundamental: the pitch that makes the open drum sound the target note.
function batterTarget() {
  const note = D.midiToHz(session().targetMidi), c = coupling();
  const hz = c ? D.mutedBatterFor(note, c.A) : null;
  return hz ? { hz, note, A: c.A, source: c.source, n: c.n } : { hz: note, note, A: null };
}

// Target fundamental of the current head: for the batter the target note corrected by the
// coupling (muted batter); for the reso, the batter (measured or target) shifted by the
// drum's reso interval.
function targetFund() {
  const s = session();
  if (s.head !== 'reso') return batterTarget().hz;
  return resoBase().hz * 2 ** (resoIv() / 12);
}

// Plan from a drum hit at hz (DEC-0015). The batter's muted pitch comes from batterNow(); the
// reso's interval is read from the lug means of both heads, which hardly depend on the shell air.
// Moving both heads by the same number of cents is assumed to keep A; the reso move also
// corrects its interval error. Before recording, the earlier air term predicts this hit, so the
// model is checked on every drum hit.
function drumPlan(hz) {
  const s = session(), d = drum(), tol = S.settings.tolCents;
  const note = D.midiToHz(s.targetMidi);
  const b = batterNow(s, d), bl = lugMean('batter', s), rl = lugMean('reso', s);
  const out = { hz, iv: resoIv(d), vsTarget: D.cents(hz, note), k: null, recorded: false, mute: MUTE };
  if (!b) { out.notRecorded = 'needs a batter center hit (reso muted with the pad or a hand) first'; return out; }
  const prev = learnedCoupling(d), pred = prev ? D.openFromBatter(b.hz, prev.A) : null;
  if (pred) Object.assign(out, { predHz: pred, predErr: D.cents(hz, pred), predN: prev.n });
  const k = hz / b.hz;
  if (!(k > 0.4 && k < 1.4)) { out.notRecorded = `drum/batter ratio ${k.toFixed(2)} is implausible, probably a wrong peak`; return out; }
  const A = D.airTerm(b.hz, hz), gb = D.mutedBatterFor(note, A);
  if (!gb) { out.notRecorded = 'the model gives no batter pitch for this target'; return out; }
  const ivErr = bl && rl ? D.cents(rl.hz, bl.hz * 2 ** (out.iv / 12)) : null;
  const batterShift = D.cents(gb, b.hz);
  Object.assign(out, { k, A, batterHz: b.hz, batterSource: b.source, ivErr, batterGoal: gb, batterShift,
    resoShift: ivErr != null ? batterShift - ivErr : null });
  if (ivErr == null) out.notRecorded = 'the reso’s interval is unknown until every lug of both heads is measured';
  else if (Math.abs(ivErr) > 4 * tol) out.notRecorded = `the reso was ${Math.round(Math.abs(ivErr))} cents off its interval, more than ${4 * tol}`;
  else {
    couplingHist(d).push({ A: Math.round(A), k: Math.round(k * 10000) / 10000, iv: out.iv, t: Date.now(), ivErr: Math.round(ivErr),
      mute: MUTE, batterSource: b.source, ...(out.predErr != null ? { predErr: Math.round(out.predErr) } : {}) });
    out.recorded = true;
  }
  return out;
}

// ---------------------------------------------------------------- tuning model (DEC-0004)
// Phase "match": every lug is compared to the median of this head's lugs; no absolute target.
// Phase "pitch": every lug is compared to the lug goal, the lug pitch at which the center hit
// lands on the target fundamental. The goal comes from the lug/center ratio measured on this
// head: lug goal = ratio x target fundamental.

// Ratios recorded from center hits on an even head, per drum and head, oldest first.
function ratioHist(d = drum(), h = session().head) {
  d.ratios ||= { batter: [], reso: [] };
  d.ratios[h] ||= [];
  return d.ratios[h];
}
// Median of the last 5 ratios recorded with the light mute, or null.
function learnedRatio(d = drum(), h = session().head) {
  const a = ratioHist(d, h).filter(e => e.mute === MUTE).slice(-5).map(e => e.r).sort((x, y) => x - y);
  return a.length ? { r: a[Math.floor(a.length / 2)], n: a.length } : null;
}
function lugGoal() {
  // Reso: its lugs sit at the drum's interval from the batter's lugs, read by lug pitch, so the
  // reso needs no center hit (DEC-0015).
  const bl = lugMean('batter');
  if (session().head === 'reso' && drum().resoFromMeasured !== false && bl)
    return { hz: bl.hz * 2 ** (resoIv() / 12), batterHz: bl.hz, source: 'batterLugs' };
  const c = head().center, tf = targetFund();
  if (c && c.ratio) return { hz: c.ratio * tf, ratio: c.ratio, source: 'center' };
  const l = learnedRatio();
  return l ? { hz: l.r * tf, ratio: l.r, source: 'history', n: l.n } : null;
}
function goalText(g) {
  if (!g) return 'Lug goal unknown until a center hit: match the lugs first.';
  if (g.source === 'batterLugs') return `Lug goal ${g.hz.toFixed(1)} Hz = the batter’s lugs (${g.batterHz.toFixed(1)} Hz) at the reso interval, by lug pitch: no reso center hit needed.`;
  return `Lug goal ${g.hz.toFixed(1)} Hz = ${g.ratio.toFixed(3)} × target, ` +
    (g.source === 'center' ? 'ratio measured by this head’s center hit.' : `ratio from ${g.n} earlier center hit${g.n > 1 ? 's' : ''} on this head.`);
}

const medianOf = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] * 0.5 + s[Math.ceil((s.length - 1) / 2)] * 0.5 : null; };
const geoMean = a => 2 ** (a.reduce((p, v) => p + Math.log2(v), 0) / a.length);

// Everything derived from the current readings of this head.
function stats() {
  const L = head().lugs, tol = S.settings.tolCents, n = L.length;
  const fresh = L.map(r => (r && !r.stale ? r.hz : null));
  const have = fresh.filter(v => v != null);
  // Reference for display: fresh readings, or the previous round while a new one starts.
  const pool = have.length ? have : L.filter(Boolean).map(r => r.hz);
  const med = pool.length ? medianOf(pool) : null;
  const devMed = fresh.map(v => (v == null ? null : D.cents(v, med)));
  const dm = devMed.filter(v => v != null);
  const spread = dm.length > 1 ? Math.max(...dm) - Math.min(...dm) : null;
  const even = have.length === n && spread != null && spread <= 2 * tol;
  const goal = lugGoal();
  const meanHz = have.length ? geoMean(have) : null;
  const offset = goal && meanHz ? D.cents(meanHz, goal.hz) : null;
  const h = head();
  // Switch to the pitch phase by itself once the lugs match and a goal exists.
  if (h.phase == null) h.phase = 'match';
  if (h.phase === 'match' && even && goal && !h.autoSwitched) { h.phase = 'pitch'; h.autoSwitched = true; save(); }
  const mode = h.phase === 'pitch' && goal ? 'pitch' : 'match';
  const refHz = mode === 'pitch' ? goal.hz : med;
  const dev = v => (v == null || refHz == null ? null : D.cents(v, refHz));
  const devs = fresh.map(dev);
  return { n, m: have.length, med, spread, even, goal, meanHz, offset, mode, refHz, devs, devMed, dev,
    inTune: devs.filter(v => v != null && Math.abs(v) <= tol).length };
}
// True when a lug was measured after the center hit: the hit no longer shows the head as it is.
// Its ratio, and so the lug goal, stays valid.
function centerOutdated() {
  const c = head().center;
  return !!c && head().lugs.some(r => r && r.t > c.t);
}
function lugDev(r) { return r ? stats().dev(r.hz) : null; }
function classOf(dev) {
  if (dev == null) return '';
  return Math.abs(dev) <= S.settings.tolCents ? 'ok' : dev < 0 ? 'flat' : 'sharp';
}
function action(dev) {
  if (dev == null) return '';
  const a = Math.abs(dev);
  if (a <= S.settings.tolCents) return stats().mode === 'pitch' ? 'on goal' : 'matches';
  const amt = a <= 15 ? 'a hair' : a <= 40 ? 'a little' : a <= 120 ? 'more' : 'a lot';
  return (dev < 0 ? 'tighten ' : 'loosen ') + amt;
}
// Next lug in star order that has no fresh reading, or null when the round is complete.
function nextInRound() {
  const L = head().lugs;
  return D.starOrder(L.length).find(i => !L[i] || L[i].stale) ?? null;
}
// Lug to fix first: the largest deviation. While matching, prefer lugs whose fix also moves
// the head toward the goal (tighten flat lugs when the head is low, loosen sharp ones when high).
function worstLug(st = stats()) {
  const tol = S.settings.tolCents;
  const out = st.devs.map((v, i) => ({ v, i })).filter(e => e.v != null && Math.abs(e.v) > tol);
  if (!out.length) return null;
  let pick = out;
  if (st.mode === 'match' && st.offset != null && Math.abs(st.offset) > tol) {
    const helpful = out.filter(e => Math.sign(e.v) === Math.sign(st.offset));
    if (helpful.length) pick = helpful;
  }
  return pick.reduce((a, b) => (Math.abs(b.v) > Math.abs(a.v) ? b : a)).i;
}
function adviceText() {
  const st = stats(), tol = S.settings.tolCents;
  const next = nextInRound();
  const otherHead = session().head === 'batter' ? 'reso' : 'batter';
  if (st.m < st.n) return `Mapping: ${st.m} of ${st.n} lugs measured. Tap lug ${next + 1} next.`;
  const w = worstLug(st);
  if (st.mode === 'match') {
    if (w != null) {
      const hint = st.offset != null && Math.abs(st.offset) > tol ? ` The head is ${Math.abs(Math.round(st.offset))} cents ${st.offset < 0 ? 'low' : 'high'}, so ${st.offset < 0 ? 'tightening the flat' : 'loosening the sharp'} lugs comes first.` : '';
      return `Match the lugs to each other: lug ${w + 1} is ${fmtC(st.devs[w])} cents from the others, ${action(st.devs[w])}. ` +
        `Keep tapping it while you turn.${hint} Start a new round when most are green.`;
    }
    return st.goal ? 'The lugs match. Switch to "Shift to pitch" to move them all to the lug goal.'
      : `The lugs match (spread ${Math.round(st.spread)} cents). Now hit the center to measure the pitch.`;
  }
  if (st.inTune === st.n) {
    if (st.goal.source === 'batterLugs') return 'Done: the reso lugs sit at their interval to the batter. Take the pad or hand off the reso, press Drum hit and hit the batter in the middle.';
    const c = head().center;
    const fresh = c && !centerOutdated();
    if (fresh && Math.abs(D.cents(c.hz, targetFund())) <= tol) return `Done: even and on pitch. Tune the ${otherHead} head.`;
    return 'All lugs are on the lug goal. Hit the center to confirm the pitch.';
  }
  if (st.spread <= 2 * tol && Math.abs(st.offset) > tol)
    return `Shift: the lugs match but are ${Math.abs(Math.round(st.offset))} cents ${st.offset < 0 ? 'low' : 'high'}. ` +
      `${st.offset < 0 ? 'Tighten' : 'Loosen'} every lug by the same small amount in star order until each reads about ${st.goal.hz.toFixed(1)} Hz` +
      (st.goal.source === 'batterLugs' ? ', then press Drum hit.' : ', then hit the center to confirm (optional before a drum hit).');
  return `Shift to the lug goal (${st.goal.hz.toFixed(1)} Hz): lug ${w + 1} is ${fmtC(st.devs[w])} cents off, ${action(st.devs[w])}.`;
}
// ---------------------------------------------------------------- step guide
// The recommended order, derived from the readings. It only suggests: every card and control
// stays usable in any order.
// One head's progress, read without changing the selected head or its phase.
function headEval(h) {
  const s = session(), keep = s.head;
  s.head = h;
  try {
    const L = head().lugs, tol = S.settings.tolCents;
    const fresh = L.map(r => (r && !r.stale ? r.hz : null)), have = fresh.filter(v => v != null);
    const all = have.length === L.length && L.length > 0;
    const med = have.length ? medianOf(have) : null;
    const dm = have.map(v => D.cents(v, med));
    const spread = all ? Math.max(...dm) - Math.min(...dm) : null;
    const goal = lugGoal();
    const off = goal && have.length ? D.cents(geoMean(have), goal.hz) : null;
    return { n: L.length, m: have.length, any: L.some(Boolean), all, spread, even: all && spread <= 2 * tol, goal, off,
      onGoal: all && !!goal && have.every(v => Math.abs(D.cents(v, goal.hz)) <= tol), center: head().center };
  } finally { s.head = keep; }
}
function steps() {
  const s = session(), tol = S.settings.tolCents;
  const b = headEval('batter'), r = headEval('reso');
  const dh = s.drumHit, note = D.midiToHz(s.targetMidi);
  const dhDev = dh && dh.mute === MUTE ? D.cents(dh.hz, note) : null;
  const dhFresh = dh && !['batter', 'reso'].some(h => s.heads[h].lugs.some(x => x && x.t > dh.t));
  const lugTxt = e => (e.m < e.n ? `${e.m} of ${e.n} lugs measured` : `spread ${Math.round(e.spread)} cents`);
  const offTxt = e => (e.off == null ? '' : `${Math.abs(Math.round(e.off))} cents ${e.off < 0 ? 'low' : 'high'}`);
  const list = [
    { label: 'Set up', done: b.any || r.any,
      todo: 'Pick the drum and target note, put the drum on its stand, pretension, and mute the reso with a pad or hand.' },
    { label: 'Match batter', done: b.even || b.onGoal,
      todo: `Batter, Match lugs: press New round and tap next to each lug, then even them out (${lugTxt(b)}).` },
    { label: 'Center hit', done: !!b.goal, opt: b.goal && b.goal.source === 'history' ? 'learned' : '',
      todo: 'Batter: hit the middle of the drum once, reso still muted. This sets the lug goal.' },
    { label: 'Batter to pitch', done: b.onGoal,
      todo: `Batter, Shift to pitch: turn every lug by the same amount until all are green${b.off != null && b.all ? ` (now ${offTxt(b)})` : ''}.` },
    { label: 'Reso', done: r.onGoal,
      todo: `Reso, batter muted: tap each lug and bring them to the reso goal${r.m ? ` (${r.all && r.off != null ? offTxt(r) : lugTxt(r)})` : ''}.` },
    { label: 'Drum hit', done: dhDev != null && dhFresh && Math.abs(dhDev) <= tol,
      todo: dhDev != null && dhFresh
        ? `Drum is ${Math.abs(Math.round(dhDev))} cents ${dhDev < 0 ? 'low' : 'high'}: follow the Whole drum card, then repeat steps 4 to 6.`
        : 'Take the pad or hand off, press Drum hit and hit the batter in the middle once.' },
  ];
  // Loop: once the drum has been hit, steps 4 to 6 repeat until it is on pitch.
  const cur = list.findIndex(x => !x.done);
  const here = s.head === 'reso' ? 4 : stats().mode === 'pitch' ? 3 : 1;
  return { list, cur, here };
}
// Go to a step: select its head and comparison, and scroll its card into view. Never listens
// by itself; the card's own button or the drawing does that.
function goStep(i) {
  const s = session();
  if (i >= 1 && i <= 4) {
    const h = i === 4 ? 'reso' : 'batter';
    if (s.head !== h) { s.head = h; if (cap.armed) disarm(); }
    if (i === 1) { head().phase = 'match'; head().autoSwitched = true; }
    if (i === 3 && lugGoal()) head().phase = 'pitch';
    save(); render();
  }
  if (i === 0) $('setupBox').open = true;
  const card = ['cardTarget', 'cardDrum', 'centerCard', 'cardDrum', 'cardDrum', 'drumCard'][i];
  $(card).scrollIntoView({ behavior: 'smooth', block: 'start' });
}
let setupFolded = null;
function renderSteps() {
  const { list, cur, here } = steps();
  const nav = $('steps');
  nav.textContent = '';
  list.forEach((x, i) => {
    const btn = document.createElement('button');
    btn.className = 'step' + (x.done ? ' done' : '') + (i === cur ? ' cur' : '') + (i === here ? ' here' : '');
    btn.title = (x.done ? 'Done. ' : i === cur ? 'Next. ' : '') + x.todo;
    btn.innerHTML = `<span class="n">${x.done ? '✓' : i + 1}</span><span class="l">${x.label}${x.opt ? `<span class="opt">${x.opt}</span>` : ''}</span>`;
    btn.onclick = () => goStep(i);
    nav.appendChild(btn);
  });
  // Set-up card: folds to one line once step 1 is done, once per drum, so the drawing sits
  // higher on the phone. Opening it again is the user's choice and is kept.
  const d = drum();
  $('setupSum').textContent = `${drumLabel(d)} · ${D.midiName(session().targetMidi)}`;
  if (list[0].done && setupFolded !== d.id) { $('setupBox').open = false; setupFolded = d.id; }
  if (!list[0].done) { $('setupBox').open = true; setupFolded = null; }
  const line = $('nextLine');
  line.classList.toggle('alldone', cur < 0);
  $('nextK').textContent = cur < 0 ? 'Done' : `Next · step ${cur + 1}`;
  $('nextText').textContent = cur < 0 ? 'The drum sounds the target note. Tune the next drum, or hit it again to check.' : list[cur].todo;
  $('nextGo').hidden = cur < 0 || cur === here && cur !== 0;
  $('nextGo').onclick = () => goStep(cur);
  // Highlight the card that holds the next step, and make its action the primary button.
  const nextCard = cur < 0 ? null : ['cardTarget', 'cardDrum', 'centerCard', 'cardDrum', 'cardDrum', 'drumCard'][cur];
  for (const id of ['cardTarget', 'cardDrum', 'centerCard', 'drumCard']) $(id).classList.toggle('next', id === nextCard);
  $('btnRound').classList.toggle('primary', nextCard === 'cardDrum' || nextCard == null);
  $('btnCenter').classList.toggle('primary', nextCard === 'centerCard');
  $('btnDrumHit').classList.toggle('primary', nextCard === 'drumCard');
  // Title of the lug card: which head, which comparison, which step.
  const st = here === 1 ? '2' : here === 3 ? '4' : '5';
  $('drumTitle').innerHTML = `<span class="badge">${st}</span>${session().head === 'reso' ? 'Reso' : 'Batter'} lugs · ${stats().mode === 'pitch' ? 'shift to pitch' : 'match'}`;
  $('centerTitle').innerHTML = `<span class="badge">3</span>Center hit · ${session().head}`;
}

const fmtC = v => {
  if (v == null) return '-';
  const r = Math.round(v);
  return (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r);
};

// ---------------------------------------------------------------- drawing
const C = 170, R_HOOP = 150, R_HEAD = 140, R_LUG = 120;
function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

function drawDrum() {
  const svg = $('drum');
  svg.textContent = '';
  const n = drum().lugs, L = head().lugs;
  el('circle', { cx: C, cy: C, r: R_HOOP, fill: 'none', stroke: css('--hoop'), 'stroke-width': 8 }, svg);
  el('circle', { cx: C, cy: C, r: R_HEAD, fill: css('--head'), stroke: css('--line'), 'stroke-width': 1 }, svg);
  const sugg = cap.armed ? null : (nextInRound() ?? worstLug());
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + 2 * Math.PI * i / n;
    const x = C + R_LUG * Math.cos(a), y = C + R_LUG * Math.sin(a);
    // Lug casing on the shell, outside the hoop.
    el('rect', { x: C + (R_HOOP + 9) * Math.cos(a) - 6, y: C + (R_HOOP + 9) * Math.sin(a) - 6, width: 12, height: 12, rx: 3,
      fill: css('--hoop'), transform: `rotate(${a * 180 / Math.PI + 90} ${C + (R_HOOP + 9) * Math.cos(a)} ${C + (R_HOOP + 9) * Math.sin(a)})` }, svg);
    const r = L[i];
    const dev = r ? lugDev(r) : null;
    const g = el('g', { class: 'lug' + (r && r.stale ? ' stale' : ''), role: 'button', 'aria-label': `Lug ${i + 1}` }, svg);
    const cls = classOf(dev);
    const fill = cls === 'ok' ? css('--ok') : cls === 'flat' ? css('--flat') : cls === 'sharp' ? css('--sharp') : css('--none');
    el('circle', { class: 'dot', cx: x, cy: y, r: 23, fill }, g);
    const t1 = el('text', { x, y: y + (r ? -2 : 5), 'text-anchor': 'middle', 'font-size': r ? 14 : 15, 'font-weight': 650, fill: '#fff' }, g);
    t1.textContent = r ? fmtC(dev) : String(i + 1);
    if (r) {
      const t2 = el('text', { x, y: y + 12, 'text-anchor': 'middle', 'font-size': 9, fill: '#fff' }, g);
      t2.textContent = dev != null && Math.abs(dev) > S.settings.tolCents ? (dev < 0 ? '↑ tighten' : '↓ loosen') : '✓';
    }
    if (cap.armed && cap.target === i) el('circle', { class: 'sel listening', cx: x, cy: y, r: 28 }, svg);
    else if (sugg === i) el('circle', { class: 'sugg', cx: x, cy: y, r: 28 }, svg);
    if (r) {
      // Lug number just inside the dot, toward the centre.
      const nx = C + (R_LUG - 36) * Math.cos(a), ny = C + (R_LUG - 36) * Math.sin(a) + 4;
      const tn = el('text', { x: nx, y: ny, 'text-anchor': 'middle', 'font-size': 11, fill: css('--muted') }, svg);
      tn.textContent = i + 1;
    }
    g.addEventListener('click', () => arm('lug', i));
    hoverTip(g, i);
  }
  // Centre target.
  const c = head().center;
  const cg = el('g', { class: 'lug' + (centerOutdated() ? ' stale' : ''), role: 'button', 'aria-label': 'Center hit' }, svg);
  const cdev = c ? D.cents(c.hz, targetFund()) : null;
  const cfill = c ? lugColor(cdev) : css('--card');
  el('circle', { cx: C, cy: C, r: 40, fill: cfill, stroke: c ? cfill : css('--accent'), 'stroke-width': 2, 'stroke-dasharray': c ? '' : '5 4' }, cg);
  const ct = el('text', { x: C, y: C + (c ? -6 : 4), 'text-anchor': 'middle', 'font-size': c ? 16 : 12, 'font-weight': 650, fill: c ? '#fff' : css('--accent') }, cg);
  ct.textContent = c ? D.hzToNote(c.hz).name : 'center';
  if (c) {
    const ct2 = el('text', { x: C, y: C + 8, 'text-anchor': 'middle', 'font-size': 10, fill: '#fff' }, cg);
    ct2.textContent = c.hz.toFixed(1) + ' Hz';
    const ct3 = el('text', { x: C, y: C + 22, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 650, fill: '#fff' }, cg);
    ct3.textContent = Math.abs(cdev) <= S.settings.tolCents ? '✓ on pitch' : cdev < 0 ? '↓ low' : '↑ high';
  }
  if (cap.armed && cap.target === 'center') el('circle', { class: 'sel listening', cx: C, cy: C, r: 46 }, svg);
  cg.addEventListener('click', () => arm('center'));
  hoverTip(cg, 'center');
}

// ---------------------------------------------------------------- reso relation controls
function fillResoSelect(sel) {
  if (sel.options.length) return;
  for (const p of RESO_PRESETS) {
    const o = document.createElement('option');
    o.value = p.key; o.textContent = p.label;
    sel.appendChild(o);
  }
}
function renderResoControls() {
  const d = drum();
  $('resoBox').hidden = false;  // a setup choice, shown for either head
  fillResoSelect($('resoSel'));
  const key = resoPreset(d);
  $('resoSel').value = key;
  $('resoCustom').hidden = key !== 'custom';
  $('resoCustom').value = Number(d.resoInterval) || 0;
  $('resoMeasured').checked = d.resoFromMeasured !== false;
  $('resoHint').textContent = RESO_PRESETS.find(p => p.key === key).hint +
    (d.resoFromMeasured !== false && !lugMean('batter') ? ' The batter’s lugs are not all measured yet, so the reso goal comes from the batter’s center hit or target note.' : '');
}
function setReso(key, custom) {
  const d = drum();
  d.resoPreset = key;
  const p = RESO_PRESETS.find(q => q.key === key);
  d.resoInterval = p.st != null ? p.st : Math.max(-12, Math.min(12, Math.round(Number(custom) || 0)));
  save(); render();
}

// ---------------------------------------------------------------- render
// Name, plus the size when the name does not already say it.
const drumLabel = d => (String(d.name).includes(`${d.size}"`) ? d.name : `${d.name} · ${d.size}"`);

function render() {
  $('tip').hidden = true;
  const d = drum(), s = session();
  const sel = $('drumSel');
  sel.textContent = '';
  for (const x of S.drums) {
    const o = document.createElement('option');
    o.value = x.id; o.textContent = `${drumLabel(x)} · ${x.lugs} lugs`;
    sel.appendChild(o);
  }
  sel.value = d.id;
  $('tNote').textContent = D.midiName(s.targetMidi);
  $('hBatter').classList.toggle('on', s.head === 'batter');
  $('hReso').classList.toggle('on', s.head === 'reso');
  const tf = targetFund();
  const st = stats();
  const bt = batterTarget();
  let headLine = bt.A != null
    ? `Drum note ${D.hzToNote(bt.note).name} ${bt.note.toFixed(1)} Hz with both heads open; batter alone (reso muted) ${bt.hz.toFixed(1)} Hz (${D.hzToNote(bt.hz).name}), ` +
      `${bt.source === 'hit' ? 'from the last drum hit' : `from ${bt.n} earlier drum hit${bt.n > 1 ? 's' : ''}`}.`
    : `Target fundamental ${tf.toFixed(1)} Hz (${D.hzToNote(tf).name}).`;
  if (s.head === 'reso') {
    const b = resoBase(), iv = Number(d.resoInterval) || 0;
    const ivTxt = iv ? `${iv > 0 ? '+' : '−'}${Math.abs(iv)} semitone${Math.abs(iv) === 1 ? '' : 's'}` : 'same pitch';
    headLine = st.goal && st.goal.source === 'batterLugs'
      ? `Reso lugs ${ivTxt === 'same pitch' ? 'at the same pitch as' : ivTxt + ' from'} the batter’s lugs.`
      : `Reso target ${D.hzToNote(tf).name} ${tf.toFixed(1)} Hz = batter ${b.source === 'measured' ? 'as measured' : 'target'} ` +
        `${b.hz.toFixed(1)} Hz, ${ivTxt}.`;
  }
  $('tInfo').textContent = `${headLine} ${goalText(st.goal)}`;
  renderResoControls();
  $('chkAuto').checked = !!S.settings.autoAdvance;
  $('mMatch').classList.toggle('on', st.mode === 'match');
  $('mPitch').classList.toggle('on', st.mode === 'pitch');
  $('mPitch').disabled = !st.goal;
  $('refInfo').textContent = st.refHz == null ? 'No readings yet.'
    : st.mode === 'pitch' ? `Numbers on the lugs: cents from the lug goal, ${st.refHz.toFixed(1)} Hz.`
      : `Numbers on the lugs: cents from the median of this head, ${st.refHz.toFixed(1)} Hz.`;
  drawDrum();

  const tol = S.settings.tolCents;
  $('sMean').textContent = st.offset != null ? fmtC(st.offset) : '?';
  $('sMean').className = 'v ' + (st.offset != null ? classOf(st.offset) : '');
  $('sMeanK').textContent = 'Head vs lug goal';
  $('sMeanU').textContent = st.goal ? 'cents, lug average' : 'needs a center hit';
  $('sSpread').textContent = st.spread != null ? st.spread.toFixed(0) : '-';
  $('sSpread').className = 'v ' + (st.spread != null ? (st.spread <= 2 * tol ? 'ok' : '') : '');
  $('sIn').textContent = st.m ? `${st.inTune}/${st.n}` : '-';
  $('sInK').textContent = st.mode === 'pitch' ? 'On goal' : 'Matching';
  $('sTol').textContent = `within ±${tol} cents`;
  $('advice').textContent = adviceText();

  const tb = $('lugRows');
  tb.textContent = '';
  head().lugs.forEach((r, i) => {
    const tr = document.createElement('tr');
    tr.className = 'clickable';
    const dev = r ? lugDev(r) : null;
    const vsMed = r && st.med ? D.cents(r.hz, st.med) : null;
    const toGoal = r && st.goal ? D.cents(r.hz, st.goal.hz) : null;
    const change = r && r.prevHz ? D.cents(r.hz, r.prevHz) : null;
    const cells = [
      String(i + 1) + (r && r.stale ? ' (old)' : ''),
      r ? r.hz.toFixed(1) : '-',
      vsMed != null ? fmtC(vsMed) : '-',
      toGoal != null ? fmtC(toGoal) : '-',
      change != null ? fmtC(change) : '',
      r ? action(dev) + (r.weak ? ' (weak tap)' : '') : 'not measured',
    ];
    const active = st.mode === 'pitch' ? 3 : 2;
    cells.forEach((c, k) => {
      const td = document.createElement('td');
      td.textContent = c;
      if (k === active || k === 5) td.className = classOf(dev);
      tr.appendChild(td);
    });
    tr.addEventListener('click', () => arm('lug', i));
    hoverTip(tr, i);
    tb.appendChild(tr);
  });
  renderCenter();
  renderDrumHit();
  renderSteps();
}

// Whole-drum card: the last drum hit and what to do with each head.
function renderDrumHit() {
  const dh = session().drumHit, out = $('drumOut'), tol = S.settings.tolCents;
  if (!dh) {
    out.className = 'muted';
    out.textContent = 'With the drum on its stand, both heads matched and the batter center hit once (reso under the pad or your hand), take the pad or hand off, press Drum hit and hit the batter in the middle once. Shows the drum’s note and how far to move every lug of each head. Repeat after each move until the drum is on pitch.';
    return;
  }
  if (dh.mute !== MUTE) {
    out.className = 'muted';
    out.textContent = `Last drum hit ${dh.hz.toFixed(1)} Hz was taken with the old towel mute, so its air term no longer applies. Hit the drum again.`;
    return;
  }
  const note = D.midiToHz(session().targetMidi), dev = D.cents(dh.hz, note);
  const lines = [];
  lines.push(Math.abs(dev) <= tol
    ? `<div class="verdict ok">✓ Drum on pitch</div>`
    : `<div class="verdict ${dev < 0 ? 'flat' : 'sharp'}">Drum ${dev < 0 ? '↓ low' : '↑ high'} by ${Math.abs(Math.round(dev))} cents</div>`);
  lines.push(`Drum (both heads open) <b>${D.hzToNote(dh.hz).name}</b> ${dh.hz.toFixed(1)} Hz, target ${D.hzToNote(note).name} ${note.toFixed(1)} Hz.`);
  const moved = ['batter', 'reso'].filter(h => session().heads[h].lugs.some(r => r && r.t > dh.t));
  if (moved.length) lines.push(`<span class="muted">The ${moved.join(' and ')} lugs were re-measured after this drum hit; hit the drum again to check the result.</span>`);
  if (dh.predHz) lines.push(`Model check: from the batter and ${dh.predN} earlier drum hit${dh.predN > 1 ? 's' : ''} the app expected ${dh.predHz.toFixed(1)} Hz; measured ${fmtC(dh.predErr)} cents from that.`);
  if (dh.A != null && D.mutedBatterFor(note, dh.A)) {
    // Recomputed from the stored air term, so changing the target note updates the advice.
    const gb = D.mutedBatterFor(note, dh.A), bs = D.cents(gb, dh.batterHz);
    Object.assign(dh, { batterGoal: gb, batterShift: bs, resoShift: dh.ivErr != null ? bs - dh.ivErr : null });
    const mv = (name, shift) => Math.abs(shift) <= tol
      ? `${name}: keep (within ${tol} cents).`
      : `${name}: <b>${shift > 0 ? 'raise' : 'lower'} every lug by about ${Math.abs(Math.round(shift))} cents</b>.`;
    lines.push(mv('Batter', dh.batterShift) + ` Muted center ${dh.batterHz.toFixed(1)} → ${gb.toFixed(1)} Hz (${D.hzToNote(gb).name})` +
      (dh.batterSource === 'lugs' ? ', worked out from its lugs because they changed after its last center hit.' : '.'));
    lines.push(dh.resoShift != null ? mv('Reso', dh.resoShift) + ' Its lug goal follows the batter’s lugs, so tune it after the batter.'
      : 'Reso: measure every lug of both heads to get its move; its lug goal follows the batter’s lugs.');
    if (dh.ivErr != null && Math.abs(dh.ivErr) > tol) lines.push(`<span class="muted">The reso lugs were ${Math.round(Math.abs(dh.ivErr))} cents ${dh.ivErr > 0 ? 'above' : 'below'} their interval to the batter’s lugs; the reso move includes that.</span>`);
    if (dh.batterShift > 300) lines.push(`<span class="sharp">That is a big raise.</span> The open drum sounds ${D.hzToNote(dh.hz).name} now. If you liked that sound, set the target note near it instead (− on the target card); the app then works out the muted batter pitch for it.`);
    lines.push(`Open drum vs batter alone at this hit: ${fmtC(D.cents(dh.hz, dh.batterHz))} cents (air in the shell: √A = ${Math.sqrt(Math.max(0, dh.A)).toFixed(0)} Hz)` +
      (dh.recorded ? `, recorded for this drum (${couplingHist().filter(e => e.mute === MUTE).length} with this mute so far).` : `, not recorded: ${dh.notRecorded}.`) +
      ' Next: reso under the pad or hand, <b>Shift to pitch</b> on the batter, then on the reso, then Drum hit again. A batter center hit in between is optional.');
  } else lines.push(`No move worked out: ${dh.notRecorded}.`);
  const gl = glideText(dh.view, false);
  if (gl) lines.push(gl);
  if (dh.decayS) lines.push(`Rings for about ${dh.decayS.toFixed(1)} s (time to fall 60 dB).`);
  if (dh.wobbleDb != null && dh.wobbleDb >= 2.5) lines.push(`Beating (${dh.wobbleDb.toFixed(1)} dB${dh.wobbleHz ? `, ~${dh.wobbleHz.toFixed(1)} beats/s` : ''}): the two heads may be fighting each other, or a head is uneven.`);
  if (dh.clipped) lines.push(`<span class="err">The hit clipped the microphone${dh.clipMs ? ` for ${dh.clipMs} ms` : ''}, into the part that is read: hit softer or move the phone away.</span>`);
  out.innerHTML = lines[0] + lines.slice(1).join('<br>');
  out.className = '';
}

function renderCenter() {
  const c = head().center, out = $('centerOut');
  if (!c) {
    out.className = 'muted';
    out.textContent = 'Tap the center of the drawing, then hit the middle of the drum once, with the other head under the gel pad or your hand. Shows whether the head is high or low, how long it rings and whether it wobbles.';
    return;
  }
  const tf = targetFund();
  const dev = D.cents(c.hz, tf);
  const tol = S.settings.tolCents;
  const lines = [];
  lines.push(Math.abs(dev) <= tol
    ? `<div class="verdict ok">✓ On pitch</div>`
    : `<div class="verdict ${dev < 0 ? 'flat' : 'sharp'}">${dev < 0 ? '↓ Too low' : '↑ Too high'} by ${Math.abs(Math.round(dev))} cents</div>`);
  if (centerOutdated()) lines.push('<span class="muted">Lugs were re-measured after this hit, so it shows the head as it was. Hit the center again to see where it is now.</span>');
  lines.push(`Measured <b>${D.hzToNote(c.hz).name}</b> ${c.hz.toFixed(1)} Hz, target ${D.hzToNote(tf).name} ${tf.toFixed(1)} Hz.`);
  if (c.ratio) {
    // Lugs scale with the fundamental, so the fix is the same number of cents on every lug.
    if (Math.abs(dev) > tol) lines.push(`${dev < 0 ? 'Raise' : 'Lower'} every lug by about ${Math.abs(Math.round(dev))} cents: lug goal ${(c.ratio * tf).toFixed(1)} Hz (lugs averaged ${c.lugMeanHz.toFixed(1)} Hz at this hit).`);
    lines.push(`Lug/center ratio at this hit: ${c.ratio.toFixed(3)}` +
      (c.recorded ? `, recorded for this head (${ratioHist().length} so far).` : `, not recorded: ${c.notRecorded}.`));
  } else {
    lines.push(`No lug goal from this hit: ${c.notRecorded || 'not all lugs were measured'}.` +
      (Math.abs(dev) > tol ? ` ${dev < 0 ? 'Tighten' : 'Loosen'} all lugs by the same amount, in star order.` : ''));
  }
  const gl = glideText(c.view, false);
  if (gl) lines.push(gl);
  if (c.decayS) lines.push(`Rings for about ${c.decayS.toFixed(1)} s (time to fall 60 dB).`);
  if (c.wobbleDb != null) {
    const w = c.wobbleDb;
    lines.push(w < 1 ? 'Steady decay, no audible wobble.'
      : w < 2.5 ? `Slight wobble (${w.toFixed(1)} dB${c.wobbleHz ? `, ~${c.wobbleHz.toFixed(1)} beats/s` : ''}). Lugs are a little uneven.`
        : `<span class="sharp">Clear beating</span> (${w.toFixed(1)} dB${c.wobbleHz ? `, ~${c.wobbleHz.toFixed(1)} beats/s` : ''}). Tension is uneven: re-map the lugs.`);
  }
  if (c.overtone) {
    lines.push(c.overtone.db > -6
      ? `<span class="sharp">Strong overtone</span> at ${c.overtone.hz.toFixed(0)} Hz, ${c.overtone.db.toFixed(0)} dB vs the fundamental.`
      : `Strongest overtone ${c.overtone.hz.toFixed(0)} Hz at ${c.overtone.db.toFixed(0)} dB vs the fundamental.`);
  }
  if (c.clipped) lines.push(`<span class="err">The hit clipped the microphone${c.clipMs ? ` for ${c.clipMs} ms` : ''}, into the part that is read: hit softer or move the phone away.</span>`);
  out.innerHTML = lines[0] + lines.slice(1).join('<br>');
  out.className = '';
}

// Ratio of this head's lugs to a center hit at hz. Needs every lug freshly measured; it is
// recorded for future sessions only when the lugs match within 4x tolerance and the
// center note does not beat, since an uneven head has no single lug pitch.
function centerRatio(hz, wobbleDb) {
  const st = stats(), tol = S.settings.tolCents;
  if (st.m < st.n) return { ratio: null, notRecorded: `only ${st.m} of ${st.n} lugs measured in this round` };
  const ratio = st.meanHz / hz;
  if (!(ratio > 0.8 && ratio < 4)) return { ratio: null, notRecorded: `lug/center ratio ${ratio.toFixed(2)} is implausible, probably a wrong peak` };
  const out = { ratio, lugMeanHz: st.meanHz, spread: st.spread, recorded: false };
  if (st.spread > 4 * tol) out.notRecorded = `lugs ${Math.round(st.spread)} cents apart, more than ${4 * tol}`;
  else if (wobbleDb != null && wobbleDb >= 2.5) out.notRecorded = 'the center note beats';
  else {
    ratioHist().push({ r: Math.round(ratio * 10000) / 10000, t: Date.now(), spread: Math.round(st.spread), centerHz: Math.round(hz * 100) / 100, mute: MUTE });
    out.recorded = true;
  }
  return out;
}

// ---------------------------------------------------------------- spectrum views
function lugColor(dev) {
  const c = classOf(dev);
  return css(c === 'ok' ? '--ok' : c === 'flat' ? '--flat' : c === 'sharp' ? '--sharp' : '--accent');
}
function highLow(dev) {
  if (Math.abs(dev) <= S.settings.tolCents) return 'on pitch';
  return `${Math.abs(Math.round(dev))} cents too ${dev < 0 ? 'low' : 'high'}`;
}

const TICKS = [20, 30, 40, 50, 60, 80, 100, 150, 200, 300, 400, 500, 600, 800, 1000, 1500, 2000, 3000, 4000, 6000];
// Draws a spectrum view (dsp.js makeView, or a live one) on a log-frequency axis.
// o: { small, w, h, yMin, yMax, live, target (Hz), color (chosen peak) }
function drawSpectrum(svg, v, o = {}) {
  const W = o.w || 520, H = o.h || 230, small = !!o.small;
  const L = small ? 6 : 38, R = 8, T = small ? 6 : 18, B = small ? 16 : 26;
  const yMin = o.yMin ?? -60, yMax = o.yMax ?? 0;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.textContent = '';
  const X = hz => L + (W - L - R) * Math.log(hz / v.lo) / Math.log(v.hi / v.lo);
  const Y = db => T + (H - T - B) * (yMax - Math.max(yMin, Math.min(yMax, db))) / (yMax - yMin);
  if (v.bandLo) {
    const a = X(Math.max(v.lo, v.bandLo)), b = X(Math.min(v.hi, v.bandHi));
    el('rect', { class: 'band', x: a, y: T, width: Math.max(0, b - a), height: H - T - B }, svg);
  }
  let lastX = -1e9;
  for (const t of TICKS) {
    if (t < v.lo || t > v.hi) continue;
    const x = X(t);
    if (x - lastX < (small ? 30 : 38)) continue;
    lastX = x;
    el('line', { class: 'grid', x1: x, x2: x, y1: T, y2: H - B }, svg);
    el('text', { x, y: H - B + (small ? 12 : 14), 'text-anchor': 'middle' }, svg).textContent = t >= 1000 ? t / 1000 + 'k' : t;
  }
  for (let d = yMax; d >= yMin; d -= small ? 30 : 20) {
    const y = Y(d);
    el('line', { class: 'grid', x1: L, x2: W - R, y1: y, y2: y }, svg);
    if (!small) el('text', { x: L - 4, y: y + 4, 'text-anchor': 'end' }, svg).textContent = d;
  }
  if (!small) {
    el('text', { x: L - 4, y: T - 6, 'text-anchor': 'end' }, svg).textContent = o.live ? 'dBFS' : 'dB';
    el('text', { x: W - R, y: H - 2, 'text-anchor': 'end' }, svg).textContent = 'Hz';
  }
  const path = v.pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
  const first = v.pts[0], last = v.pts[v.pts.length - 1];
  el('path', { class: 'area', d: `${path}L${X(last[0]).toFixed(1)},${Y(yMin)}L${X(first[0]).toFixed(1)},${Y(yMin)}Z` }, svg);
  el('path', { class: 'curve' + (o.live ? ' live' : ''), d: path }, svg);
  if (o.target && o.target > v.lo && o.target < v.hi) {
    const x = X(o.target);
    el('line', { class: 'tline', x1: x, x2: x, y1: T, y2: H - B }, svg);
    if (!small) el('text', { x: x + 3, y: H - B - 6 }, svg).textContent = o.targetLabel || 'target';
  }
  if (!small && v.refHz && v.refHz > v.lo && v.refHz < v.hi) {
    const x = X(v.refHz);
    el('line', { class: 'rline', x1: x, x2: x, y1: T, y2: H - B }, svg);
    el('text', { x: x + 3, y: H - B - 18 }, svg).textContent = v.refFrom === 'previous round' ? 'last round' : 'other lugs';
  }
  if (o.live || !v.chosen) return;
  for (const p of v.peaks || []) {
    if (Math.abs(p.hz - v.chosen) < 0.01 || p.hz < v.lo || p.hz > v.hi) continue;
    el('circle', { class: 'pk', cx: X(p.hz), cy: Y(p.db), r: small ? 2.5 : 4 }, svg);
  }
  const x = X(v.chosen), y = Y(0);
  // Still gliding: the spectrum peak is sharp of the reading, which is where the tracked peak
  // settles. Both are drawn, so the difference is visible.
  const gliding = v.settledHz && Math.abs(D.cents(v.chosen, v.settledHz)) >= 2;
  if (gliding && v.settledHz > v.lo && v.settledHz < v.hi) {
    const xr = X(v.settledHz);
    el('line', { x1: xr, x2: xr, y1: T, y2: H - B, stroke: o.color || css('--accent'), 'stroke-width': 2 }, svg);
    if (!small) {
      const right = xr > W * 0.72;
      el('text', { class: 'chl', x: xr + (right ? -6 : 6), y: T + 34, 'text-anchor': right ? 'end' : 'start' }, svg).textContent = `reading ${v.settledHz.toFixed(1)} Hz (settled)`;
    }
  }
  el('circle', { class: 'ch', cx: x, cy: y, r: small ? 4.5 : 6.5, fill: o.color || css('--accent') }, svg);
  if (!small) {
    const right = x > W * 0.72;
    el('text', { class: 'chl', x: x + (right ? -10 : 10), y: y + 4, 'text-anchor': right ? 'end' : 'start' }, svg).textContent =
      gliding ? `peak ${v.chosen.toFixed(1)} Hz (still gliding)` : `chosen ${v.chosen.toFixed(1)} Hz`;
  }
}

// Pitch of the chosen peak over time, in cents from the settled pitch, with the point the
// reading starts from. Hidden when the view has no track (live view, old readings).
function drawTrack(svg, v) {
  svg.hidden = !(v && v.track && v.track.length > 1);
  if (svg.hidden) return;
  const W = 520, H = 110, L = 38, R = 8, T = 14, B = 22;
  svg.textContent = '';
  const tr = v.track, tMax = Math.max(tr[tr.length - 1][0], v.settleMs + 20);
  const cMax = Math.max(10, ...tr.map(p => p[1])) + 3, cMin = Math.min(-5, ...tr.map(p => p[1]));
  const X = ms => L + (W - L - R) * ms / tMax;
  const Y = c => T + (H - T - B) * (cMax - c) / (cMax - cMin);
  const extrap = v.model && v.model !== 'flat';
  if (!extrap) el('rect', { x: L, y: T, width: Math.max(0, X(v.settleMs) - L), height: H - T - B, fill: css('--line'), 'fill-opacity': 0.5 }, svg);
  el('line', { class: 'grid', x1: L, x2: W - R, y1: Y(0), y2: Y(0) }, svg);
  el('text', { x: L - 4, y: Y(0) + 4, 'text-anchor': 'end' }, svg).textContent = '0';
  el('text', { x: L - 4, y: T + 4, 'text-anchor': 'end' }, svg).textContent = '+' + Math.round(cMax);
  for (let ms = 0; ms <= tMax; ms += 100) el('text', { x: X(ms), y: H - 6, 'text-anchor': 'middle' }, svg).textContent = ms;
  el('text', { x: W - R, y: H - 6, 'text-anchor': 'end' }, svg).textContent = 'ms';
  el('path', { class: 'curve', d: tr.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('') }, svg);
  if (extrap) {
    el('text', { x: W - R, y: T + 8, 'text-anchor': 'end' }, svg).textContent = '0 = settled note (extrapolated)';
  } else {
    el('line', { class: 'tline', x1: X(v.settleMs), x2: X(v.settleMs), y1: T, y2: H - B }, svg);
    const right = X(v.settleMs) > W * 0.7;
    el('text', { x: X(v.settleMs) + (right ? -4 : 4), y: T + 20, 'text-anchor': right ? 'end' : 'start' }, svg).textContent = `read from ${v.settleMs} ms`;
  }
  el('text', { x: L + 4, y: T + 8 }, svg).textContent = 'pitch vs settled (cents)';
}
// One line on the glide of a hit, or '' when there is none worth mentioning.
function glideText(v, isLug) {
  if (!v || v.glideCents == null) return '';
  const g = Math.round(v.glideCents);
  const tip = isLug && g > 25 ? ' Tap lighter for a steadier note.' : '';
  if (v.model && v.model !== 'flat') {
    const left = Math.round(v.leftCents || 0);
    return `Pitch started ${Math.abs(g)} cents ${g > 0 ? 'sharp' : 'flat'} and was still ${Math.abs(left)} cents ${left >= 0 ? 'sharp' : 'flat'} ` +
      `when the ring faded; settled pitch ${v.modelWhy}.` + tip;
  }
  if (Math.abs(g) < 3) return `Pitch steady from the hit; read from ${v.settleMs} ms.`;
  return `Pitch started ${Math.abs(g)} cents ${g > 0 ? 'sharp' : 'flat'} and settled; read from ${v.settleMs} ms after the hit.` + tip;
}

// Side panel: live spectrum while listening, then the evaluated spectrum of each hit.
const panel = { showingResult: false, timer: 0 };
function panelState(text, live) { const e = $('pState'); e.textContent = text; e.className = 'muted' + (live ? ' live' : ''); }

// What a reading is compared to: the target fundamental for the center hit; for a lug the
// lug goal (pitch phase) or the head's median (match phase), or nothing before any reading.
function refFor(target) {
  if (target === 'center') return { hz: targetFund(), label: 'target' };
  if (target === 'drum') return { hz: D.midiToHz(session().targetMidi), label: 'drum target' };
  const st = stats();
  if (st.refHz == null) return null;
  return st.mode === 'pitch' ? { hz: st.refHz, label: 'lug goal' } : { hz: st.refHz, label: 'median' };
}
// Centre of the lug search band (not a target): the other lugs, else the lug goal, else
// 1.6 x the target fundamental. The band reaches 0.4-2.5x of this, wide enough for any
// lug/center ratio seen on drums so far.
function lugSearchCentre(others) {
  if (others.length >= 1) return medianOf(others);
  const g = lugGoal();
  return g ? g.hz : targetFund() * 1.6;
}

function showResult(target, v) {
  panel.showingResult = true;
  const isC = isWhole(target);
  const ref = refFor(target);
  const hz = v.settledHz || v.chosen; // reading: extrapolated settled pitch when the hit was still gliding
  const dev = ref ? D.cents(hz, ref.hz) : null;
  $('pTitle').textContent = `Evaluated spectrum · ${nameOf(target)}`;
  drawSpectrum($('pSvg'), v, { target: ref && ref.hz, targetLabel: ref && ref.label, color: lugColor(dev) });
  drawTrack($('pTrack'), v);
  const near = hz => Math.abs(hz - v.chosen) < 0.01;
  const rows = (v.peaks || []).slice().sort((a, b) => a.hz - b.hz).map(p => {
    const tag = near(p.hz) ? (Math.abs(D.cents(v.chosen, hz)) >= 2 ? '● chosen mode, peak still gliding' : '● chosen') : v.overtoneHz && Math.abs(p.hz - v.overtoneHz) < 0.05 ? 'strongest overtone' : '';
    const pd = ref ? D.cents(p.hz, ref.hz) : null;
    return `<tr class="${near(p.hz) ? 'chosen' : ''}"><td>${tag}</td><td>${p.hz.toFixed(1)}</td><td>${p.db.toFixed(1)}</td>` +
      `<td class="${near(p.hz) ? classOf(pd) : ''}">${pd != null && Math.abs(pd) < 1200 ? fmtC(pd) : ''}</td></tr>`;
  }).join('');
  const vs = ref ? `, <span class="${classOf(dev)}">${isC ? highLow(dev) : fmtC(dev) + ' cents'}</span> vs ${ref.label} ${ref.hz.toFixed(1)} Hz` : '';
  $('pInfo').innerHTML =
    `<div>Reading <b>${hz.toFixed(1)} Hz</b> (${D.hzToNote(hz).name})${vs}. Peak rule: ${v.why}. ${glideText(v, !isC)}` +
    (Math.abs(D.cents(v.chosen, hz)) >= 2
      ? ` <b>Why the peak and the reading differ:</b> the spectrum is an average over the ring while the head was still gliding, so its peak (${v.chosen.toFixed(1)} Hz) sits ${fmtC(D.cents(v.chosen, hz))} cents from the note the head settles to. The reading (solid line) is that settled note: the same peak, followed in the pitch plot below and extended to where its glide ends.`
      : '') +
    (v.ringMs != null ? ` <span class="muted">Ring above the noise: ${v.ringMs} ms${v.peakDb != null ? `, input peak ${v.peakDb.toFixed(0)} dBFS` : ''}.</span>` : '') + `</div>` +
    `<div class="row" style="margin:6px 0"><button id="btnSaveRec" type="button"${cap.last ? '' : ' disabled'} title="Download the last recording as a WAV file, to share for checking the analysis">Save last recording (WAV)</button></div>` +
    `<table class="peaks"><thead><tr><th>Peak</th><th>Hz</th><th>dB</th><th>cents vs ${ref ? ref.label : '-'}</th></tr></thead><tbody>${rows}</tbody></table>` +
    `<div class="muted" style="margin-top:4px">Shaded: band searched for the ${isC ? 'fundamental' : 'lug pitch'}.${ref ? ` Dashed: ${ref.label}.` : ''}` +
    `${Math.abs(D.cents(v.chosen, hz)) >= 2 ? ' Solid line: the reading.' : ''}${v.refHz ? ` Dotted: median of the ${v.refFrom === 'previous round' ? 'previous round' : 'other lugs'} at the time of the tap.` : ''} dB relative to the chosen peak.</div>`;
  $('btnSaveRec').onclick = saveRecording;
}

// The last capture as a 32-bit float WAV download, for checking the analysis on real hits.
function saveRecording() {
  const L = cap.last;
  if (!L) return;
  const n = L.x.length, buf = new ArrayBuffer(44 + n * 4), dv = new DataView(buf);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 3, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, L.sr, true); dv.setUint32(28, L.sr * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 32, true);
  str(36, 'data'); dv.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) dv.setFloat32(44 + i * 4, L.x[i], true);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  a.download = L.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function startLive() { if (!panel.timer) liveTick(); }
function stopLive() { clearTimeout(panel.timer); panel.timer = 0; }
function liveTick() {
  panel.timer = 0;
  if (!cap.armed || !cap.ctx) return;
  if (!panel.showingResult) drawLive();
  panel.timer = setTimeout(liveTick, 70);
}
// Last ~85 ms of audio, in dB of full scale (a full-scale sine reads 0 dBFS).
function drawLive() {
  const n = 4096;
  if (cap.total < n) return;
  const spec = D.spectrum(extract(cap.total - n, n), cap.sr, 0, n, 8192);
  const isC = cap.target === 'center';
  const ref = refFor(cap.target);
  const others = head().lugs.filter((r, k) => r && !r.stale && k !== cap.target).map(r => r.hz);
  const c = isC ? targetFund() : lugSearchCentre(others);
  const bandLo = isC ? c * 0.6 : Math.max(30, c / 2.5), bandHi = isC ? c * 1.6 : c * 2.5;
  const lo = Math.max(20, bandLo / 1.25), hi = isC ? bandHi * 4 : bandHi * 1.25;
  const v = { lo, hi, bandLo, bandHi, pts: D.spectrumView(spec, lo, hi, n / 4, 140) };
  drawSpectrum($('pSvg'), v, { live: true, yMin: -100, yMax: 0, target: ref && ref.hz, targetLabel: ref && ref.label });
}

// Hover tooltip with the stored spectrum of a lug or the center hit (mouse only).
function hoverTip(node, target) {
  node.addEventListener('pointerenter', e => showTip(e, target));
  node.addEventListener('pointermove', moveTip);
  node.addEventListener('pointerleave', () => { $('tip').hidden = true; });
}
function showTip(e, target) {
  if (e.pointerType && e.pointerType !== 'mouse') return;
  const isC = target === 'center';
  const rec = isC ? head().center : head().lugs[target];
  const tip = $('tip');
  const label = isC ? 'Center hit' : `Lug ${target + 1}`;
  if (!rec) {
    tip.innerHTML = `<b>${label}</b>: not measured yet. Click to listen.`;
  } else {
    const ref = refFor(target), dev = ref ? D.cents(rec.hz, ref.hz) : null;
    const vs = ref ? ` · <span class="${classOf(dev)}">${isC ? highLow(dev) : `${fmtC(dev)} cents vs ${ref.label}`}</span>` : '';
    tip.innerHTML = `<b>${label}</b> · ${rec.hz.toFixed(1)} Hz${vs}` +
      `${rec.stale ? ' (previous round)' : ''}<svg class="spec"></svg><div class="muted">${rec.view ? 'Chosen: ' + rec.view.why : 'No spectrum stored for this reading.'}</div>`;
    if (rec.view) drawSpectrum(tip.querySelector('svg'), rec.view, { small: true, w: 280, h: 110, target: ref && ref.hz, color: lugColor(dev) });
  }
  tip.hidden = false;
  moveTip(e);
}
function moveTip(e) {
  const tip = $('tip');
  if (tip.hidden) return;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let x = e.clientX + 16, y = e.clientY + 16;
  if (x + w > innerWidth - 8) x = e.clientX - w - 16;
  if (y + h > innerHeight - 8) y = e.clientY - h - 16;
  tip.style.left = Math.max(8, x) + 'px';
  tip.style.top = Math.max(8, y) + 'px';
}

// ---------------------------------------------------------------- audio
const cap = { armed: false, target: null, ctx: null, sr: 48000, ring: null, write: 0, total: 0,
  recent: [], trigAt: null, quietNeeded: false, wantSamples: 0 };

const WORKLET = `class TapCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === 1024) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('tap-capture', TapCapture);`;

async function startMic() {
  if (cap.ctx) { if (cap.ctx.state !== 'running') await cap.ctx.resume(); return; }
  if (!window.isSecureContext || !navigator.mediaDevices) throw new Error('The microphone needs https or http://localhost.');
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  if (S.settings.micId) audio.deviceId = { exact: S.settings.micId };
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio }); } catch (e) {
    if (!S.settings.micId || e.name !== 'OverconstrainedError') throw e;
    // The chosen microphone is gone (unplugged): fall back to the default one.
    delete audio.deviceId; S.settings.micId = ''; save();
    stream = await navigator.mediaDevices.getUserMedia({ audio });
  }
  cap.stream = stream;
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  await ctx.resume();
  cap.ctx = ctx; cap.sr = ctx.sampleRate;
  cap.ring = new Float32Array(Math.round(ctx.sampleRate * 4));
  const src = ctx.createMediaStreamSource(stream);
  const mute = ctx.createGain(); mute.gain.value = 0; mute.connect(ctx.destination);
  if (ctx.audioWorklet) {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(ctx, 'tap-capture');
    node.port.onmessage = e => onChunk(e.data);
    src.connect(node); node.connect(mute);
  } else {
    const sp = ctx.createScriptProcessor(2048, 1, 1);
    sp.onaudioprocess = e => onChunk(new Float32Array(e.inputBuffer.getChannelData(0)));
    src.connect(sp); sp.connect(mute);
  }
}

// Release the microphone, so the next startMic opens the one chosen in the settings.
function stopMic() {
  if (cap.stream) cap.stream.getTracks().forEach(t => t.stop());
  if (cap.ctx && cap.ctx.close) cap.ctx.close();
  cap.stream = null; cap.ctx = null;
}
// Settings: list the audio inputs. Names appear only after the microphone was allowed once.
async function fillMics() {
  const sel = $('sMic');
  sel.textContent = '';
  const add = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); };
  add('', 'System default');
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId !== 'default'); } catch (e) { /* none listed */ }
  devs.forEach((d, i) => add(d.deviceId, d.label || `Microphone ${i + 1}`));
  sel.value = devs.some(d => d.deviceId === S.settings.micId) ? S.settings.micId : '';
  const tr = cap.stream && cap.stream.getAudioTracks()[0], st = tr && tr.getSettings ? tr.getSettings() : {};
  $('sMicInfo').textContent = tr
    ? `In use: ${tr.label || 'microphone'}${st.sampleRate ? `, ${(st.sampleRate / 1000).toFixed(st.sampleRate % 1000 ? 1 : 0)} kHz` : ''}. ` +
      'A Bluetooth headset microphone usually records at 16 kHz with voice processing in the headset itself; a wired or USB microphone is the better test.'
    : devs.some(d => d.label) ? 'Not open yet: it opens on the next tap you arm.' : 'Names show after you allow the microphone once (arm any lug).';
}
$('sMic').onchange = async e => {
  S.settings.micId = e.target.value; save();
  const wasArmed = cap.armed, target = cap.target;
  stopMic();
  if (wasArmed) await arm(target === 'center' || target === 'drum' ? target : 'lug', typeof target === 'number' ? target : undefined);
  fillMics();
};

// Called for every block of samples. Keeps a 4 s ring buffer, a noise floor (20th
// percentile of the last ~1 s of block RMS), and fires a capture on a tap.
function onChunk(x) {
  const N = cap.ring.length;
  let peak = 0, ss = 0;
  for (let i = 0; i < x.length; i++) {
    cap.ring[(cap.write + i) % N] = x[i];
    const a = Math.abs(x[i]); if (a > peak) peak = a; ss += x[i] * x[i];
  }
  const blockStart = cap.total;
  cap.write = (cap.write + x.length) % N;
  cap.total += x.length;
  meter(peak);

  const rms = Math.sqrt(ss / x.length);
  const thr = Math.max(trigLevel(), 8 * floorRms());
  if (cap.trigAt == null) { cap.recent.push(rms); if (cap.recent.length > 48) cap.recent.shift(); }
  if (!cap.armed) return;
  if (cap.trigAt == null) {
    if (cap.quietNeeded) { if (peak < thr * 0.5) cap.quietNeeded = false; return; }
    if (peak >= thr) {
      let k = 0; while (k < x.length && Math.abs(x[k]) < thr) k++;
      cap.trigAt = blockStart + k;
      setStatus('Got it, recording…');
      panel.showingResult = false;
      $('pTitle').textContent = `Live spectrum · ${nameOf(cap.target)}`;
      $('pInfo').textContent = '';
      $('pTrack').hidden = true;
      panelState(`Tap detected on ${nameOf(cap.target)}: recording ${(cap.wantSamples / cap.sr).toFixed(1)} s…`, true);
    }
    return;
  }
  if (cap.total >= cap.trigAt + cap.wantSamples) finishCapture();
}
// Peak level a tap must reach to start a recording, linear full scale (set with the Trigger
// level slider, in dBFS). Older settings carried a sensitivity factor on 0.015 instead.
const TRIG_DEFAULT_DB = -36;
function trigDb() {
  const t = S.settings.trigDb;
  if (Number.isFinite(t)) return t;
  const sens = Number(S.settings.sensitivity);
  return sens > 0 ? Math.round(20 * Math.log10(0.015 / sens)) : TRIG_DEFAULT_DB;
}
const trigLevel = () => 10 ** (trigDb() / 20);
function showTrig() {
  const db = trigDb();
  $('sTrig').value = String(db);
  $('sTrigOut').textContent = `${db} dB`;
  $('meterThr').style.left = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
}
$('sTrig').oninput = e => { S.settings.trigDb = Number(e.target.value); delete S.settings.sensitivity; showTrig(); };
$('sTrig').onchange = () => save();
showTrig();
function floorRms() {
  if (cap.recent.length < 5) return 0.002;
  const s = [...cap.recent].sort((a, b) => a - b);
  return s[Math.floor(s.length * 0.2)];
}
function extract(startAbs, len) {
  const N = cap.ring.length, out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = cap.ring[(((startAbs + i) % N) + N) % N];
  return out;
}

let meterRaf = 0, meterPeak = 0;
function meter(p) {
  meterPeak = Math.max(meterPeak, p);
  if (meterRaf) return;
  meterRaf = requestAnimationFrame(() => {
    const db = 20 * Math.log10(meterPeak + 1e-9);
    $('meter').firstElementChild.style.width = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
    $('meter').classList.toggle('hot', meterPeak > 0.95);
    meterPeak = 0; meterRaf = 0;
  });
}

function setStatus(t, isErr) { const s = $('statusText'); s.textContent = t; s.className = 'grow ' + (isErr ? 'err' : 'muted'); }

const nameOf = target => (target === 'center' ? 'center hit' : target === 'drum' ? 'drum hit (both heads open)' : `lug ${target + 1}`);
const isWhole = target => target === 'center' || target === 'drum';

async function arm(kind, i) {
  try { await startMic(); } catch (e) { setStatus('Microphone not available: ' + (e.message || e.name), true); return; }
  cap.armed = true;
  cap.target = kind === 'center' || kind === 'drum' ? kind : i;
  cap.trigAt = null;
  cap.quietNeeded = true;
  cap.wantSamples = Math.round(cap.sr * D.RECORD_S[isWhole(kind) ? 'center' : 'lug']);
  $('btnStop').hidden = false;
  setStatus(kind === 'center' ? 'Listening: hit the center of the drum once.' : kind === 'drum' ? 'Listening: take the pad or hand off the reso and hit the batter in the middle once.' : `Listening: tap next to lug ${i + 1}.`);
  panelWaiting();
  startLive();
  keepAwake(true);
  render();
}
function disarm(msg) {
  cap.armed = false; cap.target = null; cap.trigAt = null;
  keepAwake(false);
  $('btnStop').hidden = true;
  stopLive();
  if (msg) setStatus(msg);
  if (!panel.showingResult) panelState('Not listening.');
  render();
}

// Panel while waiting for a tap: the target's last reading if it has one, else the live view.
function panelWaiting() {
  const rec = cap.target === 'center' ? head().center : cap.target === 'drum' ? session().drumHit : head().lugs[cap.target];
  if (rec && rec.view) {
    showResult(cap.target, rec.view);
    panelState(`Listening for ${nameOf(cap.target)}. Showing its last reading until you tap.`, true);
  } else {
    panel.showingResult = false;
    $('pTitle').textContent = `Live spectrum · ${nameOf(cap.target)}`;
    $('pInfo').textContent = '';
    $('pTrack').hidden = true;
    panelState(`Listening for ${nameOf(cap.target)}: waiting for a tap.`, true);
  }
}

function finishCapture() {
  const pre = Math.round(0.03 * cap.sr);
  const x = extract(cap.trigAt - pre, pre + cap.wantSamples);
  const target = cap.target;
  { // Keep the raw capture for "Save last recording".
    const d = drum(), ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const what = target === 'center' ? 'center' : target === 'drum' ? 'drum' : `lug${target + 1}`;
    const safe = String(d.name).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    cap.last = { x: Float32Array.from(x), sr: cap.sr, name: `drumtuner_${safe}_${target === 'drum' ? 'both' : session().head}_${what}_${ts}.wav` };
  }
  cap.trigAt = null;
  cap.quietNeeded = true;
  const tf = targetFund();
  const h = head();
  panelState(`Evaluating ${nameOf(target)}…`, true);
  if (target === 'drum') {
    const note = D.midiToHz(session().targetMidi);
    const r = D.analyseCenterHit(x, cap.sr, { expectedHz: note });
    if (r.view) showResult('drum', r.view);
    if (!r.ok) {
      setStatus(`No clear note (${r.reason}). Hit again.`, true);
      panelState(`Rejected: ${r.reason}. Still listening, hit again.`, true);
      return;
    }
    session().drumHit = { hz: r.hz, decayS: r.decayS, wobbleDb: r.wobbleDb, wobbleHz: r.wobbleHz, clipped: r.clipped, clipMs: r.clipMs, t: Date.now(), view: r.view, ...drumPlan(r.hz) };
    save();
    disarm(`Drum: ${D.hzToNote(r.hz).name}, ${r.hz.toFixed(1)} Hz, ${highLow(D.cents(r.hz, note))}.`);
    panelState(`Evaluated the drum hit: ${highLow(D.cents(r.hz, note))}.`);
    return;
  }
  if (target === 'center') {
    const r = D.analyseCenterHit(x, cap.sr, { expectedHz: tf });
    if (r.view) showResult('center', r.view);
    if (!r.ok) {
      setStatus(`No clear note (${r.reason}). Hit again.`, true);
      panelState(`Rejected: ${r.reason}. Still listening, hit again.`, true);
      return;
    }
    h.center = { hz: r.hz, decayS: r.decayS, wobbleDb: r.wobbleDb, wobbleHz: r.wobbleHz, overtone: r.overtone, clipped: r.clipped, clipMs: r.clipMs, t: Date.now(), view: r.view,
      ...centerRatio(r.hz, r.wobbleDb) };
    save();
    const dev = D.cents(r.hz, tf);
    disarm(`Center: ${D.hzToNote(r.hz).name}, ${r.hz.toFixed(1)} Hz, ${highLow(dev)}.`);
    panelState(`Evaluated the center hit: ${highLow(dev)}.`);
    return;
  }
  // Reference: median of this head's other fresh readings, so all lugs follow the same mode.
  // At the start of a round (fewer than two fresh lugs) the previous round's readings, this
  // lug's own included, stand in, so the first taps follow the same mode as before.
  const fresh = h.lugs.filter((r, k) => r && !r.stale && k !== target).map(r => r.hz);
  const old = h.lugs.filter(r => r && r.stale).map(r => r.hz);
  const fromOld = fresh.length < 2 && old.length >= 2;
  const others = (fromOld ? old : fresh).sort((a, b) => a - b);
  const refHz = others.length >= 2 ? medianOf(others) : undefined;
  const r = D.analyseLugTap(x, cap.sr, { expectedHz: lugSearchCentre(others), refHz, refFrom: fromOld ? 'previous round' : 'other lugs' });
  if (r.view) showResult(target, r.view);
  if (!r.ok) {
    setStatus(`Lug ${target + 1}: no clear pitch (${r.reason}). Tap again.`, true);
    panelState(`Rejected lug ${target + 1}: ${r.reason}. Still listening, tap again.`, true);
    return;
  }
  const prev = h.lugs[target];
  h.lugs[target] = { hz: r.hz, snrDb: r.snrDb, t: Date.now(), prevHz: prev ? prev.hz : null, stale: false, weak: r.snrDb < 20, view: r.view };
  save();
  const ref = refFor(target);
  const dev = ref ? D.cents(r.hz, ref.hz) : null;
  let msg = `Lug ${target + 1}: ${r.hz.toFixed(1)} Hz` + (ref && stats().m > 1 ? `, ${fmtC(dev)} cents vs ${ref.label}, ${action(dev)}.` : '.') +
    (r.clipped ? ' (clipped: tap softer)' : r.glideCents > 25 ? ' (big pitch glide: tap lighter)' : '');
  const next = nextInRound();
  if (S.settings.autoAdvance && next != null) {
    cap.target = next;
    msg += ` Now lug ${next + 1}.`;
  }
  setStatus(msg + (S.settings.autoAdvance && next != null ? '' : ' Tap again to re-measure, or pick another lug.'));
  panelState(cap.armed
    ? `Evaluated lug ${target + 1}. Listening for ${nameOf(cap.target)}: the live view returns on the next tap.`
    : `Evaluated lug ${target + 1}.`, cap.armed);
  render();
}

// ---------------------------------------------------------------- controls
$('drumSel').onchange = e => { S.selectedId = e.target.value; save(); disarm(); };
$('tDown').onclick = () => { session().targetMidi--; save(); render(); };
$('tUp').onclick = () => { session().targetMidi++; save(); render(); };
$('tReset').onclick = () => { session().targetMidi = D.parseNote(drum().note); save(); render(); };
$('hBatter').onclick = () => { session().head = 'batter'; save(); disarm(); };
$('hReso').onclick = () => { session().head = 'reso'; save(); disarm(); };
$('chkAuto').onchange = e => { S.settings.autoAdvance = e.target.checked; save(); };
$('btnStop').onclick = () => disarm('Stopped listening.');
$('btnRound').onclick = () => {
  head().lugs.forEach(r => { if (r) r.stale = true; });
  save();
  arm('lug', D.starOrder(drum().lugs)[0]);
};
$('btnClear').onclick = () => {
  if (!confirm(`Clear all readings of the ${session().head} head of ${drum().name}?`)) return;
  const h = head(); h.lugs = h.lugs.map(() => null); h.center = null; h.phase = 'match'; h.autoSwitched = false; save();
  disarm();
};
$('resoSel').onchange = e => setReso(e.target.value, drum().resoInterval);
$('resoCustom').onchange = e => setReso('custom', e.target.value);
$('resoMeasured').onchange = e => { drum().resoFromMeasured = e.target.checked; save(); render(); };
$('mMatch').onclick =() => { head().phase = 'match'; head().autoSwitched = true; save(); render(); };
$('mPitch').onclick = () => { head().phase = 'pitch'; save(); render(); };
$('btnDrumHit').onclick = () => arm('drum');
$('btnCenter').onclick = () => arm('center');
$('btnDrumClear').onclick = () => { delete session().drumHit; save(); render(); };

// ---------------------------------------------------------------- drum manager
let editingId = null;
function renderDrumList() {
  const ul = $('drumList');
  ul.textContent = '';
  // smallest diameter first, then by name; the stored order stays as it is
  const bySize = [...S.drums].sort((a, b) => (Number(a.size) || 0) - (Number(b.size) || 0) || String(a.name).localeCompare(String(b.name)));
  for (const d of bySize) {
    const li = document.createElement('li');
    const sp = document.createElement('span');
    sp.textContent = `${drumLabel(d)} · ${d.lugs} lugs · ${d.note} (${D.midiToHz(D.parseNote(d.note)).toFixed(1)} Hz)`;
    const be = document.createElement('button'); be.textContent = 'Edit'; be.onclick = () => openForm(d);
    const bd = document.createElement('button'); bd.textContent = 'Delete';
    bd.onclick = () => {
      if (S.drums.length === 1) return alert('Keep at least one drum.');
      if (!confirm(`Delete ${d.name} and its readings?`)) return;
      S.drums = S.drums.filter(x => x.id !== d.id); delete S.sessions[d.id];
      if (S.selectedId === d.id) S.selectedId = S.drums[0].id;
      save(); renderDrumList(); render();
    };
    li.append(sp, be, bd);
    ul.appendChild(li);
  }
  $('sTolIn').value = S.settings.tolCents;
}
function openForm(d) {
  editingId = d ? d.id : null;
  $('formTitle').textContent = d ? `Edit ${d.name}` : 'New drum';
  const v = d || { name: '', type: 'tom', size: 12, lugs: 6, note: 'A2', resoInterval: 0, resoPreset: 'same' };
  $('fName').value = v.name; $('fType').value = v.type; $('fSize').value = v.size; $('fLugs').value = v.lugs;
  $('fNote').value = v.note;
  fillResoSelect($('fResoSel'));
  $('fResoSel').value = resoPreset(v);
  $('fReso').value = Number(v.resoInterval) || 0;
  syncFormReso();
  $('fForget').hidden = !d;
  updateNoteHz();
  $('drumForm').hidden = false;
  $('fName').focus();
}
$('btnManage').onclick = () => { renderDrumList(); fillMics(); $('drumForm').hidden = true; $('dlg').showModal(); };
$('dlgClose').onclick = () => $('dlg').close();
$('btnAdd').onclick = () => openForm(null);
$('fCancel').onclick = () => { $('drumForm').hidden = true; };
// Form: a preset fixes the interval; Custom unlocks the number field.
function syncFormReso() {
  const p = RESO_PRESETS.find(q => q.key === $('fResoSel').value);
  if (p.st != null) $('fReso').value = p.st;
  $('fReso').disabled = p.st != null;
  $('fResoHint').textContent = p.hint;
}
$('fResoSel').onchange = syncFormReso;
// A new drum's reso relation follows its type until the user picks one.
$('fType').onchange = () => {
  if (editingId) return;
  $('fResoSel').value = DEFAULT_RESO[$('fType').value] || 'same';
  syncFormReso();
};
$('fSuggest').onclick =() => { $('fNote').value = suggestNote($('fType').value, Number($('fSize').value)); updateNoteHz(); };
// Frequency of the typed note, plus the lug pitch it implies with the ratio in the form.
// Frequency of the typed note and, per head with a learned ratio, the lug goal it implies.
function updateNoteHz() {
  const m = D.parseNote($('fNote').value);
  const d = editingId ? S.drums.find(x => x.id === editingId) : null;
  const parts = [];
  for (const h of ['batter', 'reso']) {
    const l = d ? learnedRatio(d, h) : null;
    parts.push(`${h === 'batter' ? 'Batter' : 'Reso'}: ${l ? `${l.r.toFixed(3)} (${l.n} hit${l.n > 1 ? 's' : ''})` : 'none yet'}`);
  }
  const lc = d ? learnedCoupling(d) : null;
  const mc = d ? modelCheck(d) : null;
  parts.push(`Open drum, air term √A at this reso interval (pad or hand mute): ${lc ? `${Math.sqrt(Math.max(0, lc.A)).toFixed(0)} Hz (${lc.n} drum hit${lc.n > 1 ? 's' : ''})` : 'none yet'}` +
    (mc ? `; model predicted later drum hits to a median ${Math.round(mc.med)} cents (${mc.n})` : ''));
  $('fRatios').textContent = parts.join(' · ');
  if (m == null) { $('fNoteHz').textContent = 'Note name and octave, e.g. A2, F#2, Bb1'; return; }
  const hz = D.midiToHz(m), lb = d && learnedRatio(d, 'batter');
  $('fNoteHz').textContent = `= ${hz.toFixed(1)} Hz` + (lb ? ` (batter lug goal ${(hz * lb.r).toFixed(1)} Hz)` : '');
}
$('fForget').onclick = () => {
  const d = S.drums.find(x => x.id === editingId);
  if (!d || !confirm(`Forget the learned lug/center ratios and drum coupling of ${d.name}?`)) return;
  d.ratios = { batter: [], reso: [] }; d.coupling = [];
  save(); updateNoteHz(); render();
};
$('fNote').oninput = updateNoteHz;
$('drumForm').onsubmit = e => {
  e.preventDefault();
  const note = $('fNote').value.trim();
  if (D.parseNote(note) == null) { alert('Pitch as note name and octave, e.g. A2, F#2 or Bb1.'); return; }
  const v = { name: $('fName').value.trim(), type: $('fType').value, size: Number($('fSize').value),
    lugs: Math.round(Number($('fLugs').value)), note, resoPreset: $('fResoSel').value,
    resoInterval: Math.max(-12, Math.min(12, Math.round(Number($('fReso').value) || 0))) };
  if (editingId) {
    const d = S.drums.find(x => x.id === editingId);
    const noteChanged = d.note !== note;
    Object.assign(d, v);
    if (noteChanged && S.sessions[d.id]) S.sessions[d.id].targetMidi = D.parseNote(note);
  } else {
    const d = { id: uid(), ...v };
    S.drums.push(d); S.selectedId = d.id;
  }
  save(); $('drumForm').hidden = true; renderDrumList(); render();
};
$('sTolIn').onchange = e => { S.settings.tolCents = Math.max(1, Number(e.target.value) || 6); save(); render(); };
$('btnExport').onclick = () => {
  const blob = new Blob([JSON.stringify({ drums: S.drums, settings: S.settings }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'drum-tuner-drums.json'; a.click();
};
$('btnImport').onclick = () => $('fileImport').click();
$('fileImport').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!Array.isArray(j.drums) || !j.drums.every(d => d.name && d.lugs && D.parseNote(d.note) != null)) throw new Error('not a drum list');
    for (const d of j.drums) {
      const ex = S.drums.find(x => x.id === d.id);
      if (ex) Object.assign(ex, d); else S.drums.push({ id: d.id || uid(), resoInterval: 0, ratios: { batter: [], reso: [] }, ...d });
    }
    if (j.settings) Object.assign(S.settings, j.settings);
    save(); renderDrumList(); render();
  } catch (err) { alert('Import failed: ' + err.message); }
  e.target.value = '';
};

// ---------------------------------------------------------------- send to the other device
// DEC-0014. The drums, learned values and settings travel inside a link to the other device's
// copy of the app: #sync=<deflate-raw, base64url JSON>. On the laptop the link is shown as a QR
// code for the phone camera; on the phone it goes out through the share sheet. Opening the link
// asks before merging (mergeDrums: the same rules as the built-in kit). Readings never travel.
const PHONE_URL = 'https://mginterseder.github.io/drum-tuner/';
const LAPTOP_URL = 'http://localhost:8123/';  // Firefox keeps the laptop's drums for this address
const onLaptop = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const other = onLaptop ? 'phone' : 'laptop';
const KEEP_LEARNED = 20;  // newest learned values sent per list; the app uses the last five (assumed margin)
const b64u = b => btoa(Array.from(b, c => String.fromCharCode(c)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = t => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const streamBytes = async (bytes, tf) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(tf)).arrayBuffer());

async function syncLink() {
  const last = (a = []) => a.slice(-KEEP_LEARNED);
  const drums = S.drums.map(d => ({ ...d, ratios: { batter: last(d.ratios?.batter), reso: last(d.ratios?.reso) }, coupling: last(d.coupling) }));
  const { tolCents, autoAdvance } = S.settings;
  const json = new TextEncoder().encode(JSON.stringify({ v: 1, from: onLaptop ? 'laptop' : 'phone', t: Date.now(), drums, settings: { tolCents, trigDb: trigDb(), autoAdvance } }));
  const code = window.CompressionStream ? 'z' + b64u(await streamBytes(json, new CompressionStream('deflate-raw'))) : 'j' + b64u(json);
  return (onLaptop ? PHONE_URL : LAPTOP_URL) + '#sync=' + code;
}
async function readSyncLink(text) {
  const m = /#sync=([zj])([A-Za-z0-9_-]+)/.exec(text || '');
  if (!m) throw new Error('no drum data in this link');
  let bytes = unb64u(m[2]);
  if (m[1] === 'z') bytes = await streamBytes(bytes, new DecompressionStream('deflate-raw'));
  const j = JSON.parse(new TextDecoder().decode(bytes));
  if (j.v !== 1 || !Array.isArray(j.drums) || !j.drums.length || !j.drums.every(d => d.id && d.name && d.lugs && D.parseNote(d.note) != null)) throw new Error('not a drum list from this app');
  return j;
}
async function receiveSync(text) {
  let j;
  try { j = await readSyncLink(text); } catch (err) { alert('Could not read the link: ' + err.message); return false; }
  const when = new Date(j.t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const ok = confirm(`Take over ${j.drums.length} drum${j.drums.length > 1 ? 's' : ''} from the ${j.from} (sent ${when})?\n\n` +
    j.drums.map(d => `· ${drumLabel(d)} · ${d.note}`).join('\n') +
    '\n\nDrums with the same name are replaced, learned ratios and air terms are combined. Drums only on this device and all readings stay.');
  if (!ok) return false;
  mergeDrums(S, j.drums, j.settings);
  save(); render();
  if ($('dlg').open) renderDrumList();
  setStatus(`${j.drums.length} drums taken over from the ${j.from}.`);
  return true;
}
async function checkSyncHash() {
  if (!location.hash.startsWith('#sync=')) return;
  const h = location.hash;
  history.replaceState(null, '', location.pathname + location.search);  // a reload must not ask again
  await receiveSync(h);
}
let syncUrl = '';
$('btnSync').textContent = `Send to ${other}`;
$('btnSync').onclick = async () => {
  $('syncTitle').textContent = `Send drums to the ${other}`;
  $('syncMsg').textContent = '';
  $('syncPaste').value = '';
  $('syncShare').hidden = !navigator.share;
  $('syncQr').textContent = '';
  $('syncLinkText').hidden = true;
  try {
    syncUrl = await syncLink();
    if (onLaptop) {
      // level L: a screen does not get dirty or torn, and the lower level keeps the code coarser
      const qr = QR.encode(syncUrl, { levels: ['L'] });
      // as large as the dialog allows: bigger modules scan more easily off a screen
      $('syncQr').innerHTML = QR.toSvg(qr, Math.max(3, Math.floor(Math.min(440, innerWidth - 80, innerHeight - 260) / (qr.size + 8))));
      $('syncHint').textContent = `Point the phone camera at the code and open the link. The app opens and asks before taking over the ${S.drums.length} drums, their learned values and the settings.`;
    } else {
      $('syncHint').textContent = `Share the link to yourself (mail, chat …) and open it on the laptop in Firefox while run_local.bat is running, or paste it into the laptop's Receive box. It carries the ${S.drums.length} drums, their learned values and the settings.`;
    }
  } catch (err) {
    syncUrl = '';
    $('syncHint').textContent = `Could not build the link (${err.message}). Use Export and Import under Drums & settings instead.`;
  }
  $('dlgSync').showModal();
};
$('syncClose').onclick = () => $('dlgSync').close();
$('syncCopy').onclick = async () => {
  if (!syncUrl) return;
  try { await navigator.clipboard.writeText(syncUrl); $('syncMsg').textContent = 'Link copied.'; }
  catch (e) {  // clipboard refused: show the link selected, to copy by hand
    const f = $('syncLinkText');
    f.value = syncUrl; f.hidden = false; f.focus(); f.select();
    $('syncMsg').textContent = 'Copy the selected link (Ctrl+C).';
  }
};
$('syncShare').onclick = async () => {
  if (!syncUrl) return;
  try { await navigator.share({ title: 'Drum Tuner: drums', url: syncUrl }); $('syncMsg').textContent = 'Shared.'; }
  catch (e) { if (e.name !== 'AbortError') $('syncMsg').textContent = 'Sharing failed: ' + e.message; }
};
$('syncTake').onclick = async () => { if (await receiveSync($('syncPaste').value)) $('dlgSync').close(); };
window.addEventListener('hashchange', checkSyncHash);
window.drumTunerSync = { syncLink, readSyncLink };  // test hook

// Test hook: feed a recorded or synthetic buffer through the same path as the microphone.
// target: lug index from 0, or 'center'. feed() plays x through onChunk in real time, as the
// microphone would (trigger, live view, capture, evaluation); test use only, reload afterwards.
window.drumTuner = {
  state: () => S,
  feed: (x, sr, target) => new Promise(done => {
    cap.sr = sr; cap.ring = new Float32Array(sr * 4); cap.write = 0; cap.total = 0; cap.recent = [];
    cap.ctx = cap.ctx || { state: 'running', resume: async () => {} };
    cap.armed = true; cap.target = target; cap.trigAt = null; cap.quietNeeded = false;
    cap.wantSamples = Math.round(sr * D.RECORD_S[isWhole(target) ? 'center' : 'lug']);
    panelWaiting(); startLive(); render();
    let i = 0;
    const step = () => {
      if (i >= x.length) return done();
      onChunk(x.slice(i, i + 1024)); i += 1024;
      setTimeout(step, 1024 / sr * 1000);
    };
    step();
  }),
  analyse: (x, sr, target) => { cap.target = target; cap.sr = sr; cap.ring = new Float32Array(Math.max(x.length * 2, sr * 4)); cap.ring.set(x); cap.write = x.length; cap.total = x.length; cap.trigAt = Math.round(0.03 * sr); cap.wantSamples = x.length - cap.trigAt; finishCapture(); } };

// Phone: keep the screen on while listening, so it does not lock between taps. The browser drops
// the lock when the page is hidden; take it again when the page comes back while still armed.
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { const w = wakeLock; wakeLock = null; await w.release(); }
  } catch (e) { wakeLock = null; /* not supported or refused: the screen may lock, nothing else changes */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && cap.armed) keepAwake(true);
});

// Offline use: sw.js keeps a copy of the app; online it always fetches the current files first.
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);
render();
checkSyncHash();
