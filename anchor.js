/**
 * Atrial anchoring (1.36): the atrial marks of a regular rhythm written from the QRS and ONE relation, so the marks
 * and the drawing are one truth.
 *
 * In a re-entry with 1:1 retrograde conduction the VA is a property of the circuit, not of each beat; in flutter
 * and in 2:1 block the conducted wave sits a fixed AV (FR / PR) before each QRS and the blocked ones fill a fixed
 * atrial cycle. Marking every P by hand adds 20–40 ms of reader noise per mark and no information; a detector's
 * stale marks (F waves of a flutter misread on a 1:1 SVT) contradict the drawing. Anchoring replaces both:
 *
 *   'V'  fixed VA — one retrograde P per QRS at QRS onset + VA (role 'retroP').
 *        AVNRT (typical / atypical), orthodromic AVRT, PJRT, junctional tachycardia / escape, antidromic AVRT,
 *        atriofascicular; VT / AIVR / ventricular escape only with an explicit VA (1:1 retrograde conduction).
 *   'A'  fixed AV + atrial cycle — the conducted wave of each QRS at QRS onset − AV, the blocked ones evenly between
 *        consecutive conducted ones at the atrial cycle A–A (so variable 2:1 / 4:1 conduction falls out of the grid).
 *        Flutter (F waves, FR fixed), atrial tachycardia (1:1 or with block), 2:1 AV block, Mobitz II, high-grade
 *        block, 1st-degree block, sinus / AV conduction.
 *   none Wenckebach (the PR grows: the marks are the truth), AF (no organised A), multifocal rhythms, the ectopic beats
 *        of a sinus rhythm, complete block / VT with dissociation (two grids: not anchored yet).
 *
 * The marks it writes have source 'anchor' (never measured: drawn filled, basis 'inferred' in the features, never
 * confirming the report). The reader's own marks (source 'user') stay as per-beat exceptions; every other atrial mark
 * (the detector's 'engine', the delineator's 'auto', 'imported', 'inferred', a previous anchoring) is replaced.
 * Pure and idempotent: anchoring anchored marks gives the same marks (ids are per beat / per slot).
 */
import { DEFAULT_PARAMS, suggestVA, fitFlutter, focusOf } from './engine.js';
import { readingOf } from './rhythm.js';

export const ANCHOR_SOURCE = 'anchor';
export const ANCHOR_MODES = Object.freeze(['V', 'A', 'D']);
export const isAnchorMark = (a) => !!a && a.source === ANCHOR_SOURCE;

/** Readings anchored on the ventricle (fixed VA) by default. */
export const V_ANCHOR_READINGS = Object.freeze(new Set(['avnrt', 'avrt', 'pjrt', 'jt', 'junctionalEscape', 'avrtAnti', 'atriofascicular']));
/** Ventricular rhythms: anchored on the ventricle only when a VA is given (1:1 retrograde conduction). */
export const V_ANCHOR_OPTIONAL = Object.freeze(new Set(['vt', 'aivr', 'vEscape']));
/** Readings anchored on the atrium (fixed AV + atrial cycle). */
export const A_ANCHOR_READINGS = Object.freeze(new Set(['flutter', 'at', 'ectopicAtrial', 'avb2_1', 'avb2_type2', 'avb_high', 'avb1', 'avnodal']));
/** Never anchored: the PR grows (Wenckebach, SA Wenckebach), no organised atrium (AF), two independent grids (complete
 *  block), the ectopic beats of a sinus rhythm, the hidden His extrasystoles, pre-excitation and the pacemaker. */
export const NOT_ANCHORED = Object.freeze(new Set(['avb2_type1', 'sab2_type1', 'sab2_type2', 'afib', 'afibPre', 'avb3', 'pvc', 'nsvt',
    'hisExtra', 'wpw', 'bbrt', 'paced', 'pacedAAI', 'pacedVVI', 'pacedDDD']));
/** The default N:1 of the A-anchored readings that have one. */
const DEFAULT_RATIO = { avb2_1: 2 };
/** Default AV (conducted wave → QRS onset) when nothing gives one. */
const DEFAULT_AV = { flutter: 260 };
const DEFAULT_PR = 160;

const byT = (a, b) => a.tMs - b.tMs;
const byQ = (a, b) => a.qrsOnMs - b.qrsOnMs;
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(+v)) ? null : +v;
function median(a) {
    if (!a.length) return null;
    const s = a.slice().sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const ectopic = (b) => !!b && (b.quality === 'pvc' || focusOf(b) === 'ventricular' || focusOf(b) === 'junctional');

/** The reading id of a reading / mechanism / readingForReport output. */
function idOf(reading) {
    if (!reading) return null;
    if (typeof reading === 'string') return reading;
    return reading.readingId ?? reading.id ?? reading.mechanism ?? null;
}

/**
 * Which anchoring a reading takes: 'V', 'A' or null. `anchor.mode` set to null / 'none' turns it off; set to 'V' / 'A'
 * it is used as given. VT and the ventricular rhythms are 'V' only with an explicit `anchor.VA`.
 */
export function anchorModeOf(reading, anchor = null) {
    if (anchor && 'mode' in anchor) {
        if (anchor.mode === 'V' || anchor.mode === 'A') return anchor.mode;
        // 'D' (L11): AV dissociation — the atria on a regular grid of their own; only a ventricular rhythm has one
        if (anchor.mode === 'D') {
            const id = idOf(reading);
            return id && (V_ANCHOR_OPTIONAL.has(id) || readingOf(id)?.mechanism === 'vt' || id === 'nsvt') ? 'D' : null;
        }
        if (anchor.mode === null || anchor.mode === 'none') return null;
    }
    const id = idOf(reading);
    if (!id || NOT_ANCHORED.has(id)) return null;
    if (V_ANCHOR_READINGS.has(id)) return 'V';
    if (V_ANCHOR_OPTIONAL.has(id)) return num(anchor?.VA) != null ? 'V' : null;
    if (A_ANCHOR_READINGS.has(id)) return 'A';
    // a reading not in the lists: by its mechanism (the plain reading of a mechanism has the mechanism's id)
    const m = readingOf(id)?.mechanism;
    if (m && m !== id) return anchorModeOf(m, anchor && 'mode' in anchor ? null : anchor);
    return null;
}

/** The AV the reader's own P marks give: median of user P → the next QRS onset within 80–600 ms (null without). */
export function suggestAV(beats = [], atrial = [], { all = false } = {}) {
    const B = beats.filter(b => !ectopic(b)).slice().sort(byQ);
    const prs = [];
    for (const a of atrial) {
        if (!all && a.source !== 'user') continue;
        const q = B.find(b => b.qrsOnMs > a.tMs + 40);
        if (!q) continue;
        const d = q.qrsOnMs - a.tMs;
        if (d >= 80 && d <= 600) prs.push(d);
    }
    return prs.length ? { AV: Math.round(median(prs)), n: prs.length } : null;
}

/** The cycle of found P waves when they are regular (consecutive gaps within 12 % of their median), else null. */
function regularCycle(marks) {
    const t = marks.map(a => a.tMs).sort((a, b) => a - b);
    const g = [];
    for (let i = 1; i < t.length; i++) g.push(t[i] - t[i - 1]);
    const m = median(g);
    if (!m || g.some(x => Math.abs(x - m) > 0.12 * m)) return null;
    return m;
}

/** The atrial cycle of a set of marks: median of the consecutive gaps, folded to one cycle (null under 2 marks). */
function cycleOf(marks) {
    const t = marks.map(a => a.tMs).sort((a, b) => a - b);
    const gaps = [];
    for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] > 80) gaps.push(t[i] - t[i - 1]);
    if (!gaps.length) return null;
    const g0 = Math.min(...gaps);
    return median(gaps.map(g => g / Math.max(1, Math.round(g / g0))));
}

/**
 * Anchor the atrial marks of a strip.
 * @param o.beats, o.atrial  the marks (atrial: any source)
 * @param o.reading          the reading id (or mechanism / readingForReport output) the strip is drawn as
 * @param o.anchor           { mode?, VA?, AV?, AA?, ratio? } — what the reader set; missing values come from the
 *                           reader's own marks, then the parameters, then the defaults
 * @param o.params           the ladder's params (VA of the reentries, the flutter cycle)
 * @param o.durationMs       the strip's length (the atrial grid is filled to it)
 * @returns {{ atrial, beats, anchor: object|null, params: object, notes: string[] }}
 *   anchor = the resolved { mode, VA | AV, AA, ratio } to save (null when the reading is not anchored);
 *   params = what the drawing needs set so it matches the marks (VA / ectopicVA, flutter fWaveMs + fPhaseMs)
 */
export function anchorAtrial({ beats = [], atrial = [], reading = null, anchor = null, params = null, durationMs = null } = {}) {
    const mode = anchorModeOf(reading, anchor);
    const same = { atrial: atrial.map(a => ({ ...a })), beats: beats.map(b => ({ ...b })), anchor: null, params: {}, notes: [] };
    if (!mode || beats.length < 2) return same;
    const id = idOf(reading);
    const mechanism = readingOf(id)?.mechanism ?? id;
    const B = beats.map(b => ({ ...b })).sort(byQ);
    const user = atrial.filter(a => a.source === 'user').map(a => ({ ...a }));
    const others = atrial.filter(a => a.source !== 'user');
    // a wave found on the tracing (the detector's / the delineator's) right where the anchor puts one: that wave, kept
    // measured — the anchor only replaces the marks that disagree with it
    const found = others.filter(a => a.source === 'engine' || a.source === 'auto' || a.source === 'imported');
    const usedFound = new Set();
    const foundAt = (t, tol) => {
        const f = found.filter(a => !usedFound.has(a.id) && Math.abs(a.tMs - t) <= tol).sort((a, b) => Math.abs(a.tMs - t) - Math.abs(b.tMs - t))[0];
        if (f) usedFound.add(f.id);
        return f || null;
    };
    const rr = B.slice(1).map((b, i) => b.qrsOnMs - B[i].qrsOnMs);
    const rrMed = median(rr) ?? 800;
    const end = num(durationMs) ?? (B[B.length - 1].qrsOffMs ?? B[B.length - 1].qrsOnMs) + 300;
    const notes = [];

    if (mode === 'D') {
        // AV dissociation (VT): a regular atrial grid of its own, independent of the QRS. The cycle is the reader's
        // (anchor.AA), else the one of his P marks, else the detector's P if they are regular; the phase is his first
        // P (anchor.phaseMs, else his first mark, else the first P found). A P he marked near a grid point is his.
        const userP = user.filter(a => a.role !== 'retroP' && a.role !== 'F').slice().sort(byT);
        const foundP = others.filter(a => a.role !== 'F' && a.role !== 'retroP' && (a.source === 'engine' || a.source === 'auto' || a.source === 'imported'));
        let AA = num(anchor?.AA) ?? (userP.length >= 2 ? cycleOf(userP) : null) ?? (foundP.length >= 3 ? regularCycle(foundP) : null);
        if (AA == null || AA < 250 || AA > 2500) {
            return { ...same, notes: ['Dissociação AV: dê o ciclo atrial (A–A) ou marque duas P para escrever as P dissociadas'] };
        }
        const t0 = num(anchor?.phaseMs) ?? userP[0]?.tMs ?? foundP.slice().sort(byT)[0]?.tMs ?? Math.round(AA / 2);
        const out = [...user];
        let k = 0;
        for (let t = t0 - Math.floor(Math.max(0, t0 - 20) / AA) * AA; t <= end - 20; t += AA) {
            if (t < 20) continue;
            if (out.some(a => Math.abs(a.tMs - t) <= 0.3 * AA)) continue;
            const f = foundAt(t, Math.min(40, 0.15 * AA));
            if (f) { out.push({ ...f, role: 'P', anchor: 'D' }); continue; }
            out.push({ id: `ad_${k++}`, tMs: Math.round(t), source: ANCHOR_SOURCE, role: 'P', anchor: 'D' });
        }
        const replaced = others.length - usedFound.size;
        if (replaced > 0) notes.push(`${replaced} marca(s) atrial(is) do detector substituída(s) pelas P dissociadas (ciclo ${Math.round(AA)} ms)`);
        return { atrial: out.sort(byT), beats: B, anchor: { mode: 'D', AA: Math.round(AA), phaseMs: Math.round(t0) }, params: {}, notes };
    }

    if (mode === 'V') {
        const sug = suggestVA(B, user);
        const isVent = V_ANCHOR_OPTIONAL.has(id) || mechanism === 'vt';
        const pVA = isVent ? num(params?.ectopicVA) : num(params?.VA);
        const VA = Math.round(num(anchor?.VA) ?? sug?.VA ?? pVA ?? DEFAULT_PARAMS.VA);
        const out = [...user];
        for (const b of B) {
            if (!isVent && ectopic(b)) continue;
            const t = b.qrsOnMs + VA;
            if (t > end) continue;
            // a P of yours in this beat's retrograde window is this beat's retrograde P: kept, and named as such
            const next = B.find(x => x.qrsOnMs > b.qrsOnMs);
            const hi = b.qrsOnMs + 0.7 * (next ? next.qrsOnMs - b.qrsOnMs : rrMed);
            const mine = out.find(a => a.source === 'user' && a.tMs >= b.qrsOnMs - 20 && a.tMs <= hi && (a.beatId == null || a.beatId === b.id));
            if (mine) { mine.role = 'retroP'; mine.beatId = b.id; continue; }
            const f = foundAt(t, 40);
            if (f) { out.push({ ...f, role: 'retroP', anchor: 'V', beatId: b.id }); continue; }
            out.push({ id: `an_${b.id}`, tMs: Math.round(t), source: ANCHOR_SOURCE, role: 'retroP', anchor: 'V', beatId: b.id });
        }
        const gone = others.filter(a => a.role === 'F' && !usedFound.has(a.id)).length;
        if (gone) notes.push(`${gone} marca(s) F do detector removida(s): o VA fixo escreve as P retrógradas`);
        const resolved = { mode: 'V', VA };
        return { atrial: out.sort(byT), beats: B, anchor: resolved, params: isVent ? { ectopicVA: VA } : { VA }, notes };
    }

    // ── 'A': fixed AV + atrial cycle ──
    const flutter = mechanism === 'flutter';
    const role = flutter ? 'F' : 'P';
    const AV = Math.round(num(anchor?.AV) ?? suggestAV(B, user)?.AV
        ?? (flutter ? null : suggestAV(B, others, { all: true })?.AV) ?? DEFAULT_AV[mechanism] ?? DEFAULT_PR);
    // the atrial cycle: set, or the RR over N:1, or the cycle of the marks there were (the detector's F grid),
    // flutter by its usual range; N:1 = 1 for the 1:1 readings
    let ratio = num(anchor?.ratio) ?? DEFAULT_RATIO[id] ?? null;
    let AA = num(anchor?.AA);
    if (AA == null && ratio) AA = rrMed / ratio;
    if (AA == null && flutter) {
        const fit = num(params?.fWaveMs) ?? fitFlutter(atrial)?.cycleMs ?? null;
        AA = fit ?? (rrMed / Math.max(1, Math.round(rrMed / 250)));
    }
    if (AA == null && (id === 'avb2_type2' || id === 'avb_high' || (id === 'at' && others.length > B.length))) AA = cycleOf(atrial);
    if (AA == null) { AA = rrMed; ratio = ratio ?? 1; }
    AA = Math.max(120, AA);
    if (ratio == null) ratio = Math.max(1, Math.round(rrMed / AA));

    const out = [...user];
    const near = (t, tol) => out.find(a => Math.abs(a.tMs - t) <= tol);
    const conducted = [];
    for (const b of B) {
        if (ectopic(b)) continue;
        const t = b.qrsOnMs - AV;
        if (t < 0) continue;
        const mine = out.find(a => a.source === 'user' && Math.abs(a.tMs - t) <= 0.3 * Math.min(AA, AV + 40));
        if (mine) { if (flutter) mine.role = 'F'; b.pairedAtrialId = mine.id; conducted.push(mine.tMs); continue; }
        const f = foundAt(t, Math.min(40, 0.15 * AA));
        const mk = f ? { ...f, role: flutter ? 'F' : (f.role === 'F' ? undefined : f.role), anchor: 'A', conducts: true }
            : { id: `an_${b.id}`, tMs: Math.round(t), source: ANCHOR_SOURCE, role, anchor: 'A', conducts: true };
        if (!flutter && mk.role === undefined) delete mk.role;
        out.push(mk);
        b.pairedAtrialId = mk.id;
        conducted.push(mk.tMs);
    }
    // the blocked waves: evenly between consecutive conducted ones, n = round(gap / A–A); before the first and after
    // the last at A–A when the atria beat faster than the ventricle (no grid outside the QRS for a 1:1 rhythm)
    let k = 0;
    const blocked = (t) => {
        const tt = Math.round(t);
        if (tt < 20 || tt > end - 20 || near(tt, 0.35 * AA)) return;
        const f = foundAt(tt, Math.min(40, 0.15 * AA));
        if (f) { out.push({ ...f, ...(flutter ? { role: 'F' } : {}), anchor: 'A', blocked: true }); return; }
        out.push({ id: `ab_${k++}`, tMs: tt, source: ANCHOR_SOURCE, role, anchor: 'A', blocked: true });
    };
    const cs = conducted.slice().sort((a, b) => a - b);
    for (let i = 1; i < cs.length; i++) {
        const g = cs[i] - cs[i - 1], n = Math.max(1, Math.round(g / AA));
        for (let j = 1; j < n; j++) blocked(cs[i - 1] + j * g / n);
    }
    if (ratio > 1 && cs.length) {
        for (let t = cs[0] - AA; t >= 20; t -= AA) blocked(t);
        for (let t = cs[cs.length - 1] + AA; t <= end - 20; t += AA) blocked(t);
    }
    const resolved = { mode: 'A', AV, AA: Math.round(AA), ratio };
    const p = flutter && cs.length ? { fWaveMs: Math.round(AA), fPhaseMs: cs[0], fFitted: null } : {};
    if (others.length - usedFound.size > 0) notes.push(`${others.length - usedFound.size} marca(s) atrial(is) do detector substituída(s) pelo AV fixo (${AV} ms) e ciclo atrial ${Math.round(AA)} ms`);
    return { atrial: out.sort(byT), beats: B, anchor: resolved, params: p, notes };
}

/**
 * The input of buildLadder anchored as its params say (params.anchor), or as is. For callers that rebuild a saved
 * file (rebuildFromSaved): the anchored marks are what the features must read.
 * @returns the input with atrial / beats / params replaced, plus `anchor` (the resolved anchor, or null)
 */
export function anchorInput(input, { reading = null } = {}) {
    const a = input?.params?.anchor;
    if (!a || a.mode === null || a.mode === 'none') return { ...input, anchor: null };
    const r = anchorAtrial({ beats: input.beats || [], atrial: input.atrial || [], reading: reading ?? input.reading ?? input.mechanism,
                             anchor: a, params: input.params, durationMs: input.durationMs });
    if (!r.anchor) return { ...input, anchor: null };
    return { ...input, beats: r.beats, atrial: r.atrial, params: { ...input.params, ...r.params, anchor: r.anchor }, anchor: r.anchor, anchorNotes: r.notes };
}
