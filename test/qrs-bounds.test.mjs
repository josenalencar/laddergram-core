// QRS onset/offset on a small, noisy QRS (laddergram-core 1.35.4) and the per-beat qrsSource in the file format.
import { detectMarks } from '../detect.js';
import { SYNTH_SCENARIOS, makeExample } from '../synth.js';
import { toLaddergramJson, fromLaddergramJson } from '../export.js';
import { buildLadder } from '../engine.js';
import { lowVoltageAf } from './lowVoltageAf.mjs';

let pass = 0, fail = 0;
const ok = (name, cond) => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name));
const nearest = (beats, t) => beats.reduce((b, x) => (!b || Math.abs(x.qrsOnMs - t) < Math.abs(b.qrsOnMs - t) ? x : b), null);

// low-voltage AF, lead II alone: 6 % of the peak slope finds no flat stretch (the old walk ran to the window's
// edge: onsets ~110 ms early, widths ~350 ms); the noise level finds the QRS
{
    const r = lowVoltageAf();
    const m = detectMarks({ leads: { II: r.leads.II }, sampleRate: r.sampleRate });
    const err = r.truth.map(t => nearest(m.beats, t).qrsOnMs - t);
    ok(`low-voltage AF: every QRS found (${m.beats.length}/${r.truth.length})`, m.beats.length === r.truth.length);
    ok(`low-voltage AF: the 6 % rule failed here and the noise level was used (${m.qrsLevel})`, m.qrsLevel === 'noise');
    ok(`low-voltage AF: single-lead onsets within ±20 ms (${err.join(' ')})`, err.every(e => Math.abs(e) <= 20));
    const w = m.beats.map(b => b.qrsOffMs - b.qrsOnMs);
    ok(`low-voltage AF: widths 50–130 ms, not the window (${w[0]} ms)`, w.every(x => x >= 50 && x <= 130));
}
// every normal synthetic strip: the 6 % walk works, so the bounds are the ones it always gave
for (const sc of SYNTH_SCENARIOS.filter(s => s.expect !== 'paced')) {
    const m = detectMarks(makeExample(sc.id), { lead: 'II' });
    ok(`${sc.id}: lead II bounds from the 6 % rule (unchanged)`, m.qrsLevel === 'slope');
}
// a QRS buried in noise: whatever level finds it, never the window's edge
{
    let st = 5; const rnd = () => { st = (Math.imul(st, 1664525) + 1013904223) >>> 0; return st / 4294967296; };
    const r = lowVoltageAf({ scale: 0.06, noise: 0.06 });
    const II = Float32Array.from(r.leads.II, v => v + 0.05 * (rnd() - 0.5));
    const m = detectMarks({ leads: { II }, sampleRate: 500 });
    ok(`a buried QRS never measures the window's 160 ms before R (level ${m.qrsLevel})`, m.beats.filter(b => b.quality !== 'pvc').every(b => b.qrsOffMs - b.qrsOnMs <= 200));
}
// qrsSource travels with the beat; anything else is dropped
{
    const beats = [{ id: 'b0', qrsOnMs: 300, qrsOffMs: 400, qrsSource: 'delineator' }, { id: 'b1', qrsOnMs: 1100, qrsOffMs: 1190, qrsSource: 'detector' },
                   { id: 'b2', qrsOnMs: 1900, qrsOffMs: 1990, qrsSource: 'guess' }, { id: 'b3', qrsOnMs: 2700, qrsOffMs: 2790 }];
    const atrial = [{ id: 'a0', tMs: 140 }, { id: 'a1', tMs: 940 }, { id: 'a2', tMs: 1740 }, { id: 'a3', tMs: 2540 }];
    const ladder = buildLadder({ beats, atrial, mechanism: 'avnodal', params: {}, durationMs: 3200 });
    const saved = toLaddergramJson({ lead: 'II', fs: 500, durationMs: 3200, speed: 25, beats, atrial, mechanism: 'avnodal', params: {}, ladder });
    const back = fromLaddergramJson(JSON.parse(JSON.stringify(saved)));
    ok('qrsSource written', saved.beats[0].qrsSource === 'delineator' && saved.beats[1].qrsSource === 'detector');
    ok('an unknown or missing qrsSource is not written', !('qrsSource' in saved.beats[2]) && !('qrsSource' in saved.beats[3]));
    ok('qrsSource read back', back.beats[0].qrsSource === 'delineator' && back.beats[1].qrsSource === 'detector' && !('qrsSource' in back.beats[3]));
    const forged = fromLaddergramJson({ ...JSON.parse(JSON.stringify(saved)), beats: saved.beats.map(b => ({ ...b, qrsSource: 'x' })) });
    ok('a forged qrsSource is dropped on import', forged.beats.every(b => !('qrsSource' in b)));
}
console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
