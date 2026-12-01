// Flutter F grid as marks, and the atrial wave hidden halfway in 2:1 (laddergram-core 1.35.5).
//   - synthetic 2:1 flutter (synth.js 'flutter21', F–F 210 ms) with only every other F marked — what a detector that
//     finds one atrial wave per QRS hands over;
//   - flutter-synthetic — a synthetic file shaped like one saved by the editor before this version: 18 QRS, regular 2:1, two F onsets
//     marked by him and 18 delineator "P"; params { fWaveMs: null } (the fit was not saved) and no F grid.
//
//   node packages/laddergram-core/test/flutter-grid.test.mjs
import fs from 'node:fs';
import { buildLadder, materializeFlutter, inferMidwayAtrial, conductingChoices, isInferredF, MIDWAY_NOTE } from '../engine.js';
import { fromLaddergramJson, toLaddergramJson } from '../export.js';
import { extractFeatures, ashmanConduction } from '../features.js';
import { SYNTH_SCENARIOS } from '../synth.js';
import { resolveMarkers, makeLayout, hitTest } from '../render.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')));
const roundTrip = (o) => fromLaddergramJson(JSON.parse(JSON.stringify(toLaddergramJson(o))));
const fIds = (L) => L.events.filter(e => e.role === 'F').map(e => e.atrialId);

console.log('\nsynthetic 2:1 flutter, every other F marked (one per QRS)');
const tl = SYNTH_SCENARIOS.find(s => s.id === 'flutter21').timeline();
const dur = tl.durationMs;
const beats = tl.QRS.map((q, i) => ({ id: `b${i}`, qrsOnMs: q.t, qrsOffMs: q.t + 90, quality: 'normal', source: 'auto' }));
const marked = tl.QRS.map((q, i) => ({ id: `u${i}`, tMs: q.t - 260, source: 'user' }));          // the conducting F of each QRS
const m = materializeFlutter({ beats, atrial: marked, params: {}, durationMs: dur });
ok('cycle fitted at RR/2 = 210 ms, phase on the marks', m.cycleMs === 210 && Math.abs(((m.phaseMs - 100) % 210 + 210) % 210) < 1, `${m.cycleMs} / ${m.phaseMs}`);
const mids = beats.slice(1).map((b, i) => (marked[i].tMs + marked[i + 1].tMs) / 2);
ok('an inferred F halfway between every two marked F (hidden in the QRS/T)',
    mids.every(t => m.atrial.some(a => isInferredF(a) && Math.abs(a.tMs - t) <= 1)), JSON.stringify(m.atrial.slice(0, 6)));
ok('your marks stay yours (role F), the grid F are inferred (role F)',
    m.atrial.filter(a => a.source === 'user').length === marked.length && m.atrial.every(a => a.role === 'F')
    && m.atrial.filter(a => a.source === 'inferred').length === m.inferred && m.inferred >= marked.length);
const again = materializeFlutter({ beats, atrial: m.atrial, params: {}, durationMs: dur });
ok('regenerating is idempotent (same ids, same times)', JSON.stringify(again.atrial) === JSON.stringify(m.atrial));
const moved = m.atrial.map(a => (a.id === 'u3' ? { ...a, tMs: a.tMs + 6 } : a));
const re = materializeFlutter({ beats, atrial: moved, params: {}, durationMs: dur });
ok('moving one of your marks re-fits the grid and keeps the inferred ids', re.atrial.filter(isInferredF).map(a => a.id).join() === m.atrial.filter(isInferredF).map(a => a.id).join());
const noGrid = materializeFlutter({ beats, atrial: [m.atrial.find(a => a.source === 'user'), ...m.atrial.filter(isInferredF)], params: {}, durationMs: dur });
ok('one F mark left: no cycle, the inferred F go', noGrid.atrial.length === 1 && !noGrid.atrial.some(isInferredF));

const L = buildLadder({ beats, atrial: m.atrial, mechanism: 'flutter', params: {}, durationMs: dur });
ok('every F wave on the ladder is a mark (the F events carry the mark ids)', fIds(L).every(id => m.atrial.some(a => a.id === id)), fIds(L).slice(0, 5).join());
ok('drawn: your F hollow (measured), the inferred F filled', L.events.filter(e => e.role === 'F').every(e => e.source === m.atrial.find(a => a.id === e.atrialId).source));
ok('note: onda atrial inferida no meio do ciclo (2:1)', L.notes.includes(MIDWAY_NOTE), JSON.stringify(L.notes));
const R = extractFeatures(L, beats, m.atrial).relations;
ok('relations.avRatio 2:1', R.avRatio === '2:1', R.avRatio);
ok('inferred F have basis inferred, your F measured; every QRS from the flutter',
    R.links.filter(l => m.atrial[l.p - 1].source === 'inferred').every(l => l.basis === 'inferred')
    && R.links.filter(l => m.atrial[l.p - 1].source === 'user').every(l => l.basis === 'measured')
    && R.sources.every(s => s.source === 'flutter'));
ok('the conducted F are yours, the blocked ones the hidden halfway F',
    R.links.filter(l => l.fate === 'C').every(l => m.atrial[l.p - 1].source === 'user')
    && R.links.filter(l => l.fate === 'B').every(l => m.atrial[l.p - 1].source === 'inferred'));

// the QRS "From" list offers the grid F waves, inferred included, and one of them can be named as the conducting F
const b4 = beats[4];
const ch = conductingChoices({ beat: b4, atrial: m.atrial, mechanism: 'flutter' });
ok('From lists the grid F waves: "F at X ms · FR Y", inferred ones flagged',
    ch.length >= 4 && ch.every(c => /^F at \d+ ms · FR \d+/.test(c.label)) && ch.some(c => c.inferred && / \(inferred\)$/.test(c.label)), ch.map(c => c.label).join(' | '));
const pick = ch.filter(c => c.inferred).pop();
const beatsP = beats.map(b => (b.id === b4.id ? { ...b, pairedAtrialId: pick.value } : b));
const LP = buildLadder({ beats: beatsP, atrial: m.atrial, mechanism: 'flutter', params: {}, durationMs: dur });
ok('an inferred F as pairedAtrialId: that F conducts the QRS', LP.paths.some(p => p.role === 'av' && p.beatId === b4.id && p.atrialId === pick.value));
const RP = extractFeatures(LP, beatsP, m.atrial).relations;
ok('… and relations follow the choice', RP.links[m.atrial.findIndex(a => a.id === pick.value)].fate === 'C'
    && RP.links[m.atrial.findIndex(a => a.id === pick.value)].qrs === 5);

// saved and reopened (and rebuilt as the PlantaoECG server does: fromLaddergramJson → buildLadder)
const params = { fWaveMs: L.flutter.cycleMs, fPhaseMs: L.flutter.phaseMs, fFitted: 1 };
const back = roundTrip({ beats: beatsP, atrial: m.atrial, mechanism: 'flutter', params, ladder: LP, durationMs: dur });
ok('export/import keeps fWaveMs, fPhaseMs, fFitted', back.params.fWaveMs === 210 && back.params.fPhaseMs === params.fPhaseMs && back.params.fFitted === 1, JSON.stringify(back.params));
ok('… your F marks (role F) and the inferred grid (source inferred, role F)',
    back.atrial.length === m.atrial.length && back.atrial.every((a, i) => a.id === m.atrial[i].id && a.source === m.atrial[i].source && a.role === 'F'));
ok('… and the QRS → F choice', back.beats.find(b => b.id === b4.id).pairedAtrialId === pick.value);
const LB = buildLadder({ beats: back.beats, atrial: back.atrial, mechanism: back.mechanism, params: back.params, durationMs: dur });
ok('rebuilt from the file: the same F waves, the same pairing', fIds(LB).join() === fIds(LP).join()
    && LB.paths.some(p => p.role === 'av' && p.beatId === b4.id && p.atrialId === pick.value));
const LN = buildLadder({ beats, atrial: back.atrial.filter(a => a.source !== 'user'), mechanism: 'flutter', params: back.params, durationMs: dur });
ok('marks lost: the saved fit stands in (fFitted)', LN.flutter.cycleMs === 210 && LN.flutter.phaseMs === params.fPhaseMs);
const LO = buildLadder({ beats, atrial: m.atrial, mechanism: 'flutter', params: { ...back.params, fWaveMs: 230, fFitted: null }, durationMs: dur });
ok('an F–F override (no fFitted) still wins over the marks', LO.flutter.cycleMs === 230 && !LO.flutter.fit);

console.log('\nthe synthetic saved file (fWaveMs null, two F marks, delineator P)');
const jj = JSON.parse(fs.readFileSync(new URL('./fixtures/flutter-synthetic.laddergram.json', import.meta.url)));
const jf = fromLaddergramJson(jj);
ok('as saved: params { fWaveMs: null }, 2 user marks of 20, 18 QRS', jf.params.fWaveMs === null && jf.atrial.length === 20
    && jf.atrial.filter(a => a.source === 'user').length === 2 && jf.beats.length === 18);
const jm = materializeFlutter({ beats: jf.beats, atrial: jf.atrial, params: jf.params, durationMs: jj.source.durationMs });
ok('re-fitted from his marks on reopen: F–F 271 ms, phase 514', jm.cycleMs === 271 && jm.phaseMs === 514, `${jm.cycleMs} / ${jm.phaseMs}`);
ok('the grid is materialised; the delineator P are gone, his two F stay', jm.atrial.filter(a => a.source === 'user').length === 2
    && !jm.atrial.some(a => a.source === 'auto') && jm.inferred >= 30);
const jL = buildLadder({ beats: jf.beats, atrial: jm.atrial, mechanism: 'flutter', params: jf.params, tiers: jf.tiers, durationMs: jj.source.durationMs });
const jR = extractFeatures(jL, jf.beats, jm.atrial).relations;
ok('relations.avRatio 2:1 on his file', jR.avRatio === '2:1', jR.avRatio);
const jb = jf.beats[8];
const jch = conductingChoices({ beat: jb, atrial: jm.atrial, mechanism: 'flutter' });
ok('his QRS can now choose WHICH F conducted it (F waves, not the delineator P)', jch.length >= 4 && jch.every(c => c.label.startsWith('F at ')), jch.map(c => c.label).join(' | '));
const jparams = { ...jf.params, fWaveMs: jL.flutter.cycleMs, fPhaseMs: jL.flutter.phaseMs, fFitted: 1 };
const jback = roundTrip({ beats: jf.beats, atrial: jm.atrial, mechanism: 'flutter', params: jparams, tiers: jf.tiers, ladder: jL, durationMs: jj.source.durationMs });
ok('saving now persists the fit (fWaveMs 271, fPhaseMs 514) and the grid', jback.params.fWaveMs === 271 && jback.params.fPhaseMs === 514
    && jback.atrial.filter(isInferredF).length === jm.inferred);
const jL2 = buildLadder({ beats: jback.beats, atrial: jback.atrial, mechanism: 'flutter', params: jback.params, tiers: jback.tiers, durationMs: jj.source.durationMs });
ok('and reopening draws the same F waves', fIds(jL2).join() === fIds(jL).join());

console.log('\n2:1 AV block: the blocked P hidden halfway');
const Q = [600, 1800, 3000, 4200, 5400, 6600, 7800];
const b21 = Q.map((t, i) => ({ id: `q${i}`, qrsOnMs: t, qrsOffMs: t + 90, quality: 'normal' }));
const p21 = Q.map((t, i) => ({ id: `p${i}`, tMs: t - 200, source: 'auto' }));
const mid = inferMidwayAtrial({ beats: b21, atrial: p21, durationMs: 8600 });
ok('one inferred P midway between each two found P (and before the first)', mid.added === 7
    && Q.slice(1).every((t, i) => mid.atrial.some(a => a.source === 'inferred' && a.role === 'mid' && Math.abs(a.tMs - (Q[i] + t) / 2 + 200) <= 1)));
ok('idempotent', JSON.stringify(inferMidwayAtrial({ beats: b21, atrial: mid.atrial, durationMs: 8600 }).atrial) === JSON.stringify(mid.atrial));
ok('found P twice per QRS already: nothing inferred', inferMidwayAtrial({ beats: b21, atrial: mid.atrial.map(a => ({ ...a, source: 'user', role: undefined })), durationMs: 8600 }).added === 0);
const irr = b21.map((b, i) => (i === 3 ? { ...b, qrsOnMs: b.qrsOnMs + 500, qrsOffMs: b.qrsOffMs + 500 } : b));
ok('irregular RR: nothing inferred', inferMidwayAtrial({ beats: irr, atrial: p21, durationMs: 8600 }).added === 0);
const L21 = buildLadder({ beats: b21, atrial: mid.atrial, mechanism: 'avnodal', params: {}, durationMs: 8600 });
ok('drawn blocked, inferred (filled), with the note', mid.atrial.filter(a => a.role === 'mid').every(a => L21.paths.some(p => p.atrialId === a.id && /block/.test(p.role)))
    && L21.notes.includes(MIDWAY_NOTE));
const R21 = extractFeatures(L21, b21, mid.atrial).relations;
ok('relations: 2:1, the hidden P basis inferred', R21.avRatio === '2:1' && R21.links.filter(l => mid.atrial[l.p - 1].role === 'mid').every(l => l.basis === 'inferred'));
const back21 = roundTrip({ beats: b21, atrial: mid.atrial, mechanism: 'avnodal', params: {}, ladder: L21, durationMs: 8600 });
ok('saved with role mid, source inferred', back21.atrial.filter(a => a.role === 'mid' && a.source === 'inferred').length === 7);

// shown and selectable like any mark: on the strip (dashed, hollow handle) and under the pointer
const view = { xOf: (t) => t / 10, tOf: (x) => x * 10 };
const lay = makeLayout({ groups: [['A', 'AV', 'V']] });
const mk = resolveMarkers({ beats: b21, atrial: mid.atrial }, view, lay);
ok('2:1 hidden P on the strip: one marker each, flagged inferred', mid.atrial.filter(a => a.role === 'mid').every(a => mk.some(x => x.inferred && Math.abs(x.x - a.tMs / 10) < 1)));
const hp = mid.atrial.find(a => a.role === 'mid');
const hit = hitTest({ view, layout: lay, beats: b21, atrial: mid.atrial }, hp.tMs / 10, lay.bands.A.top + 3);
ok('… and selectable', hit?.kind === 'atrial' && hit.id === hp.id, JSON.stringify(hit));
const mkF = resolveMarkers({ beats, atrial: m.atrial }, view, lay);
ok('flutter grid F on the strip: inferred markers for the grid, plain for yours', mkF.filter(x => x.inferred).length === m.inferred && mkF.filter(x => x.user).length === marked.length);

console.log('\nAshman: the conduction is the one chosen');
ok('RBBB by default', ashmanConduction({}) === 'RBBB' && ashmanConduction({ conduction: null }) === 'RBBB');
ok('LBBB, LAFB, LPFB and combinations kept', ['LBBB', 'LAFB', 'LPFB', 'RBBB+LAFB', 'RBBB+LPFB'].every(c => ashmanConduction({ conduction: c }) === c));
ok('over the pathway is not aberrancy: RBBB', ashmanConduction({ conduction: 'AP' }) === 'RBBB');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
