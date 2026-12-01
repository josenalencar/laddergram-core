// The relations of a ladder (features.js `relations`, laddergram-core 1.35) do not move when the marks do: every
// synthetic example with marks, its P and QRS onsets jittered by seeded uniform ±20 ms and ±40 ms noise (50 seeds
// each; onsets stay in order and no P crosses its QRS), rebuilt with the same reading, keeps the same P sequence,
// links, A:V ratio, groups, PR trend, dissociation, RP-vs-PR band and counts. Required: 100 % at ±20 ms, ≥ 95 % per
// example at ±40 ms (onset marks differ by 20–40 ms between detectors and editors; the rhythm is the topology).
//
//   node packages/laddergram-core/test/relations-robustness.test.mjs [--verbose]
import { SYNTH_SCENARIOS, expandTimeline } from '../synth.js';
import { buildLadder } from '../engine.js';
import { plausibleParams, readingOf } from '../rhythm.js';
import { extractFeatures } from '../features.js';

const VERBOSE = process.argv.includes('--verbose');
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')));
const W = { normal: 90, pvc: 150, capture: 90, fusion: 120, rbbb: 140, lbbb: 160, paced: 160, vt: 165, ivcd: 110 };
// the reading each tracing is drawn with (its subtype where the plain mechanism would leave the level to the engine)
const READING = { avb1: 'avb1', wenckebach: 'avb2_type1', mobitz2: 'avb2_type2', twoToOne: 'avb2_1', twoToOneNarrow: 'avb2_1', twoToOneIvcd: 'avb2_1',
    vviChb: 'pacedVVI', ddd: 'pacedDDD', chbVent: 'avb3', chbDissociated: 'avb3' };
const PARAMS = { chbVent: { blockBelowHis: 1 }, chbDissociated: { blockBelowHis: 1 } };

function marksOf(tl) {
    const beats = tl.QRS.map((q, i) => ({ id: 'b' + i, qrsOnMs: q.t, qrsWidthMs: W[q.morph] ?? 140, qrsOffMs: q.t + (W[q.morph] ?? 140),
        quality: q.morph === 'pvc' || q.morph === 'vt' ? 'pvc' : 'normal', source: 'user',
        ...(q.paced ? { origin: 'paced' } : {}), ...(q.capture ? { origin: 'capture' } : {}), ...(q.fusion ? { origin: 'fusion' } : {}) }));
    let atrial = tl.P.map((p, i) => ({ id: 'a' + i, tMs: p.t, source: 'user', ...(p.paced ? { origin: 'paced' } : {}) }));
    if (tl.flutter) { atrial = []; for (let t = tl.flutter.phaseMs; t < tl.durationMs; t += tl.flutter.cycleMs) atrial.push({ id: 'f' + atrial.length, tMs: t, source: 'user' }); }
    return { beats, atrial };
}
// examples only this test needs: flutter with variable block (2:1 and 4:1)
const EXTRA = [
    { id: 'flutterVariable', expect: 'flutter', timeline: () => {
        const cyc = 230, phase = 120, QRS = [];
        let k = 1;
        for (const g of [2, 4, 2, 2, 4, 2, 4, 4, 2, 2, 4, 2]) { const t = phase + k * cyc + 260; if (t < 9800) QRS.push({ t, morph: 'normal' }); k += g; }
        return { durationMs: 10000, P: [], QRS, flutter: { cycleMs: cyc, phaseMs: phase }, af: false };
    } },
];

function build(sc, beats, atrial, durationMs) {
    const rd = readingOf(READING[sc.id] || sc.reading || sc.expect);
    const mechanism = rd?.mechanism || sc.expect;
    const params = { ...plausibleParams(mechanism, beats, atrial).params, ...(rd?.params || {}), ...(PARAMS[sc.id] || {}) };
    const ladder = buildLadder({ beats, atrial, mechanism, params, tiers: rd?.tiers, durationMs });
    return extractFeatures(ladder, beats, atrial, { readingId: rd?.id ?? mechanism }).relations;
}
// what must not move
const KEYS = ['pSequence', 'links', 'avRatio', 'groups', 'periodicity', 'prTrend', 'dissociation', 'rpVsPr', 'counts'];
const sig = (r) => Object.fromEntries(KEYS.map(k => [k, JSON.stringify(r[k])]));

function lcg(seed) { let s = (seed * 2654435761) >>> 0 || 1; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
/** Every onset moved by U(−J, +J), in strip order: each one stays after the one before it (a P that sat on or after
 *  its QRS stays on or after it), resampled until it does. */
function jitter({ beats, atrial }, J, seed, durationMs) {
    const rnd = lcg(seed);
    const all = [...beats.map(b => ({ k: 'q', m: b, t: b.qrsOnMs })), ...atrial.map(a => ({ k: 'p', m: a, t: a.tMs }))]
        .sort((x, y) => x.t - y.t || (x.k === 'q' ? -1 : 1));
    let prev = -Infinity, prevT = -Infinity;
    const out = new Map();
    for (const x of all) {
        const tie = x.t === prevT;                    // a P on its QRS (RP 0) may not move before it
        let t;
        for (let n = 0; n < 200; n++) { t = Math.round(x.t + (2 * rnd() - 1) * J); if ((tie ? t >= prev : t > prev) && t >= 0 && t <= durationMs) break; t = null; }
        if (t == null) t = tie ? prev : prev + 1;
        out.set(x.m, t); prev = t; prevT = x.t;
    }
    return {
        beats: beats.map(b => { const t = out.get(b); return { ...b, qrsOnMs: t, qrsOffMs: t + b.qrsWidthMs }; }),
        atrial: atrial.map(a => ({ ...a, tMs: out.get(a) })),
    };
}

const SEEDS = 50;
const rows = [];
for (const sc of [...SYNTH_SCENARIOS, ...EXTRA]) {
    const tl = expandTimeline(sc.timeline());
    const m = marksOf(tl);
    if (!m.beats.length) continue;
    const base = build(sc, m.beats, m.atrial, tl.durationMs);
    const b = sig(base);
    const res = {};
    for (const J of [20, 40]) {
        let same = 0;
        const diffKeys = {};
        for (let s = 1; s <= SEEDS; s++) {
            const jm = jitter(m, J, s * 7919 + J, tl.durationMs);
            const r = sig(build(sc, jm.beats, jm.atrial, tl.durationMs));
            const bad = KEYS.filter(k => r[k] !== b[k]);
            if (!bad.length) same++;
            else {
                for (const k of bad) diffKeys[k] = (diffKeys[k] || 0) + 1;
                if (VERBOSE) console.log(`    ${sc.id} ±${J} seed ${s}: ${bad.map(k => `${k} ${b[k]} → ${r[k]}`).join(' | ')}`);
            }
        }
        res[J] = { rate: same / SEEDS, diffKeys };
    }
    rows.push({ id: sc.id, base, res });
}

console.log('\nexample              ±20 ms   ±40 ms   (relations that moved)');
for (const { id, base, res } of rows) {
    const d = Object.entries({ ...res[20].diffKeys, ...res[40].diffKeys }).map(([k]) => k).join(', ');
    console.log(`  ${id.padEnd(19)} ${(100 * res[20].rate).toFixed(0).padStart(4)} %  ${(100 * res[40].rate).toFixed(0).padStart(4)} %   ${base.avRatio ?? '—'} ${d ? '(' + d + ')' : ''}`);
}
console.log('');
for (const { id, res } of rows) {
    ok(`${id}: unchanged under ±20 ms on all ${SEEDS} seeds`, res[20].rate === 1, JSON.stringify(res[20].diffKeys));
    ok(`${id}: unchanged under ±40 ms on ≥ 95 % of seeds (${(100 * res[40].rate).toFixed(0)} %)`, res[40].rate >= 0.95, JSON.stringify(res[40].diffKeys));
}
console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
