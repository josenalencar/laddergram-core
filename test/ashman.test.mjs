// Ashman (laddergram-core 1.35.3): a wide QRS closing a long–short cycle in an irregular supraventricular rhythm.
// Two synthetic reference strips (marks only, no signal; test/fixtures/make-synthetic.mjs), shaped after two strips
// José hand-edited:
//   ashman-synthetic — AF, 19 QRS; b14 (15th) 212 ms wide after RR ≈ 670 → 398 ms, drawn conducted with the right
//                     branch blocked ("this is an ashman blocked in RBB").
//   pvc-synthetic    — the contrast: AF with a baseline RBBB on every conducted beat (all 108 ms); b7 (8th) is a
//                     ventricular extrasystole after a SHORT cycle (1080 → 662 → 454): not Ashman ("é uma extrassístole
//                     ventricular").
//
//   node packages/laddergram-core/test/ashman.test.mjs
import fs from 'node:fs';
import { buildLadder } from '../engine.js';
import { fromLaddergramJson } from '../export.js';
import { extractFeatures, ashmanCandidates, ASHMAN_MECHANISMS, FEATURE_VOCABULARY, RELATION_VOCABULARY } from '../features.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')));
const load = (f) => {
    const j = JSON.parse(fs.readFileSync(new URL(`./fixtures/${f}.laddergram.json`, import.meta.url)));
    return { json: j, ...fromLaddergramJson(j) };
};
const draw = (m, beats = m.beats) => {
    const L = buildLadder({ beats, atrial: m.atrial, mechanism: m.mechanism, params: m.params, tiers: m.tiers, durationMs: m.json.source.durationMs });
    return { L, F: extractFeatures(L, beats, m.atrial) };
};
const ids = (c) => c.map(x => x.beatId).join(',');
// seeded uniform jitter of every QRS (onset and offset together: the width is a measurement, not an onset)
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const jitter = (beats, J, seed) => { const r = rng(seed); return beats.map(b => { const d = Math.round((r() * 2 - 1) * J); return { ...b, qrsOnMs: b.qrsOnMs + d, qrsOffMs: b.qrsOffMs + d }; }); };

const ash = load('ashman-synthetic'), pvc = load('pvc-synthetic');

console.log('\nthe fixtures (synthetic)');
ok('ashman: marks only, synthetic, 19 QRS, b14 atrial + RBBB', ash.json.source.filename === 'synthetic-ashman-synthetic' && ash.beats.length === 19
    && ash.beats[14].id === 'b14' && ash.beats[14].origin === 'atrial' && ash.beats[14].conduction === 'RBBB' && ash.atrial.length === 0);
ok('pvc: 12 QRS, b7 a ventricular focus, the rest RBBB', pvc.json.source.filename === 'synthetic-pvc-synthetic' && pvc.beats.length === 12
    && pvc.beats[7].focus === 'ventricular' && pvc.beats.filter(b => b.id !== 'b7').every(b => b.conduction === 'RBBB'));

console.log('\nashmanCandidates');
{
    const c = ashmanCandidates(ash.beats, { mechanism: 'afib' });
    ok('the Ashman strip: b14 and only b14', ids(c) === 'b14', JSON.stringify(c));
    ok('b14: ratio ≈ 0.59 is marked, its long cycle the 2nd longest of the strip', c[0]?.ratioBand === 'marked' && c[0]?.longCycleRank === 2);
    ok('decision output carries no milliseconds', c.every(x => Object.keys(x).sort().join() === 'beatId,longCycleRank,ratioBand'));
    ok('the origin drawn does not matter (a PVC label is a candidate too)', ids(ashmanCandidates(ash.beats.map(b => b.id === 'b14' ? { id: b.id, qrsOnMs: b.qrsOnMs, qrsOffMs: b.qrsOffMs, quality: 'pvc' } : b), { mechanism: 'afib' })) === 'b14');
    ok('no mechanism given: same', ids(ashmanCandidates(ash.beats)) === 'b14');
    ok('pre-excited AF, VT, circuits: never', ['afibPre', 'vt', 'avnrt', 'avb3'].every(m => !ashmanCandidates(ash.beats, { mechanism: m }).length));
    ok('the irregular supraventricular rhythms', ['afib', 'flutter', 'at', 'avnodal'].every(m => ASHMAN_MECHANISMS.includes(m)));
    // b14 at 110 ms (≥ 1.3 × 96 fails at 124.8): not wide enough — the same cycles, no candidate
    ok('a 110 ms QRS after the same cycles is not a candidate', !ashmanCandidates(ash.beats.map(b => b.id === 'b14' ? { ...b, qrsOffMs: b.qrsOnMs + 110 } : b)).length);
    // the same coupling after an ordinary cycle: b12 moved so that b12 → b13 is 480 ms (about the median RR)
    const shortBefore = ash.beats.map(b => b.id === 'b12' ? { ...b, qrsOnMs: 7088 - 480, qrsOffMs: 7088 - 480 + 96 } : b);
    ok('the same wide QRS without a long cycle before it is not a candidate', !ashmanCandidates(shortBefore).length);
    // a long cycle but a coupling near it (ratio ≈ 0.9): move b14 later
    const late = ash.beats.map(b => b.id === 'b14' ? { ...b, qrsOnMs: 7088 + 600, qrsOffMs: 7088 + 812 } : b);
    ok('a long cycle and a coupling about as long is not a candidate', !ashmanCandidates(late).length);

    const p = ashmanCandidates(pvc.beats, { mechanism: 'afib' });
    ok('the PVC strip: no candidate (b7 after a short cycle, nothing wider than the strip)', p.length === 0, JSON.stringify(p));
    // baseline RBBB: the "clearly wider" test reads the strip's own median width (108 ms everywhere) — even a beat
    // after a long–short cycle at the strip's width is no aberrancy
    const widened = pvc.beats.map(b => ({ ...b, qrsOffMs: b.qrsOnMs + 140 }));          // a baseline RBBB of 140 ms
    const ls = widened.map(b => b.id === 'b6' ? { ...b, qrsOnMs: 5130 + 500, qrsOffMs: 5130 + 640 } : b);   // 1080 → 500 coupling
    ok('baseline RBBB at 140 ms: a beat after a long–short cycle at the strip\'s width is not a candidate', !ashmanCandidates(ls).length);
    ok('… but one clearly wider than the strip (190 ms) is', ids(ashmanCandidates(ls.map(b => b.id === 'b6' ? { ...b, qrsOffMs: b.qrsOnMs + 190 } : b))) === 'b6');
}

console.log('\nfeatures: the ashman flag and relations.aberrancy');
{
    const { F, L } = draw(ash);
    const b15 = F.beats[14];
    ok('beat 15: conducted from the AF, aberrant, ashman', b15.origin === 'atrial_fibrillation' && b15.flags.includes('aberrant') && b15.flags.includes('ashman'), JSON.stringify(b15));
    ok('no other beat flagged ashman', F.beats.filter(b => b.flags.includes('ashman')).length === 1);
    ok('relations.aberrancy: beat 15, RBBB, long–short, marked', JSON.stringify(F.relations.aberrancy) === JSON.stringify([{ beat: 15, conduction: 'RBBB', longShort: true, ratioBand: 'marked' }]), JSON.stringify(F.relations.aberrancy));
    ok('relations.ashmanCandidates: beat 15 drawn conducted', F.relations.ashmanCandidates.length === 1 && F.relations.ashmanCandidates[0].origin === 'atrial_fibrillation');
    ok('measured basis', F.relations.basis.aberrancy === 'measured' && F.relations.basis.ashmanCandidates === 'measured');
    ok('the ladder: AV, His, the RBB blocked, V through the LBB', L.paths.some(p => p.beatId === 'b14' && p.role === 'av') && L.paths.some(p => p.beatId === 'b14' && p.role === 'his')
        && L.paths.some(p => p.beatId === 'b14' && p.role === 'bb-block' && p.terminal === 'block' && p.to.tier === 'RBB')
        && L.paths.some(p => p.beatId === 'b14' && p.role === 'bb' && p.from.tier === 'LBB'));
    ok('vocabularies list them', FEATURE_VOCABULARY.flags.includes('ashman') && RELATION_VOCABULARY.ratioBand.includes('marked') && RELATION_VOCABULARY.longShort.includes(true));

    // the detector's call (a PVC) left on b14: a candidate drawn ventricular, no aberrancy entry
    const asPvc = ash.beats.map(b => b.id === 'b14' ? { id: b.id, qrsOnMs: b.qrsOnMs, qrsOffMs: b.qrsOffMs, quality: 'pvc', source: 'auto' } : b);
    const D = draw(ash, asPvc).F;
    ok('b14 left a PVC: ventricular, pvc flag, no ashman flag', D.beats[14].origin === 'ventricular' && D.beats[14].flags.includes('pvc') && !D.beats[14].flags.includes('ashman'));
    ok('… listed as an Ashman candidate drawn ventricular', D.relations.ashmanCandidates.length === 1 && D.relations.ashmanCandidates[0].origin === 'ventricular' && D.relations.aberrancy.length === 0);

    const P = draw(pvc).F;
    ok('PVC strip: b7 ventricular with the pvc flag', P.beats[7].origin === 'ventricular' && P.beats[7].flags.includes('pvc'));
    ok('PVC strip: no ashman flag, no candidate', P.beats.every(b => !b.flags.includes('ashman')) && P.relations.ashmanCandidates.length === 0);
    ok('PVC strip: the baseline RBBB on every beat is not aberrancy', P.relations.aberrancy.length === 0, JSON.stringify(P.relations.aberrancy));
}

console.log('\njitter: ±20 / ±40 ms on every QRS, 50 seeds');
for (const J of [20, 40]) {
    let same = 0, band = 0, pv = 0, feat = 0;
    for (let s = 1; s <= 50; s++) {
        const jb = jitter(ash.beats, J, s * 7919 + J);
        const c = ashmanCandidates(jb, { mechanism: 'afib' });
        if (ids(c) === 'b14') same++;
        if (c[0]?.ratioBand === 'marked') band++;
        if (!ashmanCandidates(jitter(pvc.beats, J, s * 104729 + J), { mechanism: 'afib' }).length) pv++;
        const F = draw(ash, jb).F;
        if (F.beats[14].flags.includes('ashman') && F.relations.aberrancy[0]?.longShort === true) feat++;
    }
    ok(`±${J}: Ashman strip, the candidate set is {b14} on every seed`, same === 50, `${same}/50`);
    ok(`±${J}: the ashman flag and longShort hold on every seed`, feat === 50, `${feat}/50`);
    ok(`±${J}: PVC strip, no candidate on any seed`, pv === 50, `${pv}/50`);
    // the band is a coarse description (≤ 0.65 marked), not part of the decision: at ±40 ms a 0.59 ratio crosses it
    ok(`±${J}: ratio band 'marked' on ≥ ${J === 20 ? 80 : 60} % of seeds`, band >= (J === 20 ? 40 : 30), `${band}/50`);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
