// A beat conducted from the atria (laddergram-core 1.35.2): `origin: 'atrial'`, and 'offstrip' kept to the first
// beat(s) of the strip. The AF case behind it: 13 QRS in 10 s, no P marks, a 110 ms QRS at 7236 ms the detector
// marked PVC — conducted from the AF, not "before the tracing", and no dashed atrial line in the middle of the strip.
//
//   node packages/laddergram-core/test/atrial-origin.test.mjs
import { buildLadder, beatOriginChoices, offstripCandidates, resolveBeatOrigins, stripConductionMs, isAtrialOrigin,
         ATRIAL_ORIGIN_READINGS, MECHANISMS } from '../engine.js';
import { toLaddergramJson, fromLaddergramJson } from '../export.js';
import { extractFeatures, RELATION_VOCABULARY } from '../features.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')));
const mk = (qs, w = 90) => qs.map((q, i) => ({ id: 'b' + i, qrsOnMs: q, qrsOffMs: q + w, quality: 'normal', source: 'user' }));
const set = (beats, id, o) => beats.map(b => (b.id === id ? { ...b, ...o } : b));
const values = (c) => c.options.map(o => o.value);
const ofBeat = (L, id) => ({ ev: L.events.filter(e => e.beatId === id), paths: L.paths.filter(p => p.beatId === id) });
const dashedA = (L) => L.paths.filter(p => p.from.tier === 'A' && p.to.tier === 'A' && p.style === 'dashed');

// the AF case: 13 QRS, the 10th (index 9) at 7236 ms, 110 ms wide, marked PVC by the detector
const Q = [84, 820, 1610, 2300, 3150, 3900, 4620, 5480, 6300, 7236, 7900, 8700, 9450];
const afBeats = set(mk(Q), 'b9', { qrsOffMs: 7236 + 110, quality: 'pvc' });
const AF = { beats: afBeats, atrial: [], mechanism: 'afib', durationMs: 10000 };
const choicesOf = (input, id, ladder = buildLadder(input)) =>
    beatOriginChoices({ beat: input.beats.find(b => b.id === id), beats: input.beats, atrial: input.atrial, mechanism: input.mechanism, durationMs: input.durationMs, ladder });

console.log('\nAF, a mid-strip 110 ms beat marked PVC');
{
    const L = buildLadder(AF);
    const c = choicesOf(AF, 'b9', L);
    ok('as read: a ventricular focus', c.asRead === 'ventricular focus' && L.events.some(e => e.role === 'focus-ventricular' && e.beatId === 'b9'));
    ok('the dropdown has no offstrip, and offers "atrial (conduzido da FA)"', !values(c).includes('offstrip')
        && c.options.find(o => o.value === 'atrial')?.label === 'atrial (conduzido da FA)', JSON.stringify(values(c)));
    ok('only the first beat is an offstrip candidate', [...offstripCandidates(AF)].join() === 'b0');
    ok('no dashed atrial line anywhere but at the strip start', dashedA(L).every(p => p.from.tMs <= 40));

    const A = { ...AF, beats: set(afBeats, 'b9', { origin: 'atrial', quality: 'normal' }) };
    const LA = buildLadder(A);
    const { ev, paths } = ofBeat(LA, 'b9');
    ok('set atrial: no focus', !ev.some(e => /^focus/.test(e.role)));
    ok('set atrial: conducted from an f wave through the AV node, His and V', paths.some(p => p.role === 'av') && paths.some(p => p.role === 'his') && ev.some(e => e.role === 'qrs'));
    ok('set atrial: not offstrip, no dashed line mid-strip', !ev.some(e => e.role === 'p-offstrip') && dashedA(LA).every(p => p.from.tMs <= 40));
    ok('set atrial: the dropdown shows it selected', choicesOf(A, 'b9', LA).selected === 'atrial');
    // the detector's PVC label left on: 'atrial' still wins
    const L2 = buildLadder({ ...AF, beats: set(afBeats, 'b9', { origin: 'atrial' }) });
    ok('set atrial over a PVC label: still conducted, no focus', !ofBeat(L2, 'b9').ev.some(e => /^focus/.test(e.role)) && ofBeat(L2, 'b9').paths.some(p => p.role === 'av'));
    // an old file (1.35.1) with offstrip on that beat: read as atrial, drawn conducted, never dashed mid-strip
    const old = { ...AF, beats: set(afBeats, 'b9', { origin: 'offstrip', quality: 'normal' }) };
    const LO = buildLadder(old);
    ok('old file, offstrip mid-strip: drawn as atrial (conducted, no dashed line, no offstrip note for it)',
        !LO.events.some(e => e.role === 'p-offstrip' && e.beatId === 'b9') && dashedA(LO).every(p => p.from.tMs <= 40) && ofBeat(LO, 'b9').paths.some(p => p.role === 'av'));
    ok('old file: resolveBeatOrigins turns it into atrial', resolveBeatOrigins(old).find(b => b.id === 'b9').origin === 'atrial');
    ok('old file: the dropdown shows atrial, offers no offstrip', choicesOf(old, 'b9', LO).selected === 'atrial' && !values(choicesOf(old, 'b9', LO)).includes('offstrip'));
    // a wide (130 ms) beat with no conduction chosen: drawn conducted, the width noted
    const W = { ...AF, beats: set(afBeats, 'b9', { origin: 'atrial', quality: 'normal', qrsOffMs: 7236 + 130 }) };
    const LW = buildLadder(W);
    ok('wide, set atrial, no branch: conducted, aberrancy noted', ofBeat(LW, 'b9').paths.some(p => p.role === 'av') && LW.claims.some(c => c.code === 'atrial-origin-wide'));
    ok('wide, set atrial, a branch chosen: kept', buildLadder({ ...W, beats: set(W.beats, 'b9', { conduction: 'LBBB' }), tiers: ['A', 'AV', 'His', 'RBB', 'LBB', 'V'] })
        .paths.some(p => p.beatId === 'b9' && /bb/i.test(p.role) && p.terminal === 'block'));
}

console.log('\nthe first beat at 84 ms still gets offstrip');
{
    const L = buildLadder(AF);
    ok('afib: b0 offstrip, dashed at the edge', L.events.some(e => e.role === 'p-offstrip' && e.beatId === 'b0' && e.tMs === 0)
        && L.paths.some(p => p.role === 'atrium-offstrip' && p.beatId === 'b0' && p.style === 'dashed'));
    ok('afib: the dropdown offers offstrip on b0', values(choicesOf(AF, 'b0', L)).includes('offstrip'));
    const S = { beats: mk([84, 984, 1884, 2784]), atrial: [824, 1724, 2624].map((t, i) => ({ id: 'a' + i, tMs: t, source: 'user' })), mechanism: 'avnodal', durationMs: 3200 };
    ok('sinus: PR 160 from the strip', stripConductionMs(S) === 160);
    ok('sinus: b0 is a candidate, b1 (P before it) is not', offstripCandidates(S).has('b0') && !offstripCandidates(S).has('b1'));
    ok('sinus: offstrip on b0, atrial "conduzido da P" on b2', values(choicesOf(S, 'b0')).includes('offstrip')
        && !values(choicesOf(S, 'b2')).includes('offstrip') && choicesOf(S, 'b2').options.find(o => o.value === 'atrial')?.label === 'atrial (conduzido da P)');
    ok('a first QRS at 400 ms in sinus (PR 160) is not a candidate', !offstripCandidates({ ...S, beats: mk([400, 984, 1884, 2784]) }).has('b0'));
    // set atrial on the first beat at 84 ms: no P on the strip can have conducted it — drawn from the edge
    const L0 = buildLadder({ ...S, beats: set(S.beats, 'b0', { origin: 'atrial' }) });
    ok('sinus: atrial on the first beat with no P before it is drawn offstrip', L0.events.some(e => e.role === 'p-offstrip' && e.beatId === 'b0'));
}

console.log('\nsinus-type: a beat set atrial links to its P, else an inferred P at the median PR');
{
    const atrial = [824, 1724, 2624, 3524].map((t, i) => ({ id: 'a' + i, tMs: t, source: 'user' }));
    const beats = set(mk([984, 1884, 2784, 3684]), 'b2', { quality: 'pvc', qrsOffMs: 2784 + 140 });
    for (const mech of ['avnodal', 'pvc', 'at', 'hisExtra']) {
        const L = buildLadder({ beats: set(beats, 'b2', { origin: 'atrial', quality: 'normal' }), atrial, mechanism: mech, durationMs: 4000 });
        ok(`${mech}: linked to the preceding P (a2), no focus`, L.paths.some(p => p.beatId === 'b2' && p.atrialId === 'a2') && !ofBeat(L, 'b2').ev.some(e => /^focus/.test(e.role)));
    }
    // no P before it at a plausible PR (the P removed): an inferred atrial event at the median PR, solid, filled
    const noP = atrial.filter(a => a.id !== 'a2');
    const L = buildLadder({ beats: set(beats, 'b2', { origin: 'atrial', quality: 'normal' }), atrial: noP, mechanism: 'pvc', durationMs: 4000 });
    const e = L.events.find(x => x.role === 'p-inferred' && x.beatId === 'b2');
    ok('pvc, no P: an inferred atrial event at QRS − 160 ms, solid', e && e.tMs === 2784 - 160 && e.source === 'inferred'
        && L.paths.some(p => p.role === 'atrium-inferred' && p.beatId === 'b2' && p.style !== 'dashed') && !dashedA(L).length);
    const wp = buildLadder({ beats: set(mk([900, 1800, 2700]), 'b1', { origin: 'atrial' }), atrial: [{ id: 'a0', tMs: 800, source: 'user' }, { id: 'a2', tMs: 2600, source: 'user' }], mechanism: 'wpw', durationMs: 3000 });
    ok('wpw, no P: inferred, not a junctional focus', wp.events.some(x => x.role === 'p-inferred' && x.beatId === 'b1') && !wp.events.some(x => x.role === 'focus-junctional' && x.beatId === 'b1'));
    const fl = { beats: set(mk([1084, 2084, 3084]), 'b1', { quality: 'pvc' }), atrial: [{ id: 'f1', tMs: 300, source: 'user' }, { id: 'f2', tMs: 550, source: 'user' }], mechanism: 'flutter', durationMs: 3500 };
    const LF = buildLadder({ ...fl, beats: set(fl.beats, 'b1', { origin: 'atrial' }) });
    ok('flutter: set atrial takes an F wave', LF.paths.some(p => p.beatId === 'b1' && p.role === 'av' && /^F/.test(p.atrialId || '')) && !ofBeat(LF, 'b1').ev.some(x => /^focus/.test(x.role)));
    ok('flutter: label "atrial (conduzido do flutter)"', choicesOf(fl, 'b1').options.find(o => o.value === 'atrial')?.label === 'atrial (conduzido do flutter)');
}

console.log('\nwhich readings offer it');
{
    const S = { beats: mk([984, 1884, 2784]), atrial: [824, 1724, 2624].map((t, i) => ({ id: 'a' + i, tMs: t, source: 'user' })), durationMs: 3200 };
    const offered = (mechanism, beat = S.beats[1]) => values(beatOriginChoices({ beat, ...S, mechanism }));
    for (const m of ['avnodal', 'pvc', 'at', 'hisExtra', 'wpw', 'afib', 'afibPre', 'flutter']) ok(`${m}: offers atrial`, offered(m).includes('atrial'));
    for (const m of ['avb3', 'vt', 'paced', 'jt', 'avnrt', 'avrt', 'pjrt', 'avrtAnti', 'atriofascicular', 'bbrt']) ok(`${m}: no atrial`, !offered(m).includes('atrial'));
    ok('every mechanism is classified', MECHANISMS.every(m => typeof ATRIAL_ORIGIN_READINGS.has(m.id) === 'boolean'));
    ok('a paced beat is never offered atrial', !offered('avnodal', { ...S.beats[1], origin: 'paced' }).includes('atrial'));
    // complete block: 'atrial' is ignored (the QRS are escapes)
    const b3 = { beats: set(mk([84, 1584, 3084], 140), 'b1', { origin: 'atrial' }), atrial: [300, 1100, 1900, 2700].map((t, i) => ({ id: 'a' + i, tMs: t })), mechanism: 'avb3', durationMs: 3400 };
    ok('avb3: a beat saved atrial is still an escape', buildLadder(b3).events.some(e => e.role === 'focus-ventricular' && e.beatId === 'b1'));
}

console.log('\nexport / import');
{
    const beats = set(afBeats, 'b9', { origin: 'atrial', quality: 'normal' });
    const L = buildLadder({ ...AF, beats });
    const back = fromLaddergramJson(JSON.parse(JSON.stringify(toLaddergramJson({ ...AF, beats, ladder: L }))));
    ok('the ladder file keeps origin atrial', back.beats.find(b => b.id === 'b9').origin === 'atrial' && back.beats.filter(b => b.origin).length === 1);
    ok('and reopens as the same drawing', JSON.stringify(buildLadder({ ...AF, beats: back.beats }).paths.filter(p => p.beatId === 'b9')) === JSON.stringify(L.paths.filter(p => p.beatId === 'b9')));
    ok('isAtrialOrigin', isAtrialOrigin(back.beats.find(b => b.id === 'b9')) && !isAtrialOrigin({ origin: 'atrial', focus: 'ventricular' }));
}

console.log('\nfeatures / relations');
{
    const beats = set(afBeats, 'b9', { origin: 'atrial', quality: 'normal' });
    const f = extractFeatures(buildLadder({ ...AF, beats }), beats, []);
    const b = f.beats[9];
    ok('afib: origin atrial_fibrillation, conducted, not a PVC', b.origin === 'atrial_fibrillation' && b.conducted && !b.flags.includes('pvc'), JSON.stringify(b));
    ok('afib: relations source fibrillation', f.relations.sources[9].source === 'fibrillation');
    const before = extractFeatures(buildLadder(AF), afBeats, []);
    ok('afib, as read: the PVC was ventricular / focus_v', before.beats[9].origin === 'ventricular' && before.relations.sources[9].source === 'focus_v');

    const atrial = [824, 1724, 3524].map((t, i) => ({ id: 'a' + i, tMs: t, source: 'user' }));
    const sb = set(mk([984, 1884, 2784, 3684], 90), 'b2', { origin: 'atrial', qrsOffMs: 2784 + 130 });
    for (const [mech, origin, source] of [['avnodal', 'sinus', 'P_inferred'], ['at', 'atrial_focus', 'focus_a']]) {
        const F = extractFeatures(buildLadder({ beats: sb, atrial, mechanism: mech, durationMs: 4000 }), sb, atrial);
        const x = F.beats[2], s = F.relations.sources[2];
        ok(`${mech}: no P, inferred — origin ${origin}, conducted, pBasis inferred, aberrant`, x.origin === origin && x.conducted && x.pBasis === 'inferred' && x.flags.includes('aberrant'), JSON.stringify(x));
        ok(`${mech}: relations source ${source}, basis inferred`, s.source === source && s.basis === 'inferred', JSON.stringify(s));
    }
    ok('P_inferred is in the vocabulary', RELATION_VOCABULARY.source.includes('P_inferred'));
    const withP = [...atrial, { id: 'a9', tMs: 2624, source: 'user' }].sort((a, b) => a.tMs - b.tMs);
    const FP = extractFeatures(buildLadder({ beats: sb, atrial: withP, mechanism: 'avnodal', durationMs: 4000 }), sb, withP);
    ok('avnodal with its P: sinus, source P3', FP.beats[2].origin === 'sinus' && FP.relations.sources[2].source === 'P3', JSON.stringify(FP.relations.sources[2]));
}

console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
