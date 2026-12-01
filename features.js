/**
 * What a drawn ladder says, beat by beat and P by P, as plain data: where each QRS arose, whether a P conducted
 * it, where a blocked P stopped, which beats went back up to the atria, the intervals, and the pattern a beat is
 * part of (Wenckebach, 2:1, the pause after an extrasystole). Read off the ladder the engine drew (its paths,
 * events, intervals and conduction summary) and the marks it was drawn on — never a second reading of the strip.
 *
 * The output is JSON (numbers rounded, no Maps, no functions) and stable: the same ladder and marks give the same
 * object, in strip order. Pure: no DOM.
 */
import { CHAINED_READINGS } from './engine.js';

const byQ = (a, b) => a.qrsOnMs - b.qrsOnMs;
const byT = (a, b) => a.tMs - b.tMs;
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r0 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x));
const sec = (ms) => Math.round(ms / 10) / 100;

const CIRCUITS = new Set(['avnrt', 'avrt', 'pjrt', 'avrtAnti', 'atriofascicular']);
const SVT_FAMILY = new Set(['avnrt', 'avrt', 'pjrt', 'jt', 'at', 'avrtAnti', 'atriofascicular']);
const RETRO_ROLES = new Set(['av-retro', 'atrium-retro', 'ap', 'his-retro', 'bb-retro', 'v-to-his', 'sn-retro']);

/** Every value `origin`, `fate` and `pattern` can take (the vocabulary a consumer can switch on). */
/** An atrial mark not found on the tracing: placed from the diagnosis ('inferred') or written by the atrial anchoring
 * from a fixed VA / AV ('anchor', anchor.js). Its relations are never 'measured'. */
const notFound = (a) => !!a && (a.source === 'inferred' || a.source === 'anchor');

export const FEATURE_VOCABULARY = Object.freeze({
    origin: Object.freeze(['sinus', 'atrial_focus', 'atrial_flutter', 'atrial_fibrillation', 'reentry', 'junctional', 'ventricular', 'paced', 'fusion', 'capture']),
    // a P wave also carries inferred (placed from the diagnosis), premature (a PAC) and afterEctopic (concealed by an
    // extrasystole) when they apply
    fate: Object.freeze(['conducted', 'blocked_av', 'blocked_his', 'retrograde', 'dissociated', 'open', 'not_drawn']),
    pattern: Object.freeze(['wenckebach', '2:1', 'mobitz2', 'compensatory_pause', 'noncompensatory_pause', 'interpolated', 'premature', 'escape']),
    flags: Object.freeze(['pvc', 'pac', 'premature', 'escape', 'aberrant', 'pre_excited', 'retrograde', 'fusion', 'capture', 'paced',
        'long_pr', 'short_pr', 'blocked_p_before', 'p_before_strip', 'wenckebach', '2:1', 'mobitz2', 'compensatory_pause', 'noncompensatory_pause', 'interpolated', 'dissociated',
        // ashman: an aberrant conducted beat (a branch block in its conduction) after a long–short cycle (ashmanCandidates)
        'ashman']),
});

/**
 * @param ladder  buildLadder's output (its `intervals[].flags` are filled in place, from the same reading)
 * @param beats   the QRS marks it was drawn on
 * @param atrial  the P marks it was drawn on (a mark with source 'inferred' was placed from the diagnosis, not found)
 * @param o.readingId  the named reading the ladder draws (READINGS id), carried into the summary
 * @returns {{ beats: object[], pWaves: object[], summary: object }}
 */
export function extractFeatures(ladder, beats = [], atrial = [], { readingId = null, competing = null } = {}) {
    const L = ladder || { paths: [], events: [], intervals: [] };
    const mech = L.mechanism || null;
    const B = beats.slice().sort(byQ), A = atrial.slice().sort(byT);
    const ivOf = new Map((L.intervals || []).map(i => [i.beatId, i]));
    const paths = L.paths || [], events = L.events || [];
    const bIndex = new Map(B.map((b, i) => [b.id, i]));

    // ── P waves: what became of each one ────────────────────────────────────
    const retroEvents = events.filter(e => e.role === 'p-retro');
    const pathsOfA = new Map();
    for (const p of paths) if (p.atrialId != null) { if (!pathsOfA.has(p.atrialId)) pathsOfA.set(p.atrialId, []); pathsOfA.get(p.atrialId).push(p); }
    const focusA = new Set(events.filter(e => e.role === 'focus-atrial').map(e => e.atrialId));
    const edgeA = new Set(events.filter(e => e.role === 'p-edge').map(e => e.atrialId));
    const pBeat = new Map();                                    // atrialId → beatId it conducted
    const beatP = new Map();                                    // beatId → atrialId that conducted it
    for (const a of A) {
        const own = pathsOfA.get(a.id) || [];
        const c = own.find(p => p.beatId != null && !RETRO_ROLES.has(p.role) && !/block|open|concealed/.test(p.role));
        let bId = c ? c.beatId : null;
        if (bId == null) {
            // the pairing the intervals were measured with: QRS onset − PR on this P
            for (const b of B) { const iv = ivOf.get(b.id); if (iv && iv.PRms != null && Math.abs(b.qrsOnMs - iv.PRms - a.tMs) <= 1 && !beatP.has(b.id)) { bId = b.id; break; } }
        }
        if (bId != null && !beatP.has(bId)) { pBeat.set(a.id, bId); beatP.set(bId, a.id); }
        // a dual AV-nodal response (1.39): the same P's slow-pathway beat is conducted by it too
        for (const p of own) if (p.role === 'av-slow' && p.beatId != null && !beatP.has(p.beatId)) beatP.set(p.beatId, a.id);
    }
    const isRetroP = (a) => retroEvents.some(e => Math.abs(e.tMs - a.tMs) <= (CIRCUITS.has(mech) || mech === 'jt' ? 40 : 2))
        || (pathsOfA.get(a.id) || []).some(p => p.role === 'atrium-retro');
    const pWaves = A.map((a, i) => {
        const own = pathsOfA.get(a.id) || [];
        let fate;
        if (pBeat.has(a.id)) fate = 'conducted';
        else if (isRetroP(a)) fate = 'retrograde';
        else if (own.some(p => p.role === 'his-block' || p.role === 'av-block-low')) fate = 'blocked_his';
        else if (own.some(p => p.role === 'av-open') || edgeA.has(a.id)) fate = 'open';
        else if (own.some(p => p.role === 'av-block' || p.role === 'av-concealed')) fate = mech === 'vt' ? 'dissociated' : 'blocked_av';
        else fate = 'not_drawn';
        const bId = pBeat.get(a.id);
        return {
            n: i + 1, tS: sec(a.tMs), fate,
            ...(bId != null ? { beatN: bIndex.get(bId) + 1 } : {}),
            inferred: notFound(a),
            ...(a.source === 'anchor' ? { anchored: true } : {}),
            ...(focusA.has(a.id) ? { atrialFocus: true } : {}),
        };
    });
    const fateOfA = new Map(A.map((a, i) => [a.id, pWaves[i].fate]));

    // premature P waves (a PAC): P–P under 80 % of the median of the P waves on the atrial rhythm
    const ownP = A.filter(a => fateOfA.get(a.id) !== 'retrograde');
    const ppMed = median(ownP.slice(1).map((a, i) => a.tMs - ownP[i].tMs));
    const prematureP = new Set(ownP.filter((a, i) => i > 0 && ppMed && a.tMs - ownP[i - 1].tMs < 0.8 * ppMed).map(a => a.id));

    // ── beats ───────────────────────────────────────────────────────────────
    const focusOfBeat = new Map();
    for (const e of events) {
        if (e.beatId == null) continue;
        if (e.role === 'focus-ventricular' && !focusOfBeat.has(e.beatId)) focusOfBeat.set(e.beatId, 'ventricular');
        if (e.role === 'focus-junctional' && !focusOfBeat.has(e.beatId)) focusOfBeat.set(e.beatId, 'junctional');
    }
    // a beat conducted from an atrial activation before the strip began (the engine drew it from the left edge,
    // set by the reader or read so for the first beat): its P / f / F wave is not on the tracing — no P entry, inferred
    const pBeforeStrip = new Set(events.filter(e => e.role === 'p-offstrip' && e.beatId != null).map(e => e.beatId));
    // a beat the reader set conducted from the atria (origin 'atrial') with no wave on the tracing that could have
    // conducted it: the engine inferred its atrial event at the strip's PR — supraventricular, conducted, inferred
    const pInferred = new Set(events.filter(e => e.role === 'p-inferred' && e.beatId != null).map(e => e.beatId));
    const supraOrigin = mech === 'afib' || mech === 'afibPre' ? 'atrial_fibrillation' : mech === 'flutter' ? 'atrial_flutter'
        : mech === 'at' ? 'atrial_focus' : 'sinus';
    const retroBeat = new Set(retroEvents.map(e => e.beatId).filter(x => x != null));
    const origins = B.map(b => {
        if (b.origin === 'paced') return 'paced';
        if (b.origin === 'fusion') return 'fusion';
        if (b.origin === 'capture') return 'capture';
        if (mech === 'vt' && beatP.has(b.id) && !focusOfBeat.has(b.id)) return 'capture';
        if (mech === 'jt' && focusOfBeat.get(b.id) === 'junctional') return 'junctional';
        if (pBeforeStrip.has(b.id) || pInferred.has(b.id)) return supraOrigin;
        if (focusOfBeat.has(b.id) && !beatP.has(b.id)) return focusOfBeat.get(b.id);
        if (CIRCUITS.has(mech)) return 'reentry';
        if (mech === 'bbrt') return 'reentry';
        if (mech === 'afib' || mech === 'afibPre') return 'atrial_fibrillation';
        if (mech === 'flutter') return 'atrial_flutter';
        const aId = beatP.get(b.id);
        if (aId != null && (focusA.has(aId) || prematureP.has(aId))) return 'atrial_focus';
        if (aId != null) return 'sinus';
        if (mech === 'paced') return 'paced';
        return focusOfBeat.get(b.id) || 'junctional';
    });
    const ectopicOrigin = (o) => o === 'ventricular' || o === 'junctional';
    // the basic cycle: RR between two beats of the dominant (conducted) rhythm
    // (in bigeminy no two dominant beats are neighbours: then the sinus P–P is the basic cycle)
    const basicRR = median(B.slice(1).map((b, i) => (!ectopicOrigin(origins[i + 1]) && !ectopicOrigin(origins[i]) && origins[i + 1] !== 'atrial_focus'
        ? b.qrsOnMs - B[i].qrsOnMs : null)).filter(x => x != null))
        // — only when the P waves after the extrasystoles were found too (else the P–P found is two cycles)
        ?? (CHAINED_READINGS.has(mech) && ppMed && ownP.length >= 0.8 * B.length ? ppMed : null)
        ?? (B.every((b, i) => !ectopicOrigin(origins[i])) ? median(B.slice(1).map((b, i) => b.qrsOnMs - B[i].qrsOnMs)) : null);

    // A P that falls just after an extrasystole and does not conduct is concealed by it (the node or the His is
    // refractory from the ectopic wave), not dropped by AV block.
    const ectopicT = B.filter((b, i) => ectopicOrigin(origins[i])).map(b => b.qrsOnMs);
    const explained = (a) => mech !== 'vt' && ectopicT.some(q => a.tMs >= q - 50 && a.tMs - q <= 500);
    A.forEach((a, i) => {
        if (/^blocked/.test(pWaves[i].fate) && explained(a)) pWaves[i].afterEctopic = true;
        if (prematureP.has(a.id)) pWaves[i].premature = true;      // a PAC: blocked, it is refractoriness, not AV block
    });
    // P blocked between the previous QRS and this one (the drop before a beat)
    const blockBefore = B.map((b, i) => {
        const t0 = i > 0 ? B[i - 1].qrsOnMs : -Infinity;
        const lv = A.filter(a => a.tMs > t0 && a.tMs < b.qrsOnMs && !explained(a) && !prematureP.has(a.id)).map(a => fateOfA.get(a.id));
        return lv.includes('blocked_his') ? 'his' : lv.includes('blocked_av') ? 'av' : null;
    });

    // patterns
    const patterns = B.map(() => null);
    const set = (i, p) => { if (i >= 0 && i < B.length && !patterns[i]) patterns[i] = p; };
    // the pause after a premature beat (a PVC, a junctional extrasystole, a PAC)
    B.forEach((b, i) => {
        const pre = i > 0 ? b.qrsOnMs - B[i - 1].qrsOnMs : null;
        const post = i + 1 < B.length ? B[i + 1].qrsOnMs - b.qrsOnMs : null;
        const o = origins[i];
        if (pre == null) return;
        if (!basicRR) {             // no basic cycle to weigh the pause against: only say the beat came early
            if ((ectopicOrigin(o) || o === 'atrial_focus') && post != null && pre < 0.8 * post) set(i, 'premature');
            return;
        }
        const premature = pre < 0.88 * basicRR;
        if ((ectopicOrigin(o) || o === 'atrial_focus') && premature && post != null) {
            const sum = pre + post, tol = Math.max(40, 0.06 * 2 * basicRR);
            if (ectopicOrigin(o) && sum <= 1.15 * basicRR) set(i, 'interpolated');
            else if (Math.abs(sum - 2 * basicRR) <= tol) set(i, 'compensatory_pause');
            else if (sum < 2 * basicRR - tol) set(i, 'noncompensatory_pause');
            else set(i, 'premature');
        } else if (premature && (ectopicOrigin(o) || o === 'atrial_focus')) set(i, 'premature');
        else if (ectopicOrigin(o) && pre > 1.15 * basicRR && mech !== 'vt' && mech !== 'jt') set(i, 'escape');
    });
    const c = L.conduction || {};
    if (CHAINED_READINGS.has(mech) || mech === 'vt') {
        // 2:1 is AV block only when no extrasystole explains the blocked P (a P after a PVC is concealed, not blocked by
        // the node's own disease: in ventricular bigeminy the engine's 2:1 count is the PVCs)
        const blockedP = A.filter(a => /^blocked/.test(fateOfA.get(a.id)));
        if (c.twoToOne && blockedP.length && !blockedP.some(explained)) B.forEach((b, i) => { if (beatP.has(b.id)) set(i, '2:1'); });
        // Wenckebach / Mobitz II: the conducted run before each drop (the engine counted them; this finds which beats)
        const seq = A.filter(a => fateOfA.get(a.id) !== 'retrograde' && fateOfA.get(a.id) !== 'open');
        seq.forEach((a, k) => {
            const f = fateOfA.get(a.id);
            if (f !== 'blocked_av' && f !== 'blocked_his') return;
            if (prematureP.has(a.id)) return;
            const run = [];
            for (let j = k - 1; j >= 0 && fateOfA.get(seq[j].id) === 'conducted'; j--) run.unshift(seq[j]);
            if (run.length < 2) return;
            const prs = run.map(x => { const b = B[bIndex.get(pBeat.get(x.id))]; return b.qrsOnMs - x.tMs; });
            const rise = prs[prs.length - 1] - prs[0];
            const next = seq[k + 1] && fateOfA.get(seq[k + 1].id) === 'conducted' ? seq[k + 1] : null;
            const nextPR = next ? B[bIndex.get(pBeat.get(next.id))].qrsOnMs - next.tMs : null;
            const beatsOf = [...run, ...(next ? [next] : [])].map(x => bIndex.get(pBeat.get(x.id)));
            if (c.wenckebach && f === 'blocked_av' && rise >= 30 && (nextPR == null || nextPR <= prs[prs.length - 1] - 20)) beatsOf.forEach(i => set(i, 'wenckebach'));
            else if (c.mobitz2 && f === 'blocked_his' && Math.max(...prs) - Math.min(...prs) <= 25) beatsOf.forEach(i => set(i, 'mobitz2'));
        });
    }

    const ashman = ashmanCandidates(B, { mechanism: mech });
    const ashmanIds = new Set(ashman.map(c => c.beatId));
    const out = B.map((b, i) => {
        const iv = ivOf.get(b.id) || {};
        const o = origins[i];
        const conducted = !(o === 'ventricular' || o === 'junctional' || o === 'paced');
        const retrograde = iv.VAms != null || retroBeat.has(b.id);
        const rr = i > 0 ? b.qrsOnMs - B[i - 1].qrsOnMs : null;
        let pr = iv.PRms ?? null;
        if (pr == null && CIRCUITS.has(mech) && iv.VAms != null && rr != null) pr = rr - iv.VAms;   // the circuit's PR: the previous retrograde P to this QRS
        // surface RP: QRS onset → the first P mark before the next QRS (only where it means something: a retrograde P, an SVT)
        let rp = null;
        if (retrograde || SVT_FAMILY.has(mech)) {
            const nextQ = B[i + 1]?.qrsOnMs ?? Infinity;
            const p = A.find(a => a.tMs >= b.qrsOnMs - 20 && a.tMs < nextQ - 20);
            if (p) rp = Math.max(0, p.tMs - b.qrsOnMs);
        }
        // a wide QRS set conducted from the atria with no branch chosen is aberrant all the same
        const setAtrial = b.origin === 'atrial' || (b.origin === 'offstrip' && !pBeforeStrip.has(b.id));
        const wide = (b.qrsWidthMs ?? (b.qrsOffMs - b.qrsOnMs)) >= (L.params?.wideQrsMs ?? 120);
        const aberrant = conducted && ((!!b.conduction && b.conduction !== 'AP') || (setAtrial && wide && !b.conduction));
        const preExcited = b.conduction === 'AP' || b.preExcited === true || mech === 'avrtAnti' || mech === 'atriofascicular';
        const flags = [];
        if (o === 'ventricular' && mech !== 'vt') flags.push('pvc');
        if (o === 'atrial_focus' && beatP.has(b.id) && prematureP.has(beatP.get(b.id))) flags.push('pac');
        const p = patterns[i];
        if (p === 'premature') flags.push('premature');
        if (p === 'escape') flags.push('escape');
        if (aberrant) flags.push('aberrant');
        if (preExcited && conducted) flags.push('pre_excited');
        if (retrograde) flags.push('retrograde');
        if (o === 'fusion') flags.push('fusion');
        if (o === 'capture') flags.push('capture');
        if (o === 'paced') flags.push('paced');
        if (iv.PRms != null && iv.PRms > 200 && !preExcited) flags.push('long_pr');
        if (iv.PRms != null && iv.PRms < 120) flags.push('short_pr');
        if (blockBefore[i]) flags.push('blocked_p_before');
        if (pBeforeStrip.has(b.id)) flags.push('p_before_strip');
        if (p && p !== 'premature' && p !== 'escape') flags.push(p);
        if (mech === 'vt' && o === 'ventricular' && A.some(a => fateOfA.get(a.id) === 'dissociated')) flags.push('dissociated');
        if (conducted && b.conduction && b.conduction !== 'AP' && ashmanIds.has(b.id)) flags.push('ashman');
        // the ladder's own intervals carry the same flags (they were left empty for this)
        if (Array.isArray(iv.flags)) iv.flags.splice(0, iv.flags.length, ...flags);
        return {
            n: i + 1, tS: sec(b.qrsOnMs), origin: o, conducted, blockLevel: blockBefore[i], retrograde,
            prMs: conducted ? r0(pr) : null, rrMs: r0(rr), vaMs: r0(iv.VAms), rpMs: r0(rp), pattern: patterns[i],
            ...(b.conduction ? { conduction: b.conduction } : {}),
            ...(pBeforeStrip.has(b.id) || pInferred.has(b.id) ? { pBasis: 'inferred' } : {}),
            flags,
        };
    });

    const count = (arr, key) => arr.reduce((m, x) => (m[x[key]] = (m[x[key]] || 0) + 1, m), {});
    const fates = count(pWaves, 'fate');
    return {
        beats: out,
        pWaves,
        summary: {
            mechanism: mech,
            readingId: readingId ?? L.readingId ?? null,
            nBeats: out.length,
            nP: pWaves.length,
            nInferredP: pWaves.filter(p => p.inferred).length,
            basicRRms: r0(basicRR),
            origins: count(out, 'origin'),
            conductionCounts: {
                conducted: fates.conducted || 0, blocked_av: fates.blocked_av || 0, blocked_his: fates.blocked_his || 0,
                retrograde: fates.retrograde || 0, dissociated: fates.dissociated || 0, open: fates.open || 0, not_drawn: fates.not_drawn || 0,
            },
            patterns: count(out.filter(b => b.pattern), 'pattern'),
        },
        relations: relationsOf({ L, mech, A, B, pWaves, pBeat, origins, basicRR, retroEvents, ivOf, competing, pBeforeStrip, pInferred, ashman }),
        ...(mech === 'paced' && L.pacing ? { pacing: pacingOf(L, B, A) } : {}),
    };
}

/**
 * The paced reading as the device's marker channel (1.35.6): per QRS, the atrial event the device timed it from
 * (AP a stimulus, AS a sensed P; null when none — VVI, or no atrial event before it) and the ventricular one (VP / VS),
 * the patterns they make (AS-VP, AP-VP…), and the behaviour with where each number came from: 'stated' (the reader's
 * report or parameters), 'measured' (the marks), null. No malfunction is read here.
 */
function pacingOf(L, B, A) {
    const pc = L.pacing;
    const tracked = new Map((pc.tracked || []).map(x => [x.beatId, x.atrialId]));
    const sensed = new Map((pc.sensedConducted || []).map(x => [x.beatId, x.atrialId]));
    const aIdx = new Map(A.map((a, i) => [a.id, i]));
    const markers = B.map((b, i) => {
        const v = b.origin === 'paced' ? 'VP' : 'VS';
        let a = null, p = null;
        if (pc.mode !== 'VVI') {
            const ap = A.filter(x => x.origin === 'paced' && x.tMs <= b.qrsOnMs - 40 && x.tMs >= b.qrsOnMs - 450).pop();
            const asId = tracked.get(b.id) ?? sensed.get(b.id);
            if (ap && (asId == null || A[aIdx.get(asId)].tMs <= ap.tMs)) { a = 'AP'; p = aIdx.get(ap.id) + 1; }
            else if (asId != null) { a = 'AS'; p = aIdx.get(asId) + 1; }
        }
        return { beat: i + 1, a, v, ...(p != null ? { p } : {}), pattern: a ? `${a}-${v}` : v,
                 ...(p != null && notFound(A[p - 1]) ? { aBasis: 'inferred' } : {}) };
    });
    const patterns = markers.reduce((m, x) => (m[x.pattern] = (m[x.pattern] || 0) + 1, m), {});
    return {
        mode: pc.mode, modeBasis: pc.modeBasis ?? null,
        tracking: (pc.tracked || []).length > 0,
        markers, patterns,
        aviMs: pc.aviMs ?? null, aviBasis: pc.aviBasis ?? null,
        lriMs: pc.lriMs ?? null, lriBasis: pc.lriBasis ?? null,
        pvarpMs: pc.pvarpMs ?? null, vrpMs: pc.vrpMs ?? null, refractoryBasis: 'assumed',
        nAP: markers.filter(m => m.a === 'AP').length, nAS: markers.filter(m => m.a === 'AS').length,
        nVP: markers.filter(m => m.v === 'VP').length, nVS: markers.filter(m => m.v === 'VS').length,
    };
}

// ─── relations: the topology of the ladder (1.35) ───────────────────────────
//
// What the ladder says as RELATIONS, not milliseconds: which P conducted which QRS, what became of every P, the
// sequence of fates, the A:V ratio, the conducted groups between blocked P, the PR trend within them, counts and
// ordinal comparisons (RP vs PR, premature vs the basic cycle). Onset marks jitter 20–40 ms between detectors and
// editors; none of these may change with that jitter (test/relations-robustness.test.mjs). Milliseconds appear only
// as coarse bands.

/** The relation tolerances (ms or fractions), one place. Every comparison below reads them. */
export const RELATION_TOLERANCES = Object.freeze({
    // PR trend. A group's PR rises when last − first ≥ prRiseMs, averaged over the groups closed by a block (the pattern
    // repeats, so the strip's verdict pools them); one group leaves that verdict only by ≥ groupOverrideMs against it.
    // (Consecutive ΔPR ≥ 20 ms per step was tried: at ±20 ms per mark a ΔPR is off by up to ±80 ms, so a step of 50 ms
    // read as stable and a constant PR as rising. A single PR is a difference of two marks; a ΔPR of four.)
    prRiseMs: 60,
    prFixedMs: 60,           // PR before and after a blocked P "fixed": |mean(before − after)| and |mean rise| < 60 ms
    groupOverrideMs: 120,
    prVariableRangeMs: 120,  // a strip whose PR does not trend but spans ≥ 120 ms within its groups (mean) is 'variable'
    // regularity: ≥ 80 % of the intervals within max(15 % of the median, 80 ms) of the median. A CV ≤ 10 % is the same
    // call on a clean strip, but at 150 /min ±40 ms per mark alone gives a CV near 10 %; ±80 ms is the most two
    // jittered marks can move an interval.
    regularShare: 0.8, regularRel: 0.15, regularAbsMs: 80,
    prematureRel: 0.8,       // a beat is premature when its cycle is < 80 % of the reference cycle
    prematureAbsMs: 100,     // … and ≥ 100 ms shorter (two marks jittered by ±40 ms move an interval by up to 80 ms)
    compensatoryTol: 0.1,    // pre + post = 2.0 ± 0.1 basic cycles
    interpolatedRel: 1.15,   // pre + post ≤ 1.15 basic cycles (an ectopic beat that did not reset anything)
    dissociationSweepRel: 0.6, // P → next QRS sweeps ≥ 60 % of the shorter of PP and RR
    flutterFRRel: 0.75,      // flutter: the conducted F is the last F ≥ ¾ cycle before the QRS
    vaLockShare: 0.8, vaLockRel: 0.15, vaLockAbsMs: 80,   // VT: one P per cycle, ≥ 80 % of RP within max(15 % RR, 80 ms) of the median
    tachyRRms: 600,          // RP vs PR is read in a tachycardia (RR < 600 ms) with one P per cycle
    oneToOneShare: 0.6,
    prShortMs: 120, prLongMs: 200, qrsWideMs: 120,
    // Ashman (ashmanCandidates): a wide QRS (≥ qrsWideMs and ≥ 1.3 × the strip's median width) closing a long–short
    // sequence — the cycle before it long (≥ 1.15 × the median RR, or in the longest third and clearly above the
    // median) and its own coupling short (≤ 0.75 of that long cycle; 'marked' ≤ 0.65). Every cycle test allows the
    // ±40 ms a mark is trusted to (ashmanTolMs), the way the PR window above allows PRmin − 40.
    ashmanWideRel: 1.3, ashmanLongRel: 1.15, ashmanShortRel: 0.75, ashmanMarkedRel: 0.65, ashmanTolMs: 40,
});

/** Rhythms in which a wide QRS after a long–short cycle can be Ashman aberrancy (irregular, supraventricular). */
export const ASHMAN_MECHANISMS = Object.freeze(['afib', 'flutter', 'at', 'ectopicAtrial', 'avnodal']);

/**
 * The conduction an Ashman beat is drawn with: the bundle-branch or fascicular block chosen for it (RBBB, LBBB, LAFB,
 * LPFB or a combination), else RBBB — the commonest, and only a default (José 2026-11-29: Ashman need not be RBBB).
 * Over the accessory pathway is not aberrancy: it falls back to RBBB too.
 */
export function ashmanConduction(beat) {
    const c = beat?.conduction;
    return c && c !== 'AP' ? c : 'RBBB';
}

/**
 * Wide QRS that close a long–short sequence (Ashman): the branch refractory after the long cycle meets the short
 * coupling. Pure; read from the QRS marks only (no morphology, no origin — a beat drawn as a PVC is a candidate
 * too, which is the point). Relations, not milliseconds: the output carries a band and a rank.
 * @param beats  QRS marks [{ id, qrsOnMs, qrsOffMs?, qrsWidthMs? }]
 * @param o.mechanism  the reading's mechanism; outside ASHMAN_MECHANISMS (afibPre included: wide = pre-excited)
 *                     nothing is a candidate. Omitted: no restriction.
 * @returns [{ beatId, ratioBand: 'marked'|'moderate', longCycleRank }]   longCycleRank: 1 = the strip's longest RR
 */
export function ashmanCandidates(beats = [], { mechanism } = {}) {
    const T = RELATION_TOLERANCES;
    if (mechanism != null && !ASHMAN_MECHANISMS.includes(mechanism)) return [];
    const B = beats.filter(b => b && Number.isFinite(b.qrsOnMs)).slice().sort(byQ);
    if (B.length < 4) return [];
    const width = (b) => b.qrsWidthMs ?? (Number.isFinite(b.qrsOffMs) ? b.qrsOffMs - b.qrsOnMs : null);
    // the strip's own median width: on a baseline branch block every conducted QRS is as wide, and none is aberrant
    const medW = median(B.map(width).filter(w => w != null));
    if (medW == null) return [];
    const rr = diffs(B.map(b => b.qrsOnMs));                  // rr[k]: B[k] → B[k + 1]
    const medRR = median(rr);
    const desc = rr.slice().sort((x, y) => y - x);
    const tertile = Math.ceil(rr.length / 3);
    const out = [];
    for (let i = 2; i < B.length; i++) {
        const w = width(B[i]);
        if (w == null || w < T.qrsWideMs || w < T.ashmanWideRel * medW) continue;
        const long = rr[i - 2], coupling = rr[i - 1];
        const rank = desc.indexOf(long) + 1;
        const isLong = long >= T.ashmanLongRel * medRR - T.ashmanTolMs || (rank <= tertile && long >= medRR + T.ashmanTolMs);
        if (!isLong) continue;
        if (coupling > T.ashmanShortRel * long + T.ashmanTolMs) continue;
        out.push({ beatId: B[i].id, ratioBand: coupling <= T.ashmanMarkedRel * long ? 'marked' : 'moderate', longCycleRank: rank });
    }
    return out;
}

/** Every value the relations can take (switch on these). */
export const RELATION_VOCABULARY = Object.freeze({
    fate: Object.freeze(['C', 'B', 'H', 'R', 'D', 'O', '?']),        // conducted, blocked AV, blocked below His (assumed level), retrograde, dissociated, open / strip end, not drawn
    // P_offstrip: conducted from a sinus / atrial P before the strip began (not on the tracing; basis 'inferred')
    // P_inferred: conducted from a P the reader says was there (origin 'atrial') but is not marked (basis 'inferred')
    source: Object.freeze(['P<n>', 'P_offstrip', 'P_inferred', 'focus_v', 'focus_j', 'focus_a', 'reentry', 'paced', 'fusion', 'capture', 'flutter', 'fibrillation', 'unknown']),
    avRatio: Object.freeze(['1:1', '2:1', '3:1', 'n:1', 'n:m', 'variable', 'dissociated', 'more_qrs_than_p', null]),
    prTrend: Object.freeze(['increasing', 'stable', 'variable', null]),
    rpVsPr: Object.freeze(['short', 'long', 'n/a']),
    pause: Object.freeze(['compensatory', 'noncompensatory', 'interpolated']),
    basis: Object.freeze(['measured', 'includes_inferred', 'assumed']),
    confidence: Object.freeze(['high', 'medium', 'low']),
    band: Object.freeze({ pr: ['short', 'normal', 'long', null], qrs: ['narrow', 'wide', null] }),
    // aberrancy[]: { beat, conduction, longShort, ratioBand }; ashmanCandidates[]: { beat, origin, ratioBand, longCycleRank }
    ratioBand: Object.freeze(['marked', 'moderate', null]),
    longShort: Object.freeze([true, false]),
});

const FATE_CODE = { conducted: 'C', blocked_av: 'B', blocked_his: 'H', retrograde: 'R', dissociated: 'D', open: 'O', not_drawn: '?' };
const SOURCE_OF_ORIGIN = { ventricular: 'focus_v', junctional: 'focus_j', atrial_focus: 'focus_a', reentry: 'reentry', paced: 'paced',
    fusion: 'fusion', capture: 'capture', atrial_flutter: 'flutter', atrial_fibrillation: 'fibrillation' };
const diffs = (t) => t.slice(1).map((x, i) => x - t[i]);
/** Regular by the jitter-tolerant rule above; null with fewer than 2 intervals. */
function isRegular(iv) {
    const T = RELATION_TOLERANCES;
    if (iv.length < 2) return null;
    const m = median(iv), tol = Math.max(T.regularRel * m, T.regularAbsMs);
    return iv.filter(x => Math.abs(x - m) <= tol).length >= T.regularShare * iv.length;
}
const isPremature = (cycle, ref) => !!ref && cycle < RELATION_TOLERANCES.prematureRel * ref && ref - cycle >= RELATION_TOLERANCES.prematureAbsMs;
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
function modeOf(arr) {
    const f = new Map(); for (const x of arr) f.set(x, (f.get(x) || 0) + 1);
    const [v, n] = [...f].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    return [v, n / arr.length];
}

function relationsOf({ L, mech, A, B, pWaves, pBeat, origins, basicRR, retroEvents, ivOf, competing, pBeforeStrip = new Set(), pInferred = new Set(), ashman = [] }) {
    const T = RELATION_TOLERANCES;
    const nP = A.length, nQ = B.length;
    const qIdx = new Map(B.map((b, i) => [b.id, i]));
    const noAtria = mech === 'afib' || mech === 'afibPre';
    const isFlutter = mech === 'flutter';

    // ── links: per P, the QRS it conducted (or came back from), its fate ──
    // Read off the ladder, then made ordinal where the engine's own windows are in milliseconds (a mark moved 20–40 ms
    // must not change a relation): which QRS a P precedes or follows is order, not distance.
    const lastQ = nQ ? B[nQ - 1].qrsOnMs : -Infinity;
    const qBefore = (t) => { let k = -1; for (let j = 0; j < nQ && B[j].qrsOnMs <= t + 20; j++) k = j; return k; };   // last QRS begun before t
    const retroBeats = new Set(retroEvents.map(e => e.beatId).filter(x => x != null && qIdx.has(x)));
    // a premature ectopic QRS (an extrasystole, a run) conceals the P that follow it until the next QRS
    const refRR = basicRR ?? median(diffs(B.map(b => b.qrsOnMs)));
    const ectopicPremQ = new Set(B.map((b, i) => i).filter(i => i > 0 && (origins[i] === 'ventricular' || origins[i] === 'junctional')
        && isPremature(B[i].qrsOnMs - B[i - 1].qrsOnMs, refRR)));
    const retroTaken = new Set();
    // VT with 1:1 retrograde conduction, read from the order and a jitter-tolerant RP (the engine's own 1:1 test wants
    // the RP within 40 ms SD, which ±40 ms marks alone can exceed): one P in ≥ 80 % of the QRS cycles, its RP steady
    const cycleP = B.slice(0, -1).map((b, k) => A.map((a, i) => i).filter(i => A[i].tMs >= b.qrsOnMs - 20 && A[i].tMs < B[k + 1].qrsOnMs - 20));
    const oneP = cycleP.map((ps, k) => (ps.length === 1 ? { k, i: ps[0], rp: A[ps[0]].tMs - B[k].qrsOnMs } : null)).filter(Boolean);
    const rpMed = median(oneP.map(x => x.rp)), rrM = median(diffs(B.map(b => b.qrsOnMs)));
    const vaLocked = mech === 'vt' && cycleP.length >= 3 && oneP.length >= T.vaLockShare * cycleP.length
        && oneP.filter(x => Math.abs(x.rp - rpMed) <= Math.max(T.vaLockRel * rrM, T.vaLockAbsMs)).length >= T.vaLockShare * oneP.length;
    const lockedP = new Map(vaLocked ? oneP.map(x => [x.i, x.k]) : []);
    const links = A.map((a, i) => {
        let fate = FATE_CODE[pWaves[i].fate] || '?';
        let qrs = null;
        if (fate === 'C') qrs = qIdx.get(pBeat.get(a.id)) + 1;
        const k = qBefore(a.tMs);
        // a P the engine left undrawn or dissociated, in the cycle of a QRS the ladder sends back to the atria: that QRS's
        // retrograde P (the engine matches it to its own VA within 40 ms; the order is what holds)
        if ((fate === '?' || fate === 'D') && k >= 0 && retroBeats.has(B[k].id) && !retroTaken.has(k) && !isFlutter) fate = 'R';
        if ((fate === '?' || fate === 'D') && lockedP.has(i) && !retroTaken.has(lockedP.get(i))) fate = 'R';
        if (fate === 'R' && k >= 0) retroTaken.add(k);
        if (fate === 'R') qrs = k >= 0 ? k + 1 : null;
        if (fate !== 'C' && fate !== 'R' && a.tMs > lastQ) fate = 'O';     // after the last QRS: its outcome is beyond the strip
        return { p: i + 1, qrs, fate, basis: notFound(a) ? 'inferred' : 'measured', _k: k };
    });
    // premature P: P–P under 80 % of the median P–P of the sensed atrial rhythm (paced and retrograde P are not its cycle)
    const ownAll = A.map((a, i) => i).filter(i => links[i].fate !== 'R');
    const sensedPP = ownAll.slice(1).map((i, k) => (A[i].origin !== 'paced' && A[ownAll[k]].origin !== 'paced' ? A[i].tMs - A[ownAll[k]].tMs : null)).filter(x => x != null);
    const ppRef = median(sensedPP.length >= 2 ? sensedPP : diffs(ownAll.map(i => A[i].tMs)));
    const premP = new Set(isFlutter ? [] : ownAll.filter((i, k) => k > 0 && A[i].origin !== 'paced' && isPremature(A[i].tMs - A[ownAll[k - 1]].tMs, ppRef)));
    if (isFlutter) {
        // F waves: the one each QRS was conducted from is the last F mark at least ¾ of a flutter cycle before it (the
        // F → QRS interval of flutter is about one cycle or more; an F within the last ¼ cycle is too close to have
        // conducted it). Every other F before the last QRS was blocked in the node.
        const cyc = median(diffs(A.map(a => a.tMs)));       // the F–F cycle (the median: a least-squares fit can alias)
        links.forEach(l => { if (l.fate !== 'O') { l.fate = 'B'; l.qrs = null; } });
        if (cyc) B.forEach((b, j) => {
            let i = -1;
            A.forEach((a, k) => { if (b.qrsOnMs - a.tMs >= T.flutterFRRel * cyc) i = k; });
            if (i >= 0 && links[i].fate !== 'C') { links[i].fate = 'C'; links[i].qrs = j + 1; }
        });
        // the F wave a QRS names as the one that conducted it (the reader's choice, pairedAtrialId) wins over the rule
        const aIdx = new Map(A.map((a, k) => [a.id, k]));
        B.forEach((b, j) => {
            const i = b.pairedAtrialId != null ? aIdx.get(b.pairedAtrialId) : undefined;
            if (i == null || b.noConductedP) return;
            links.forEach(l => { if (l.fate === 'C' && l.qrs === j + 1) { l.fate = A[l.p - 1].tMs > lastQ ? 'O' : 'B'; l.qrs = null; } });
            links[i].fate = 'C'; links[i].qrs = j + 1;
        });
    }
    // a conducted rhythm's QRS that the engine left without a P (its PR just outside the pairing window, PRmin): the P
    // right before it, after the previous QRS, conducted it — when its PR is within the jitter tolerance of the window
    const prMin = (L.params && L.params.PRmin) ?? 80;
    if (CHAINED_READINGS.has(mech)) B.forEach((b, j) => {
        if (links.some(l => l.fate === 'C' && l.qrs === j + 1) || origins[j] !== 'junctional') return;
        const prev = j > 0 ? B[j - 1].qrsOnMs : -Infinity;
        const cand = links.filter(l => A[l.p - 1].tMs > prev && A[l.p - 1].tMs < b.qrsOnMs);
        const l = cand[cand.length - 1];
        if (l && (l.fate === 'B' || l.fate === 'H' || l.fate === '?') && !premP.has(l.p - 1) && b.qrsOnMs - A[l.p - 1].tMs >= prMin - 40) { l.fate = 'C'; l.qrs = j + 1; }
    });
    links.forEach((l, i) => {
        const k = l._k; delete l._k;
        if (premP.has(i)) l.premature = true;
        if ((l.fate === 'B' || l.fate === 'H') && k >= 0 && ectopicPremQ.has(k)) l.concealed = true;
    });
    const pOfBeat = new Map(links.filter(l => l.fate === 'C').map(l => [l.qrs, l.p]));
    const sources = B.map((b, i) => {
        const o = origins[i], p = pOfBeat.get(i + 1);
        // a beat conducted from an atrial activation before the strip: the supraventricular source, inferred (no P on the tracing)
        if (pBeforeStrip.has(b.id) && p == null) {
            const src = isFlutter ? 'flutter' : noAtria ? 'fibrillation' : o === 'atrial_focus' ? 'focus_a' : 'P_offstrip';
            return { beat: i + 1, source: src, basis: 'inferred' };
        }
        if (pInferred.has(b.id) && p == null) {
            const src = isFlutter ? 'flutter' : noAtria ? 'fibrillation' : o === 'atrial_focus' ? 'focus_a' : 'P_inferred';
            return { beat: i + 1, source: src, basis: 'inferred' };
        }
        const source = (o === 'capture' || o === 'fusion' || o === 'paced') ? o
            : isFlutter ? 'flutter'
            : p != null && (o === 'sinus' || o === 'atrial_focus' || o === 'junctional') ? `P${p}` : (SOURCE_OF_ORIGIN[o] || 'unknown');
        return { beat: i + 1, source, ...(p != null && source !== `P${p}` ? { p } : {}) };
    });

    // ── the AV sequence: conducted and blocked P (a blocked PAC or a P concealed by an extrasystole is not AV block) ──
    const av = links.filter(l => l.fate === 'C' || ((l.fate === 'B' || l.fate === 'H') && !l.premature && !l.concealed));
    const runs = [];
    for (const l of av) { const k = l.fate === 'C' ? 'C' : 'B'; if (runs.length && runs[runs.length - 1].k === k) runs[runs.length - 1].items.push(l); else runs.push({ k, items: [l] }); }
    const prOf = (l) => B[l.qrs - 1].qrsOnMs - A[l.p - 1].tMs;
    // a group: a conducted run closed by a blocked run (the run after the last block is still open)
    // a blocked run that no conducted P follows: the strip ended before the block's length (or a QRS) could show — not a
    // group's end, and not counted in the ratio
    if (runs.length > 1 && runs[runs.length - 1].k === 'B') runs.pop();
    const groupRuns = [];
    runs.forEach((r, i) => { if (r.k === 'C' && runs[i + 1]?.k === 'B') groupRuns.push({ c: r.items, b: runs[i + 1].items }); });
    const groups = groupRuns.map(g => g.c.length);
    const periodicity = groupRuns.length ? groupRuns.map(g => `${g.c.length + g.b.length}:${g.c.length}`).join(', ') : null;

    // PR trend: pooled over the groups (≥ 2 conducted), each group kept unless it clearly contradicts the strip
    const prsOf = (g) => g.c.map(prOf);
    const multi = groupRuns.filter(g => g.c.length >= 2);
    const rises = multi.map(g => { const p = prsOf(g); return p[p.length - 1] - p[0]; });
    const ranges = multi.map(g => { const p = prsOf(g); return Math.max(...p) - Math.min(...p); });
    const riseMean = mean(rises);
    let stripTrend = null;
    if (riseMean != null) stripTrend = riseMean >= T.prRiseMs ? 'increasing' : riseMean <= -T.prRiseMs ? 'variable'
        : mean(ranges) >= T.prVariableRangeMs ? 'variable' : 'stable';
    const prTrend = groupRuns.map(g => {
        if (g.c.length < 2) return null;
        const p = prsOf(g), rise = p[p.length - 1] - p[0], range = Math.max(...p) - Math.min(...p);
        if (stripTrend === 'increasing') return rise <= -T.prRiseMs ? 'variable' : 'increasing';
        if (stripTrend === 'stable') return rise >= T.groupOverrideMs ? 'increasing' : range >= T.groupOverrideMs ? 'variable' : 'stable';
        return 'variable';
    });
    // PR of the last conducted P before each block and of the first after it
    const around = [];
    runs.forEach((r, i) => { if (r.k === 'B' && runs[i - 1]?.k === 'C' && runs[i + 1]?.k === 'C') around.push(prOf(runs[i - 1].items[runs[i - 1].items.length - 1]) - prOf(runs[i + 1].items[0])); });
    const dropMean = mean(around);
    const prIncreasesBeforeBlock = stripTrend == null ? null : stripTrend === 'increasing';
    const prFixedAroundBlocks = dropMean == null ? null : Math.abs(dropMean) < T.prFixedMs && (riseMean == null || Math.abs(riseMean) < T.prFixedMs);

    // ── regularity ──
    const ownIdx = A.map((a, i) => i).filter(i => links[i].fate !== 'R' && !links[i].premature);
    const pIdx = ownIdx.length >= 3 ? ownIdx : A.map((a, i) => i).filter(i => !links[i].premature);
    const pp = diffs(pIdx.map(i => A[i].tMs));
    const ppRegular = noAtria ? null : isRegular(pp);
    const allRR = diffs(B.map(b => b.qrsOnMs));
    const refCycle = basicRR ?? median(allRR);
    const premature = [];
    if (!noAtria && !isFlutter && refCycle) B.forEach((b, i) => { if (i > 0 && isPremature(allRR[i - 1], refCycle)) premature.push({ beat: i + 1, origin: origins[i] }); });
    const prem = new Set(premature.map(x => x.beat - 1));
    const dominant = (i) => !prem.has(i) && origins[i] !== 'capture' && origins[i] !== 'fusion';
    const rrDom = allRR.filter((x, i) => dominant(i) && dominant(i + 1));
    const rrRegular = isRegular(rrDom);
    const pauses = [];
    if (mech !== 'vt' && refCycle) for (const { beat, origin } of premature) {
        const i = beat - 1;
        if (i + 1 >= nQ || prem.has(i + 1) || !(origin === 'ventricular' || origin === 'junctional' || origin === 'atrial_focus')) continue;
        const r = (allRR[i - 1] + allRR[i]) / refCycle;
        const type = Math.abs(r - 2) <= T.compensatoryTol ? 'compensatory'
            : (r <= T.interpolatedRel && origin !== 'atrial_focus') ? 'interpolated' : 'noncompensatory';
        pauses.push({ beat, origin, type });
    }

    // ── dissociation: regular P, regular QRS, the P → QRS interval sweeping the cycle, no stable link ──
    const ownT = ownIdx.map(i => A[i].tMs);
    const dq = [];
    ownT.forEach((t, k) => { const q = B.find(b => b.qrsOnMs > t); if (q && q.qrsOnMs < (ownT[k + 1] ?? Infinity)) dq.push(q.qrsOnMs - t); });
    const conductedN = links.filter(l => l.fate === 'C').length;
    const sweep = dq.length >= 3 ? Math.max(...dq) - Math.min(...dq) : null;
    // The sweep is what the marks measure. Where the atrial and ventricular cycles are close to a whole ratio (VT at
    // 400 ms, sinus at 790 ms) the P drift slowly through the cycle and the sweep stays short; the ladder's reading may
    // still draw the P as dissociated (fate D): then the dissociation rests on the reading, basis 'assumed'.
    const dissBase = !noAtria && !isFlutter && ownT.length >= 3 && nQ >= 3 && isRegular(diffs(ownT)) === true && rrRegular === true
        && conductedN < Math.max(3, 0.5 * nQ);
    const sweepShows = sweep != null && sweep >= T.dissociationSweepRel * Math.min(median(diffs(ownT)), median(rrDom.length ? rrDom : allRR));
    const drawnD = !vaLocked && ownIdx.filter(i => links[i].fate === 'D').length >= 0.5 * ownIdx.length;
    const dissociation = dissBase && (sweepShows || drawnD);
    const dissociationBasis = dissociation && !sweepShows ? 'assumed' : null;

    // ── A:V ratio ──
    let avRatio;
    const nR = links.filter(l => l.fate === 'R').length;
    if (!nP || noAtria) avRatio = null;
    else if (dissociation) avRatio = 'dissociated';
    else if (av.length) {
        const bRuns = runs.filter(r => r.k === 'B'), cRuns = runs.filter(r => r.k === 'C');
        if (!bRuns.length) avRatio = '1:1';
        else if (!cRuns.length) avRatio = nQ > 0 ? 'variable' : null;
        else {
            // the runs at either end of the strip may be cut short by it: judge the inner ones when there are any
            const inner = (rs) => { const x = rs.filter(r => r !== runs[0] && r !== runs[runs.length - 1]); return x.length ? x : rs; };
            const [cm, cs] = modeOf(inner(cRuns).map(r => r.items.length)), [bm, bs] = modeOf(inner(bRuns).map(r => r.items.length));
            avRatio = cm === 1 && cs === 1 && bs >= 2 / 3 ? `${bm + 1}:1` : bm === 1 && bs === 1 && cs >= 2 / 3 ? `${cm + 1}:${cm}` : 'variable';
        }
    } else if (nR) avRatio = nR >= 0.8 * nQ && nR <= 1.2 * nQ ? '1:1' : nR < nQ ? 'more_qrs_than_p' : 'variable';
    else avRatio = nQ > nP ? 'more_qrs_than_p' : 'variable';

    // ── RP vs PR, in a tachycardia with one P per cycle ──
    let rpVsPr = 'n/a', rpBasis = 'measured';
    const rrMed = median(allRR);
    if (!noAtria && !isFlutter && !dissociation && rrMed != null && rrMed < T.tachyRRms && nQ >= 3) {
        const rps = [], prs = [];
        let cycles = 0;
        for (let k = 0; k + 1 < nQ; k++) {
            const t0 = B[k].qrsOnMs - 20, t1 = B[k + 1].qrsOnMs - 20;
            const ps = A.map((a, i) => i).filter(i => A[i].tMs >= t0 && A[i].tMs < t1);
            cycles++;
            if (ps.length !== 1) continue;
            const a = A[ps[0]];
            rps.push(Math.max(0, a.tMs - B[k].qrsOnMs)); prs.push(B[k + 1].qrsOnMs - a.tMs);
            if (notFound(a)) rpBasis = 'includes_inferred';
        }
        if (cycles && rps.length >= T.oneToOneShare * cycles) rpVsPr = median(rps) < median(prs) ? 'short' : 'long';
    }

    // ── counts, bands, block level ──
    const nf = (c) => links.filter(l => l.fate === c).length;
    const no = (o) => origins.filter(x => x === o).length;
    const ns = (src) => sources.filter(x => x.source === src).length;
    const counts = {
        nP, nQRS: nQ, conducted: nf('C'), blockedAV: nf('B'), blockedHis_assumed: nf('H'), retrograde: nR,
        dissociatedP: nf('D'), open: nf('O'), ectopicV: ns('focus_v'), ectopicA: no('atrial_focus'), junctional: ns('focus_j'),
        fusion: no('fusion'), capture: no('capture'), inferredP: links.filter(l => l.basis === 'inferred').length,
        // F waves found on the tracing (yours or the detector's, not the grid's inferred ones) and the marks the atrial
        // anchoring wrote (fixed VA / AV): an F mark under a report without flutter is a detector leftover
        fMarks: A.filter(a => a && a.role === 'F' && (a.source === 'user' || a.source === 'engine' || a.source === 'auto' || a.source === 'imported')).length,
        anchoredP: A.filter(a => a && a.source === 'anchor').length,
    };
    const measuredPR = links.filter(l => l.fate === 'C' && l.basis === 'measured').map(prOf);
    const prMed = median(measuredPR);
    const qrsMed = median(B.map(b => b.qrsWidthMs ?? ((b.qrsOffMs ?? b.qrsOnMs + 90) - b.qrsOnMs)));
    const bands = {
        pr: prMed == null ? null : prMed < T.prShortMs ? 'short' : prMed > T.prLongMs ? 'long' : 'normal',
        prAll: [...new Set(measuredPR.map(x => (x < T.prShortMs ? 'short' : x > T.prLongMs ? 'long' : 'normal')))].sort(),
        qrs: qrsMed == null ? null : qrsMed >= T.qrsWideMs ? 'wide' : 'narrow',
    };
    const levels = new Set(links.filter(l => (l.fate === 'B' || l.fate === 'H') && !l.premature && !l.concealed).map(l => (l.fate === 'H' ? 'his' : 'av')));
    const blockLevel = levels.size === 0 ? null : levels.size === 2 ? 'mixed' : [...levels][0];

    // ── aberrancy: conducted beats with a branch block the strip's dominant conduction does not have (a baseline
    //    bundle-branch block on every beat is not aberrancy), and whether a long–short cycle preceded them (Ashman) ──
    const ashOf = new Map(ashman.map(c => [c.beatId, c]));
    const CONDUCTED_ORIGINS = new Set(['sinus', 'atrial_focus', 'atrial_flutter', 'atrial_fibrillation', 'reentry']);
    const condOf = (b) => (b.conduction && b.conduction !== 'AP' ? b.conduction : null);
    const [dominantCond] = nQ ? modeOf(B.map(b => condOf(b) ?? '')) : [''];
    const aberrancy = B.map((b, i) => ({ b, i })).filter(({ b, i }) => CONDUCTED_ORIGINS.has(origins[i]) && condOf(b) && condOf(b) !== dominantCond)
        .map(({ b, i }) => ({ beat: i + 1, conduction: b.conduction, longShort: ashOf.has(b.id), ratioBand: ashOf.get(b.id)?.ratioBand ?? null }));
    // every QRS closing a long–short sequence, whatever it was drawn as (a PVC there may be Ashman)
    const ashmanCands = B.map((b, i) => ({ b, i })).filter(({ b }) => ashOf.has(b.id))
        .map(({ b, i }) => ({ beat: i + 1, origin: origins[i], ratioBand: ashOf.get(b.id).ratioBand, longCycleRank: ashOf.get(b.id).longCycleRank }));

    // ── basis: measured marks only, or a P placed from the diagnosis among them; the block level is the engine's ──
    const anyInfP = links.some(l => l.basis === 'inferred'), anyInfQ = B.some(b => b.source === 'inferred');
    const bP = anyInfP ? 'includes_inferred' : 'measured', bQ = anyInfQ ? 'includes_inferred' : 'measured';
    const bPQ = anyInfP || anyInfQ ? 'includes_inferred' : 'measured';
    const basis = {
        pSequence: bP, links: bPQ, sources: bPQ, avRatio: bPQ, groups: bPQ, prTrend: bPQ, prIncreasesBeforeBlock: bPQ, prFixedAroundBlocks: bPQ,
        ppRegular: bP, rrRegular: bQ, rpVsPr: anyInfQ ? 'includes_inferred' : rpBasis, premature: bQ, pauses: bQ, dissociation: dissociationBasis || bPQ,
        counts: bPQ, bands: bPQ, blockLevel: 'assumed', aberrancy: bQ, ashmanCandidates: bQ,
    };

    // ── confidence ──
    const share = nP ? counts.inferredP / nP : 0;
    let lvl = share === 0 ? 2 : share <= 0.25 ? 1 : 0;
    if (competing != null && competing > 1) lvl--;
    const unsupported = (!noAtria && !isFlutter && links.some(l => l.fate === '?'))
        || (L.claims || []).some(c => c.level === 'caution') || (L.notes || []).some(n => /does not know the reading/.test(n));
    if (unsupported) lvl--;
    const confidence = ['low', 'medium', 'high'][Math.max(0, lvl)];

    return {
        pSequence: links.map(l => l.fate).join(' '),
        links, sources, avRatio, groups, periodicity, prTrend, prIncreasesBeforeBlock, prFixedAroundBlocks,
        ppRegular, rrRegular, rpVsPr, premature, pauses, dissociation, counts, bands, blockLevel, aberrancy, ashmanCandidates: ashmanCands, basis, confidence,
    };
}
