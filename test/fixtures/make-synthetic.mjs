// Synthetic reference strips for the Ashman and flutter-grid suites (marks only, no signal, no patient).
// Every mark is generated here from a seeded generator; the only fixed numbers are the ones the tests are about
// (the long–short cycle that closes the aberrant beat, the PVC after a short cycle, the F grid). Regenerate with
//
//   node packages/laddergram-core/test/fixtures/make-synthetic.mjs
//
// and the files are byte-identical (createdAt is fixed).
import fs from 'node:fs';
import { buildLadder } from '../../engine.js';
import { toLaddergramJson } from '../../export.js';

const DUR = 10000, CREATED = '2026-12-01T00:00:00.000Z';
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const beat = (i, on, width, extra = {}) => ({ id: `b${i}`, qrsOnMs: on, qrsOffMs: on + width, rPeakMs: null, quality: 'normal',
    qrsWidthMs: null, source: 'auto', conduction: null, ...extra });
/** n cycles in [lo, hi] (seeded), scaled to add up to `sum`, rounded to 2 ms. */
function cycles(n, lo, hi, sum, seed) {
    const r = rng(seed), raw = Array.from({ length: n }, () => lo + r() * (hi - lo));
    const k = sum / raw.reduce((a, b) => a + b, 0);
    const out = raw.map(x => 2 * Math.round(x * k / 2));
    out[n - 1] += sum - out.reduce((a, b) => a + b, 0);
    return out;
}
const onsets = (start, rr) => rr.reduce((a, c) => (a.push(a[a.length - 1] + c), a), [start]);
function write(name, { beats, atrial, mechanism, params, tiers, lead }) {
    const ladder = buildLadder({ beats, atrial, mechanism, params, tiers, durationMs: DUR });
    const json = { ...toLaddergramJson({ filename: `synthetic-${name}`, lead, fs: 500, durationMs: DUR, speed: 25, beats, atrial, mechanism, params, tiers, ladder }), createdAt: CREATED };
    fs.writeFileSync(new URL(`./${name}.laddergram.json`, import.meta.url), JSON.stringify(json, null, 2) + '\n');
}

// ── Ashman: AF, 19 QRS of 96 ms; b14 212 ms wide, conducted with the right branch blocked, 398 ms after a 670 ms
//    cycle (b12 → b13, b13 at 7088 ms). That 670 is the 2nd longest cycle: one 720 ms cycle elsewhere (b2 → b3).
{
    const before = cycles(11, 390, 640, 7088 - 670 - 460 - 720, 11);
    before.splice(2, 0, 720);
    const rr = [...before, 670, 398, 520, 430, 590, 460];
    const on = onsets(460, rr);
    const beats = on.map((t, i) => (i === 14 ? beat(i, t, 212, { conduction: 'RBBB', origin: 'atrial' }) : beat(i, t, 96)));
    write('ashman-synthetic', { beats, atrial: [], mechanism: 'afib', params: {}, tiers: ['SN', 'A', 'AV', 'His', 'RBB', 'LBB', 'V'], lead: 'II' });
}

// ── PVC (the contrast): AF with a baseline RBBB on every conducted QRS (108 ms); b7 a ventricular extrasystole after
//    a SHORT cycle: b4 → b5 1080 ms (b5 at 5130), b5 → b6 662, b6 → b7 454.
{
    const rr = [...cycles(4, 760, 940, 5130 - 1080 - 620, 23), 1080, 662, 454, 950, 700, 730, 1010];
    const on = onsets(620, rr);
    const beats = on.map((t, i) => (i === 7
        ? beat(i, t, 108, { source: 'user', noConductedP: true, focus: 'ventricular' })
        : beat(i, t, 108, { conduction: 'RBBB' })));
    write('pvc-synthetic', { beats, atrial: [], mechanism: 'afib', params: {}, tiers: ['SN', 'A', 'AV', 'His', 'RBB', 'LBB', 'V'], lead: 'II' });
}

// ── Flutter 2:1 as an editor saved it before 1.35.5: 18 QRS of 144 ms, regular, each conducted from every other F of
//    a 271 ms grid (phase 514) with FR 344; two F onsets marked by hand (514, 1056); the delineator's 18 "P" sit
//    halfway between F waves (off the grid). params { fWaveMs: null }: no fit saved.
{
    const r = rng(37);
    const beats = Array.from({ length: 18 }, (_, j) => beat(j, 514 - 542 + 344 + 542 * j + 2 * Math.round((r() * 2 - 1) * 2), 144, { qrsWidthMs: 110 }));
    const auto = beats.map((b, j) => ({ id: `a${j}`, tMs: 514 + 271 * (2 * j - 2) + 136, source: 'auto' }));
    const user = [{ id: 'u0', tMs: 514, source: 'user' }, { id: 'u1', tMs: 1056, source: 'user' }];
    const atrial = [...auto, ...user].filter(a => a.tMs >= 0).sort((a, b) => a.tMs - b.tMs);
    write('flutter-synthetic', { beats, atrial, mechanism: 'flutter', params: { fWaveMs: null }, tiers: ['SN', 'A', 'AV', 'His', 'V'], lead: 'V1' });
}
