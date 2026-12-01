// The competing readings of a known diagnosis (candidates.js, laddergram-core 1.34): the article's four
// differentials on the synthetic tracings' true marks — the family, the answer key's reading first, the engine's
// own verdicts, the measured VA, and discriminators that never claim the surface ECG proves a circuit.
//
//   node packages/laddergram-core/test/candidates.test.mjs
import { makeExample } from '../synth.js';
import { MECHANISMS } from '../engine.js';
import { plausibility } from '../rhythm.js';
import { candidateReadings, candidateFamily, CANDIDATE_FAMILIES } from '../candidates.js';
import { measuredTimings } from '../figures.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')));
const section = (s) => console.log(`\n${s}`);
const W = { normal: 90, pvc: 150, capture: 90, fusion: 120, rbbb: 140, lbbb: 160, paced: 160, vt: 165, ivcd: 110 };
function truthMarks(id) {
    const tr = makeExample(id).metadata.truth;
    const beats = tr.QRS.map((q, i) => ({ id: 'b' + i, qrsOnMs: q.t, qrsOffMs: q.t + (W[q.morph] ?? 140), qrsWidthMs: W[q.morph] ?? 140,
        quality: q.morph === 'pvc' ? 'pvc' : 'normal', source: 'user', ...(q.capture ? { origin: 'capture' } : {}) }));
    const atrial = tr.P.map((p, i) => ({ id: 'a' + i, tMs: p.t, source: 'user' }));
    return { beats, atrial };
}
const ids = (list) => list.map(c => c.id);

section('the families');
{
    const s = truthMarks('svtShortRP'), l = truthMarks('svtLongRP'), w = truthMarks('wideTachy1to1'), t = truthMarks('twoToOneIvcd');
    ok('short-RP SVT → shortRP', candidateFamily('avnrt', s.beats, s.atrial) === 'shortRP');
    ok('long-RP SVT → longRP', candidateFamily('pjrt', l.beats, l.atrial) === 'longRP');
    ok('the report\'s "svt" on a long-RP strip → longRP', candidateFamily('svt', l.beats, l.atrial) === 'longRP');
    ok('VT → wideQRS', candidateFamily('vt', w.beats, w.atrial) === 'wideQRS');
    ok('an SVT the report gives a bundle-branch block → wideQRS', candidateFamily({ readingId: 'avnrt', mechanism: 'avnrt', beatConduction: { type: 'LBBB', scope: 'all' } }, s.beats, s.atrial) === 'wideQRS');
    ok('2:1 block → twoToOne', candidateFamily('avb2_1', t.beats, t.atrial) === 'twoToOne');
    const sin = truthMarks('sinus');
    ok('sinus, PVCs, Wenckebach, AF → no differential', ['avnodal', 'pvc', 'avb2_type1', 'afib'].every(r => candidateReadings(r, sin.beats, sin.atrial).length === 0));
    ok('an ectopic atrial rhythm (not a tachycardia) → no differential', candidateReadings('ectopicAtrial', sin.beats, sin.atrial).length === 0);
}

section('the answer key\'s reading first, then the article\'s order');
{
    const s = truthMarks('svtShortRP');
    ok('AVNRT key: typical AVNRT, AVRT, AT, JT', ids(candidateReadings('avnrt', s.beats, s.atrial)).join() === 'avnrt_typical,avrt,at_short,jt');
    ok('JT key: JT first, the rest in order', ids(candidateReadings('jt', s.beats, s.atrial)).join() === 'jt,avnrt_typical,avrt,at_short');
    const l = truthMarks('svtLongRP');
    ok('PJRT key: PJRT, atypical AVNRT, AT', ids(candidateReadings('pjrt', l.beats, l.atrial)).join() === 'pjrt,avnrt_atypical,at_long');
    ok('AVNRT key on a long RP: atypical AVNRT first', candidateReadings('avnrt', l.beats, l.atrial)[0].id === 'avnrt_atypical');
    const w = truthMarks('wideTachy1to1');
    ok('VT key: VT, SVT with aberrancy, antidromic AVRT', ids(candidateReadings('vt', w.beats, w.atrial)).join() === 'vt,svt_aberrant,avrtAnti');
    const aber = candidateReadings({ readingId: 'avnrt', mechanism: 'avnrt', params: {}, beatConduction: { type: 'RBBB', scope: 'all' } }, w.beats, w.atrial);
    ok('SVT + RBBB key: the aberrant reading first, with the report\'s RBBB and the branch tiers',
        aber[0].id === 'svt_aberrant' && aber[0].beatConduction.type === 'RBBB' && aber[0].tiers.includes('RBB') && aber[0].tiers.includes('LBB'));
    const t = truthMarks('twoToOneIvcd');
    ok('2:1 key: nodal, infra-His, concealed His extrasystoles', ids(candidateReadings('avb2_1', t.beats, t.atrial)).join() === 'avb2_1_nodal,avb2_1_infra,hisExtra');
    const infra = candidateReadings({ readingId: 'avb2_1', mechanism: 'avnodal', params: { blockBelowHis: 1 } }, t.beats, t.atrial);
    ok('2:1 key with block below the His: infra-His first', infra[0].id === 'avb2_1_infra');
    ok('exactly one candidate is the primary', [candidateReadings('avnrt', s.beats, s.atrial), infra].every(l => l.filter(c => c.primary).length === 1 && l[0].primary));
}

section('timings and drawings come from the figures and the marks');
{
    const s = truthMarks('svtShortRP');
    const c = candidateReadings('avnrt', s.beats, s.atrial);
    // shift every P 25 ms later: the readings follow the marks, not the figure's preset
    const later = s.atrial.map(a => ({ ...a, tMs: a.tMs + 25 }));
    const want = measuredTimings(s.beats, later).VA;
    const c2 = candidateReadings('avnrt', s.beats, later);
    ok(`the 1:1 readings carry the measured VA (${want} ms), not the figure's 80`, want != null && want !== 80
        && ['avnrt_typical', 'avrt', 'jt'].every(id => c2.find(x => x.id === id).params.VA === want));
    const t = truthMarks('twoToOneIvcd');
    const infra = candidateReadings('avb2_1', t.beats, t.atrial).find(x => x.id === 'avb2_1_infra');
    ok('infra-His 2:1: block below the His, HV 70 (Figure 5B)', infra.params.blockBelowHis === 1 && infra.params.HV === 70 && infra.tiers.includes('His'));
    const vd = truthMarks('vtDissociation');
    const vt = candidateReadings('vt', vd.beats, vd.atrial).find(x => x.id === 'vt');
    ok('VT with dissociation: no retrograde VA forced from the 1:1 figure', vt.params.ectopicVA == null);
    const all = [...c, ...candidateReadings('vt', vd.beats, vd.atrial), ...candidateReadings('avb2_1', t.beats, t.atrial)];
    ok('every candidate draws with a mechanism the engine knows', all.every(x => MECHANISMS.some(m => m.id === x.mechanism)));
    ok('JSON round-trips unchanged', JSON.stringify(JSON.parse(JSON.stringify(all))) === JSON.stringify(all));
    ok('stable: the same marks give the same list', JSON.stringify(candidateReadings('avnrt', s.beats, s.atrial)) === JSON.stringify(c));
}

section('verdicts are the engine\'s own');
{
    for (const [id, prim] of [['svtShortRP', 'avnrt'], ['svtLongRP', 'pjrt'], ['wideTachy1to1', 'vt'], ['vtDissociation', 'vt'], ['twoToOneIvcd', 'avb2_1']]) {
        const { beats, atrial } = truthMarks(id);
        const v = plausibility(beats, atrial).verdicts;
        const c = candidateReadings(prim, beats, atrial);
        ok(`${id}: verdict = plausibility's for every candidate`, c.every(x => x.verdict === v[x.mechanism].status && x.reasons.length === v[x.mechanism].reasons.length));
    }
    const vd = truthMarks('vtDissociation');
    const c = candidateReadings('vt', vd.beats, vd.atrial);
    ok('VT with AV dissociation: antidromic AVRT excluded (AVRT needs 1:1)', c.find(x => x.id === 'avrtAnti').verdict === 'excluded');
    // a hand-made short-RP tachycardia with the P 30 ms after each QRS: orthodromic AVRT excluded (< 50 ms), PJRT out of the family
    const beats = Array.from({ length: 12 }, (_, i) => ({ id: 'b' + i, qrsOnMs: 300 + i * 360, qrsOffMs: 390 + i * 360, qrsWidthMs: 90, quality: 'normal' }));
    const atrial = beats.map((b, i) => ({ id: 'a' + i, tMs: b.qrsOnMs + 30 }));
    const sr = candidateReadings('avnrt', beats, atrial);
    ok('RP 30 ms: orthodromic AVRT excluded, typical AVNRT not', sr.find(x => x.id === 'avrt').verdict === 'excluded' && sr[0].verdict !== 'excluded');
}

section('the discriminators');
{
    const all = Object.values(CANDIDATE_FAMILIES).flat();
    const s = truthMarks('svtShortRP'), l = truthMarks('svtLongRP'), w = truthMarks('wideTachy1to1'), t = truthMarks('twoToOneIvcd');
    const list = [...candidateReadings('avnrt', s.beats, s.atrial), ...candidateReadings('pjrt', l.beats, l.atrial),
                  ...candidateReadings('vt', w.beats, w.atrial), ...candidateReadings('avb2_1', t.beats, t.atrial)];
    ok(`all ${all.length} candidates appear across the families`, all.every(id => list.some(c => c.id === id)));
    ok('every one has Portuguese and English labels and discriminators', list.every(c => c.label_pt && c.label_en && c.discriminator_pt && c.discriminator_en));
    ok('short: one or two sentences (≤ 260 characters)', list.every(c => c.discriminator_pt.length <= 260 && c.discriminator_en.length <= 260));
    ok('never "the ECG proves / diagnoses"', list.every(c => !/\b(prova|proves|diagnostica|diagnoses) (o|a|the) (circuito|circuit|mecanismo|mechanism)\b/i.test(c.discriminator_pt + ' ' + c.discriminator_en)));
    ok('the AVNRT clue quotes the article (RP ≤ 70 ms in V1; the 90 ms cut-off; pseudo-S/r′)', /70 ms em V1/.test(list[0].discriminator_pt) && /90 ms/.test(list[0].discriminator_pt) && /pseudo-r′/.test(list[0].discriminator_pt));
    ok('the 2:1 clues say only the His electrogram proves the level', list.filter(c => c.id.startsWith('avb2_1')).every(c => /eletrograma do His/.test(c.discriminator_pt)));
}

console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
