// What a drawn ladder says, beat by beat and P by P (features.js, laddergram-core 1.34): a PVC with a compensatory
// pause, Wenckebach, 2:1, Mobitz II below the His, VT with AV dissociation and a capture, complete block, the
// circuits' retrograde P, inferred P waves — on the synthetic tracings' true marks. JSON, stable, and the ladder's
// own intervals[].flags filled from the same reading.
//
//   node packages/laddergram-core/test/features.test.mjs
import { makeExample } from '../synth.js';
import { buildLadder } from '../engine.js';
import { extractFeatures, FEATURE_VOCABULARY, RELATION_VOCABULARY, RELATION_TOLERANCES } from '../features.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')));
const section = (s) => console.log(`\n${s}`);
const W = { normal: 90, pvc: 150, capture: 90, fusion: 120, rbbb: 140, lbbb: 160, paced: 160, vt: 165, ivcd: 110 };
function truth(id) {
    const tr = makeExample(id).metadata.truth;
    const beats = tr.QRS.map((q, i) => ({ id: 'b' + i, qrsOnMs: q.t, qrsOffMs: q.t + (W[q.morph] ?? 140), qrsWidthMs: W[q.morph] ?? 140,
        quality: q.morph === 'pvc' ? 'pvc' : 'normal', source: 'user' }));
    const atrial = tr.P.map((p, i) => ({ id: 'a' + i, tMs: p.t, source: 'user' }));
    return { tr, beats, atrial };
}
function run(id, mechanism, params = {}, edit = null) {
    let { tr, beats, atrial } = truth(id);
    if (tr.flutter) { atrial = []; for (let t = tr.flutter.phaseMs; t < tr.durationMs; t += tr.flutter.cycleMs) atrial.push({ id: 'f' + atrial.length, tMs: t, source: 'user' }); }
    if (edit) ({ beats, atrial } = edit({ beats, atrial }));
    const ladder = buildLadder({ beats, atrial, mechanism, params, durationMs: tr.durationMs });
    return { ladder, beats, atrial, f: extractFeatures(ladder, beats, atrial, { readingId: mechanism }) };
}

section('shape and vocabulary');
{
    const { f, ladder } = run('wenckebach', 'avnodal');
    const b = f.beats[0], p = f.pWaves[0];
    ok('beats: n (1-based), tS (s, 2 decimals), origin, conducted, blockLevel, retrograde, prMs, rrMs, vaMs, rpMs, pattern, flags',
        b.n === 1 && Math.round(b.tS * 100) === b.tS * 100 && ['origin', 'conducted', 'blockLevel', 'retrograde', 'prMs', 'rrMs', 'vaMs', 'rpMs', 'pattern', 'flags'].every(k => k in b));
    ok('P waves: n, tS, fate, beatN of the QRS it conducted, inferred', p.n === 1 && 'fate' in p && p.beatN === 1 && p.inferred === false);
    ok('every origin, fate, pattern and flag is in the vocabulary', [...f.beats].every(x => FEATURE_VOCABULARY.origin.includes(x.origin) && (x.pattern == null || FEATURE_VOCABULARY.pattern.includes(x.pattern))
        && x.flags.every(fl => FEATURE_VOCABULARY.flags.includes(fl))) && f.pWaves.every(x => FEATURE_VOCABULARY.fate.includes(x.fate)));
    ok('summary: mechanism, readingId, conductionCounts', f.summary.mechanism === 'avnodal' && f.summary.readingId === 'avnodal' && f.summary.conductionCounts.conducted === 10);
    ok('JSON round-trips unchanged', JSON.stringify(JSON.parse(JSON.stringify(f))) === JSON.stringify(f));
    ok('stable: the same ladder and marks give the same features', JSON.stringify(run('wenckebach', 'avnodal').f) === JSON.stringify(f));
    ok('the ladder\'s intervals[].flags are filled with the beats\' flags', ladder.intervals.every((iv, i) => JSON.stringify(iv.flags) === JSON.stringify(f.beats[i].flags))
        && ladder.intervals.some(iv => iv.flags.includes('wenckebach')));
}

section('PVC with a compensatory pause (ventricular bigeminy)');
{
    const { f } = run('pvcBigeminy', 'pvc');
    const pvcs = f.beats.filter(b => b.origin === 'ventricular');
    ok(`6 ventricular, 6 sinus beats (${JSON.stringify(f.summary.origins)})`, pvcs.length === 6 && f.summary.origins.sinus === 6);
    ok('the PVCs are not conducted and carry the pvc flag', pvcs.every(b => !b.conducted && b.prMs == null && b.flags.includes('pvc')));
    ok('each PVC followed by a beat has a compensatory pause (coupling + pause = 2 sinus cycles)', pvcs.slice(0, -1).every(b => b.pattern === 'compensatory_pause'));
    ok('the last PVC (nothing after it) is only premature', pvcs.at(-1).pattern === 'premature');
    const after = f.pWaves.filter(p => p.fate === 'blocked_av');
    ok('the sinus P after each PVC does not conduct, concealed by it (afterEctopic), not AV block', after.length === 6 && after.every(p => p.afterEctopic));
    ok('no 2:1 and no blocked-P flag on the sinus beats (the PVCs explain the drops)', !f.beats.some(b => b.pattern === '2:1' || b.flags.includes('blocked_p_before')));
}

section('first beat whose P fell before the strip');
{
    const { f } = run('sinus', 'avnodal', {}, ({ beats, atrial }) => ({ beats: beats.map((b, i) => (i === 0 ? { ...b, qrsOnMs: 200, qrsOffMs: 290 } : b)), atrial: atrial.filter(a => a.tMs > 300) }));
    ok('the first beat is sinus with p_before_strip, not junctional', f.beats[0].origin === 'sinus' && f.beats[0].flags.includes('p_before_strip'), JSON.stringify(f.beats[0]));
    ok('the other beats are untouched', f.beats.slice(1).every(b => !b.flags.includes('p_before_strip')));
}

section('Wenckebach');
{
    const { f } = run('wenckebach', 'avnodal');
    ok('every conducted beat is in a Wenckebach cycle', f.beats.every(b => b.pattern === 'wenckebach' && b.conducted && b.origin === 'sinus'));
    const prs = f.beats.slice(0, 3).map(b => b.prMs);
    ok(`the PR lengthens within a cycle (${prs.join(' → ')} ms)`, prs[0] < prs[1] && prs[1] < prs[2]);
    ok('the beat after each drop: block in the AV node, shorter PR', f.beats.filter(b => b.blockLevel === 'av').length === 3 && f.beats[3].prMs < f.beats[2].prMs);
    ok('3 P blocked in the node, 10 conducted', f.summary.conductionCounts.blocked_av === 3 && f.summary.conductionCounts.conducted === 10);
}

section('2:1 AV block');
{
    const { f } = run('twoToOne', 'avnodal');
    ok('every conducted beat is 2:1', f.beats.every(b => b.pattern === '2:1'));
    ok('P alternate conducted / blocked in the node', f.pWaves.every((p, i) => p.fate === (i % 2 ? 'blocked_av' : 'conducted')));
    const infra = run('twoToOne', 'avnodal', { blockBelowHis: 1, HV: 70 }).f;
    ok('the same marks read below the His: the blocked P die below the His', infra.pWaves.filter(p => p.fate === 'blocked_his').length === 7 && infra.beats.slice(1).every(b => b.blockLevel === 'his'));
}

section('Mobitz II');
{
    const { f } = run('mobitz2', 'avnodal', { blockBelowHis: 1 });
    ok('constant PR, drops below the His', f.summary.conductionCounts.blocked_his === 4 && new Set(f.beats.map(b => b.prMs)).size === 1);
    ok('the beats around each drop are Mobitz II', f.beats.every(b => b.pattern === 'mobitz2'));
}

section('VT with AV dissociation and a capture beat');
{
    const { f } = run('vtDissociation', 'vt');
    const cap = f.beats.filter(b => b.origin === 'capture');
    ok(`the VT beats are ventricular, the narrow one a capture (${JSON.stringify(f.summary.origins)})`, cap.length === 1 && f.summary.origins.ventricular === 24);
    ok('the capture is conducted with a PR; the VT beats are not', cap[0].conducted && cap[0].prMs > 80 && f.beats.filter(b => b.origin === 'ventricular').every(b => !b.conducted));
    ok('the other P waves are dissociated (the last, at the end of the strip, open)', f.summary.conductionCounts.dissociated === 11 && f.summary.conductionCounts.open === 1);
    ok('the VT beats carry the dissociated flag', f.beats.filter(b => b.origin === 'ventricular').every(b => b.flags.includes('dissociated')));
    // the same strip with the P waves the report implies placed on the grid: they are drawn (VT keeps 'inferred' P)
    const inf = run('vtDissociation', 'vt', {}, ({ beats, atrial }) => ({ beats, atrial: atrial.map(a => ({ ...a, source: 'inferred' })) })).f;
    ok('inferred P waves are drawn in VT and flagged inferred', inf.summary.conductionCounts.dissociated === 11 && inf.pWaves.every(p => p.inferred) && inf.summary.nInferredP === 13);
    const auto = run('vtDissociation', 'vt', {}, ({ beats, atrial }) => ({ beats, atrial: atrial.map(a => ({ ...a, source: 'auto' })) })).f;
    ok('the delineator\'s P waves are still ignored in VT (not drawn)', auto.pWaves.every(p => p.fate === 'not_drawn'));
}

section('complete AV block, circuits, ectopic atrial beats');
{
    const chb = run('chb', 'avb3').f;
    ok('complete block: every P blocked, every QRS a junctional escape', chb.pWaves.every(p => p.fate === 'blocked_av') && chb.beats.every(b => b.origin === 'junctional' && !b.conducted));
    const vent = run('chbVent', 'avb3', { blockBelowHis: 1 }).f;
    ok('complete block below the His: ventricular escape, P blocked below the His', vent.beats.every(b => b.origin === 'ventricular') && vent.pWaves.every(p => p.fate === 'blocked_his'));
    const avrt = run('avrt', 'avrt', { VA: 140 }).f;
    ok('orthodromic AVRT: re-entry, retrograde, VA 140, the P marks retrograde', avrt.beats.every(b => b.origin === 'reentry' && b.retrograde && b.vaMs === 140) && avrt.pWaves.every(p => p.fate === 'retrograde'));
    ok('AVRT: the surface RP is read from the marks', avrt.beats.slice(0, -1).every(b => b.rpMs != null && Math.abs(b.rpMs - 140) <= 20));
    const pacs = run('pacs', 'avnodal').f;
    const pac = pacs.beats.find(b => b.origin === 'atrial_focus');
    ok('a conducted PAC: atrial focus, pac flag, a non-compensatory pause', pac && pac.flags.includes('pac') && pac.pattern === 'noncompensatory_pause');
    const blockedPac = pacs.pWaves.find(p => p.premature && p.fate === 'blocked_av');
    ok('a blocked PAC: premature P, not counted as AV block on the next beat', blockedPac && !pacs.beats.some(b => b.blockLevel));
    const jt = run('junctionalEscape', 'jt').f;
    ok('junctional rhythm: junctional origin', jt.beats.every(b => b.origin === 'junctional'));
}

section('relations (1.35): the topology, not the milliseconds');
{
    const R = (id, mech, params = {}, edit = null) => run(id, mech, params, edit).f.relations;
    const wk = R('wenckebach', 'avnodal');
    ok('schema: every key present, JSON round-trips, stable', ['pSequence', 'links', 'sources', 'avRatio', 'groups', 'periodicity', 'prTrend', 'prIncreasesBeforeBlock',
        'prFixedAroundBlocks', 'ppRegular', 'rrRegular', 'rpVsPr', 'premature', 'pauses', 'dissociation', 'counts', 'bands', 'blockLevel', 'basis', 'confidence'].every(k => k in wk)
        && JSON.stringify(JSON.parse(JSON.stringify(wk))) === JSON.stringify(wk) && JSON.stringify(R('wenckebach', 'avnodal')) === JSON.stringify(wk));
    ok(`Wenckebach: "${wk.pSequence}", 4:3 ×3, PR rising, not fixed`, wk.pSequence === 'C C C B C C C B C C C B C' && wk.avRatio === '4:3' && JSON.stringify(wk.groups) === '[3,3,3]'
        && wk.periodicity === '4:3, 4:3, 4:3' && wk.prTrend.every(t => t === 'increasing') && wk.prIncreasesBeforeBlock === true && wk.prFixedAroundBlocks === false);
    ok('links: P → the QRS it conducted, basis measured; sources P<n>', wk.links[0].qrs === 1 && wk.links[3].qrs === null && wk.links[3].fate === 'B' && wk.links.every(l => l.basis === 'measured')
        && wk.sources[3].source === 'P5');
    ok('every fate, source, ratio, trend and band is in the vocabulary', wk.links.every(l => RELATION_VOCABULARY.fate.includes(l.fate)) && RELATION_VOCABULARY.prTrend.includes(wk.prTrend[0])
        && RELATION_VOCABULARY.band.pr.includes(wk.bands.pr) && RELATION_VOCABULARY.confidence.includes(wk.confidence) && RELATION_TOLERANCES.prRiseMs === 60);
    const mz = R('mobitz2', 'avnodal', { blockBelowHis: 1 });
    ok(`Mobitz II: "${mz.pSequence}" (the P after the last QRS open), 3:2, PR stable and fixed around the blocks, level assumed below the His`,
        mz.pSequence === 'C C H C C H C C H C C O' && mz.avRatio === '3:2' && mz.prTrend.every(t => t === 'stable') && mz.prFixedAroundBlocks === true
        && mz.blockLevel === 'his' && mz.basis.blockLevel === 'assumed' && mz.counts.blockedHis_assumed === 3);
    const tw = R('twoToOne', 'avnodal');
    ok('2:1: ratio 2:1, groups of one (no PR trend to read)', tw.avRatio === '2:1' && tw.prTrend.every(t => t === null) && tw.prIncreasesBeforeBlock === null && tw.prFixedAroundBlocks === true);
    ok('high-grade 3:1', R('highGrade', 'avnodal').avRatio === '3:1');
    const chb = R('chb', 'avb3');
    ok('complete block: dissociated (measured: P and QRS regular, P → QRS sweeping the cycle)', chb.dissociation && chb.avRatio === 'dissociated' && chb.basis.dissociation === 'measured'
        && chb.ppRegular && chb.rrRegular && chb.sources.every(x => x.source === 'focus_j'));
    const vt = R('vtDissociation', 'vt');
    ok('VT: dissociated, one capture (source capture, its P linked), rpVsPr n/a', vt.dissociation && vt.avRatio === 'dissociated' && vt.counts.capture === 1
        && vt.sources.filter(x => x.source === 'capture').length === 1 && vt.sources.find(x => x.source === 'capture').p != null && vt.rpVsPr === 'n/a');
    ok('VT whose P drift slowly (PP ≈ 2 × RR): the dissociation rests on the reading, basis assumed', vt.basis.dissociation === 'assumed');
    ok('VT with 1:1 VA: retrograde, not dissociated, long RP', (() => { const w = R('wideTachy1to1', 'vt', { ectopicVA: 210 }); return !w.dissociation && w.avRatio === '1:1' && w.rpVsPr === 'long' && w.counts.retrograde === 11; })());
    ok('AVNRT: 1:1 retrograde, short RP', (() => { const a = R('avnrt', 'avnrt', { VA: 35 }); return a.avRatio === '1:1' && a.rpVsPr === 'short' && a.links.every(l => l.fate === 'R' && l.qrs === l.p); })());
    const big = R('pvcBigeminy', 'pvc');
    ok('bigeminy: the P after each PVC concealed (not AV block), 1:1, PVCs premature with compensatory pauses', big.avRatio === '1:1'
        && big.links.filter(l => l.concealed).length === 5 && big.premature.length === 6 && big.premature.every(x => x.origin === 'ventricular')
        && big.pauses.length === 5 && big.pauses.every(x => x.type === 'compensatory') && big.counts.ectopicV === 6);
    const pac = R('pacs', 'avnodal');
    ok('PACs: the blocked one premature (not AV block), the conducted one premature from an atrial focus', pac.avRatio === '1:1' && pac.links.some(l => l.premature && l.fate === 'B')
        && pac.premature.length === 1 && pac.premature[0].origin === 'atrial_focus' && pac.pauses[0].type === 'noncompensatory');
    const fl = R('flutter41', 'flutter');
    ok('flutter 4:1: the F waves conducted / blocked, sources flutter', fl.avRatio === '4:1' && fl.pSequence.startsWith('B B C B B B C') && fl.sources.every(x => x.source === 'flutter'));
    ok('AF: no atrial activity, no ratio, RR irregular', (() => { const a = R('af', 'afib'); return a.avRatio === null && a.pSequence === '' && a.rrRegular === false; })());
    ok('bands: PR long in 1st-degree block, QRS wide with RBBB', R('avb1', 'avnodal').bands.pr === 'long' && R('rbbb', 'avnodal').bands.qrs === 'wide');
    // a P placed from the diagnosis
    const inf = R('twoToOne', 'avnodal', {}, ({ beats, atrial }) => ({ beats, atrial: atrial.map((a, i) => (i % 2 ? { ...a, source: 'inferred' } : a)) }));
    ok('inferred P: their links say inferred, the relations built on them includes_inferred, confidence drops', inf.links[1].basis === 'inferred' && inf.basis.avRatio === 'includes_inferred'
        && inf.counts.inferredP === 7 && inf.confidence === 'low' && R('twoToOne', 'avnodal').confidence === 'high');
    ok('competing readings lower the confidence', run('twoToOne', 'avnodal').f.relations.confidence === 'high'
        && extractFeatures(run('twoToOne', 'avnodal').ladder, run('twoToOne', 'avnodal').beats, run('twoToOne', 'avnodal').atrial, { competing: 3 }).relations.confidence === 'medium');
}

console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
