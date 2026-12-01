// Atrial anchoring (laddergram-core 1.36.0): fixed VA (re-entries) and fixed AV + atrial cycle (flutter, AT with
// block, 2:1 AV block) write the atrial marks, so the marks and the drawing are one truth.
//
//   node packages/laddergram-core/test/anchor.test.mjs
import { buildLadder } from '../engine.js';
import { anchorAtrial, anchorInput, anchorModeOf, suggestAV, isAnchorMark } from '../anchor.js';
import { extractFeatures } from '../features.js';
import { toLaddergramJson, fromLaddergramJson } from '../export.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')));
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const mkBeats = (qs, w = 80) => qs.map((q, i) => ({ id: `b${i}`, qrsOnMs: q, qrsOffMs: q + w, quality: 'normal', source: 'auto' }));
const regular = (n, rr, t0 = 100) => Array.from({ length: n }, (_, i) => t0 + i * rr);

console.log('\nAVNRT, VA 57: the detector\'s F marks (a flutter misread) are replaced by the retrograde P');
{
    const qs = regular(30, 310, 74);
    const beats = mkBeats(qs);
    const fMarks = qs.map((q, i) => ({ id: `f${i}`, tMs: q + 204, source: 'engine', role: 'F' }));
    const an = anchorAtrial({ beats, atrial: fMarks, reading: 'avnrt', anchor: { VA: 57 }, durationMs: 9500 });
    ok('mode V, VA 57 resolved', an.anchor?.mode === 'V' && an.anchor.VA === 57, JSON.stringify(an.anchor));
    ok('no F mark left', !an.atrial.some(a => a.role === 'F'));
    ok('one retrograde P per QRS at QRS onset + 57', an.atrial.length === 30 && an.atrial.every((a, i) => a.role === 'retroP' && near(a.tMs, qs[i] + 57) && a.beatId === `b${i}`));
    ok('written by the anchor (not measured)', an.atrial.every(isAnchorMark));
    ok('params: VA for the drawing', an.params.VA === 57);
    ok('a note says the F marks went', an.notes.some(n => /F/.test(n)));
    const L = buildLadder({ beats: an.beats, atrial: an.atrial, mechanism: 'avnrt', params: { ...an.params, anchor: an.anchor }, durationMs: 9500 });
    const retro = L.events.filter(e => e.role === 'p-retro').map(e => e.tMs);
    ok('the drawing\'s retrograde A sits on the marks', retro.length === 30 && retro.every((t, i) => near(t, qs[i] + 57)));
    const f = extractFeatures(L, an.beats, an.atrial, { readingId: 'avnrt' });
    ok('relations: no F mark, 30 anchored P', f.relations.counts.fMarks === 0 && f.relations.counts.anchoredP === 30, JSON.stringify(f.relations.counts));
    ok('anchored P never measured (RP basis includes_inferred)', f.relations.basis.rpVsPr !== 'measured', f.relations.basis.rpVsPr);
    const f0 = extractFeatures(buildLadder({ beats, atrial: fMarks, mechanism: 'avnrt', params: { VA: 57 }, durationMs: 9500 }), beats, fMarks, { readingId: 'avnrt' });
    ok('before anchoring the F marks are counted', f0.relations.counts.fMarks === 30);
    const again = anchorAtrial({ beats: an.beats, atrial: an.atrial, reading: 'avnrt', anchor: an.anchor, durationMs: 9500 });
    ok('idempotent: anchoring the anchored marks gives the same marks', JSON.stringify(again.atrial) === JSON.stringify(an.atrial));
}

console.log('\nyour P stays as a per-beat exception, and the drawing follows it');
{
    const qs = regular(10, 400);
    const beats = mkBeats(qs);
    const user = [{ id: 'u1', tMs: qs[3] + 95, source: 'user' }];
    const an = anchorAtrial({ beats, atrial: user, reading: 'avnrt', anchor: { VA: 50 }, durationMs: 4300 });
    const mine = an.atrial.find(a => a.id === 'u1');
    ok('your mark kept (source user), named the retrograde P of beat 4', mine && mine.source === 'user' && mine.role === 'retroP' && mine.beatId === 'b3');
    ok('the other nine at VA 50', an.atrial.filter(isAnchorMark).length === 9 && an.atrial.filter(isAnchorMark).every(a => near(a.tMs - qs[+a.beatId.slice(1)], 50)));
    const L = buildLadder({ beats: an.beats, atrial: an.atrial, mechanism: 'avnrt', params: an.params, durationMs: 4300 });
    const r3 = L.events.find(e => e.role === 'p-retro' && e.beatId === 'b3');
    ok('beat 4 drawn at your P (VA 95)', r3 && near(r3.tMs, qs[3] + 95), r3 && String(r3.tMs));
    const sug = anchorAtrial({ beats, atrial: [{ id: 'u0', tMs: qs[0] + 70, source: 'user' }, { id: 'u2', tMs: qs[2] + 80, source: 'user' }], reading: 'avnrt', durationMs: 4300 });
    ok('with no VA set, the VA is the median of your P (75)', sug.anchor.VA === 75, String(sug.anchor.VA));
}

console.log('\na found P right where the anchor puts one stays measured');
{
    const qs = regular(8, 450);
    const beats = mkBeats(qs);
    const found = qs.map((q, i) => ({ id: `e${i}`, tMs: q + 62, source: 'engine' }));
    const an = anchorAtrial({ beats, atrial: found, reading: 'avnrt', anchor: { VA: 57 }, durationMs: 4000 });
    ok('the detector\'s P within 40 ms kept (source engine, role retroP)', an.atrial.every(a => a.source === 'engine' && a.role === 'retroP'));
}

console.log('\northodromic AVRT, VA 120');
{
    const qs = regular(12, 360);
    const an = anchorAtrial({ beats: mkBeats(qs), atrial: [], reading: 'avrt', anchor: { VA: 120 }, durationMs: 4500 });
    ok('retrograde P at QRS + 120', an.atrial.length === 12 && an.atrial.every((a, i) => near(a.tMs, qs[i] + 120)));
    const L = buildLadder({ beats: mkBeats(qs), atrial: an.atrial, mechanism: 'avrt', params: an.params, durationMs: 4500 });
    ok('drawn on them', L.events.filter(e => e.role === 'p-retro').every((e, i) => near(e.tMs, qs[i] + 120)));
}

console.log('\nflutter 2:1, FR 260, F–F 260');
{
    const qs = regular(18, 520, 300);
    const beats = mkBeats(qs);
    const an = anchorAtrial({ beats, atrial: [], reading: 'flutter', anchor: { AV: 260, ratio: 2 }, durationMs: 9800 });
    ok('mode A, AA 260', an.anchor.mode === 'A' && an.anchor.AA === 260 && an.anchor.ratio === 2, JSON.stringify(an.anchor));
    const conducted = an.atrial.filter(a => a.conducts), blocked = an.atrial.filter(a => a.blocked);
    ok('one conducted F per QRS at QRS − 260', conducted.length === 18 && conducted.every((a, i) => near(a.tMs, qs[i] - 260)));
    ok('one blocked F halfway between conducted ones (+ the grid before and after)', blocked.length >= 17 && an.atrial.every(a => a.role === 'F'));
    ok('each QRS paired with its conducted F', an.beats.every((b, i) => b.pairedAtrialId === conducted[i].id));
    ok('flutter grid params set from the anchor', an.params.fWaveMs === 260 && an.params.fPhaseMs === qs[0] - 260);
    const L = buildLadder({ beats: an.beats, atrial: an.atrial, mechanism: 'flutter', params: an.params, durationMs: 9800 });
    const fev = L.events.filter(e => e.role === 'F');
    ok('the drawing\'s F waves are the anchored marks', fev.length === an.atrial.length && fev.every(e => an.atrial.some(a => a.id === e.atrialId)), `${fev.length} vs ${an.atrial.length}`);
    const iv = L.intervals.filter(i => i.PRms != null);
    ok('FR 260 on every conducted beat', iv.length === 18 && iv.every(i => near(i.PRms, 260)), JSON.stringify(iv.slice(0, 3).map(i => i.PRms)));
}

console.log('\nflutter with variable conduction (2:1 and 4:1 on one grid)');
{
    const qs = [300, 800, 1800, 2300, 3300, 3800, 4300, 5300];   // RR 500 (2:1) and 1000 (4:1); F–F 250
    const beats = mkBeats(qs);
    const an = anchorAtrial({ beats, atrial: [], reading: 'flutter', anchor: { AV: 240, AA: 250 }, durationMs: 5800 });
    const between = (i) => an.atrial.filter(a => a.blocked && a.tMs > qs[i] - 240 && a.tMs < qs[i + 1] - 240).length;
    ok('RR 500: one blocked F; RR 1000: three', between(0) === 1 && between(1) === 3 && between(2) === 1 && between(3) === 3, [0, 1, 2, 3].map(between).join(','));
    ok('every F on the 250 ms grid', an.atrial.slice(1).every((a, i) => near(a.tMs - an.atrial[i].tMs, 250, 1)));
}

console.log('\natrial tachycardia 2:1 and 2:1 AV block');
{
    const qs = regular(10, 700, 400);
    const at = anchorAtrial({ beats: mkBeats(qs), atrial: [], reading: 'at', anchor: { AV: 180, ratio: 2 }, durationMs: 7600 });
    ok('AT 2:1: conducted P at QRS − 180, blocked P halfway (role P)', at.atrial.filter(a => a.conducts).every((a, i) => near(a.tMs, qs[i] - 180))
        && at.atrial.filter(a => a.blocked).length >= 9 && at.atrial.every(a => a.role === 'P'));
    const qs2 = regular(8, 1200, 400);
    const avb = anchorAtrial({ beats: mkBeats(qs2), atrial: [{ id: 'p0', tMs: qs2[0] - 200, source: 'auto' }], reading: 'avb2_1', anchor: { AV: 200 }, durationMs: 9400 });
    ok('2:1 AV block: N:1 = 2 by default, P–P = RR/2', avb.anchor.ratio === 2 && avb.anchor.AA === 600, JSON.stringify(avb.anchor));
    ok('the found P at the conducted slot stays measured', avb.atrial.find(a => a.id === 'p0')?.source === 'auto');
    const L = buildLadder({ beats: avb.beats, atrial: avb.atrial, mechanism: 'avnodal', params: { ...avb.params, anchor: avb.anchor }, durationMs: 9400 });
    const f = extractFeatures(L, avb.beats, avb.atrial, { readingId: 'avb2_1' });
    ok('relations read 2:1', f.relations.avRatio === '2:1', String(f.relations.avRatio));
}

console.log('\nwhich readings anchor, and how');
ok('re-entries: V', ['avnrt', 'avrt', 'pjrt', 'jt', 'junctionalEscape', 'avrtAnti', 'atriofascicular'].every(r => anchorModeOf(r) === 'V'));
ok('VT: only with a VA', anchorModeOf('vt') === null && anchorModeOf('vt', { VA: 160 }) === 'V' && anchorModeOf('aivr', { VA: 200 }) === 'V');
ok('flutter, AT, 2:1, Mobitz II, 1st degree: A', ['flutter', 'at', 'avb2_1', 'avb2_type2', 'avb1'].every(r => anchorModeOf(r) === 'A'));
ok('Wenckebach, AF, complete block, PVC: none', ['avb2_type1', 'afib', 'avb3', 'pvc', 'nsvt'].every(r => anchorModeOf(r) === null));
ok('mode none turns it off', anchorModeOf('avnrt', { mode: 'none' }) === null);
ok('suggestAV from your P', suggestAV(mkBeats([500, 1300]), [{ id: 'u', tMs: 320, source: 'user' }, { id: 'v', tMs: 1110, source: 'user' }])?.AV === 185);

console.log('\nsaved and reopened: params.anchor and the anchored marks travel');
{
    const qs = regular(8, 330);
    const beats = mkBeats(qs);
    const an = anchorAtrial({ beats, atrial: [], reading: 'avnrt', anchor: { VA: 45 }, durationMs: 2900 });
    const params = { ...an.params, anchor: an.anchor };
    const L = buildLadder({ beats: an.beats, atrial: an.atrial, mechanism: 'avnrt', params, durationMs: 2900 });
    const back = fromLaddergramJson(JSON.parse(JSON.stringify(toLaddergramJson({ lead: 'II', fs: 500, durationMs: 2900, speed: 25, beats: an.beats, atrial: an.atrial,
        mechanism: 'avnrt', params, tiers: L.tiers, ladder: L, reading: 'avnrt' }))));
    ok('params.anchor kept', back.params.anchor?.mode === 'V' && back.params.anchor.VA === 45);
    ok('marks keep source anchor, role retroP, beatId', back.atrial.every((a, i) => a.source === 'anchor' && a.role === 'retroP' && a.beatId === `b${i}` && a.anchor === 'V'));
    const re = anchorInput({ beats: back.beats, atrial: back.atrial, mechanism: 'avnrt', params: back.params, durationMs: 2900, reading: 'avnrt' });
    ok('anchorInput on the saved file regenerates the same marks', JSON.stringify(re.atrial.map(a => [a.id, a.tMs])) === JSON.stringify(back.atrial.map(a => [a.id, a.tMs])));
    ok('anchorInput without params.anchor leaves the input alone', anchorInput({ beats, atrial: [], params: {} }).anchor === null);
}

console.log('\nVT read on the marks of an SVT + RBBB (every beat labelled RBBB, narrow in II): ventricular, VA 1:1');
{
    const qs = regular(20, 408, 206);
    const beats = mkBeats(qs, 90).map(b => ({ ...b, conduction: 'RBBB' }));
    const an = anchorAtrial({ beats, atrial: [], reading: 'vt', anchor: { VA: 75 }, durationMs: 8500 });
    const L = buildLadder({ beats: an.beats, atrial: an.atrial, mechanism: 'vt', params: { ...an.params, anchor: an.anchor }, durationMs: 8500 });
    ok('every beat a ventricular focus', L.events.filter(e => e.role === 'focus-ventricular').length === 20, JSON.stringify(L.events.map(e => e.role).filter((r, i, a) => a.indexOf(r) === i)));
    ok('no junctional focus', !L.events.some(e => e.role === 'focus-junctional'));
    ok('one retrograde P each', L.events.filter(e => e.role === 'p-retro').length === 20);
    const capture = mkBeats(qs, 90).map((b, i) => (i === 10 ? { ...b, qrsOffMs: b.qrsOnMs + 60 } : b));
    const L2 = buildLadder({ beats: capture, atrial: [], mechanism: 'vt', params: {}, durationMs: 8500 });
    ok('a beat clearly narrower than the run is not ventricular', L2.events.filter(e => e.role === 'focus-ventricular').length === 19);
}

console.log('\nVT with AV dissociation (mode D): a regular atrial grid of its own, every P dissociated');
{
    const qs = regular(24, 366, 176);
    const beats = mkBeats(qs, 168);
    const user = [{ id: 'u0', tMs: 300, source: 'user' }, { id: 'u1', tMs: 1050, source: 'user' }];
    ok('mode D only for a ventricular reading', anchorModeOf('vt', { mode: 'D' }) === 'D' && anchorModeOf('avnrt', { mode: 'D' }) === null);
    const an = anchorAtrial({ beats, atrial: user, reading: 'vt', anchor: { mode: 'D' }, durationMs: 9500 });
    ok('cycle from the two marks, phase from the first', an.anchor?.mode === 'D' && an.anchor.AA === 750 && an.anchor.phaseMs === 300, JSON.stringify(an.anchor));
    const P = an.atrial.map(a => a.tMs);
    ok('a P every 750 ms over the strip', P.length === 13 && P.slice(1).every((t, i) => near(t - P[i], 750, 1)));
    ok('the grid marks are anchored (yours kept)', an.atrial.filter(isAnchorMark).length === 11 && an.atrial.filter(a => a.source === 'user').length === 2);
    const L = buildLadder({ beats: an.beats, atrial: an.atrial, mechanism: 'vt', params: { anchor: an.anchor }, durationMs: 9500 });
    ok('VT drawn ventricular', L.events.filter(e => e.role === 'focus-ventricular').length === 24);
    const f = extractFeatures(L, an.beats, an.atrial, { readingId: 'vt' });
    ok('the P are dissociated', f.pWaves.filter(p => p.fate === 'dissociated').length >= 12, JSON.stringify(f.pWaves.map(p => p.fate)));
    const none = anchorAtrial({ beats, atrial: [], reading: 'vt', anchor: { mode: 'D' }, durationMs: 9500 });
    ok('no cycle, no marks: nothing written, a note asks for it', none.anchor === null && none.notes.some(n => /ciclo atrial/.test(n)));
    const j = toLaddergramJson({ lead: 'II', fs: 500, durationMs: 9500, beats: an.beats, atrial: an.atrial, mechanism: 'vt', params: { anchor: an.anchor }, tiers: ['A', 'AV', 'V'], ladder: L });
    ok('saved and reopened: anchor D kept', fromLaddergramJson(j).atrial.filter(a => a.anchor === 'D').length === 11);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
