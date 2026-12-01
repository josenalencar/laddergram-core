// Dual AV-nodal response (laddergram-core 1.39.0): the reader gives ONE P to two QRS (both beats told,
// pairedAtrialId) — the P went down the fast pathway (the first QRS) and down the slow one (the later QRS, wavy).
// Tratado de ECG, Cap36_Fig08: PP 900, PR fast 160, PR slow 440, two of the five P conduct twice.
//
//   node packages/laddergram-core/test/dual-response.test.mjs
import { buildLadder } from '../engine.js';
import { toLaddergramJson, fromLaddergramJson } from '../export.js';
import { extractFeatures } from '../features.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')));

const atrial = [0, 1, 2, 3, 4].map(k => ({ id: 'a' + k, tMs: 200 + 900 * k, source: 'user' }));
const mk = (told) => {
    const beats = [];
    for (let k = 0; k < 5; k++) {
        const t = 200 + 900 * k, dual = k === 1 || k === 3;
        beats.push({ q: t + 160, a: dual && told ? 'a' + k : null });
        if (dual) beats.push({ q: t + 440, a: 'a' + k });
    }
    return beats.map((x, i) => ({ id: 'b' + i, qrsOnMs: x.q, qrsOffMs: x.q + 90, quality: 'normal', source: 'user', ...(x.a ? { pairedAtrialId: x.a } : {}) }));
};
const input = (beats) => ({ beats, atrial, mechanism: 'avnodal', tiers: ['A', 'AV', 'His', 'V'], durationMs: 4400 });

console.log('\ndual response: both beats of the P told');
{
    const L = buildLadder(input(mk(true)));
    const av = L.paths.filter(p => p.role === 'av'), slow = L.paths.filter(p => p.role === 'av-slow');
    ok('5 fast AV lines, straight', av.length === 5 && av.every(p => p.style === 'solid'));
    ok('2 slow AV lines, wavy, from the same P as a fast one', slow.length === 2 && slow.every(p => p.style === 'wavy')
        && slow.every(s => av.some(f => f.atrialId === s.atrialId && f.from.tMs === s.from.tMs)), JSON.stringify(slow));
    ok('the slow lines reach their own QRS (b2, b5)', slow.map(p => p.beatId).join() === 'b2,b5');
    ok('no junctional beat, no short-PR caution', !L.events.some(e => /focus/.test(e.role)) && !L.notes.some(n => /pr-short|junctional/.test(n.code ?? '')));
    const txt = L.notes.map(n => n.text ?? n).join('\n');
    ok('one dual-response note with both PR', /Dual AV-nodal response \(1:2\): 2 P conducted twice .*PR 160 ms.*PR 440 ms/.test(txt), txt);
    ok('no "PR over 200 ms" from the slow beats', !/over 200 ms|1st-degree/.test(txt), txt);
    ok('the slow beats are flagged on their intervals', L.intervals.filter(i => i.flags.includes('dual-slow')).map(i => i.beatId).join() === 'b2,b5');
    const f = extractFeatures(L, mk(true), atrial);
    ok('features: every beat conducted', f.beats.every(b => b.conducted), JSON.stringify(f.beats.map(b => [b.n, b.conducted, b.origin])));
    const back = fromLaddergramJson(JSON.parse(JSON.stringify(toLaddergramJson({ ...input(mk(true)), ladder: L }))));
    const L2 = buildLadder({ ...input(back.beats), atrial: back.atrial });
    ok('JSON round trip keeps the dual response', L2.paths.filter(p => p.role === 'av-slow').length === 2);
}

console.log('\nonly the late beat told: as before 1.39 (the P is the late beat\'s, the early one has no P)');
{
    const L = buildLadder(input(mk(false)));
    ok('no slow line, no dual note', !L.paths.some(p => p.role === 'av-slow') && !L.notes.some(n => /Dual/.test(n.text ?? n)));
}

console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
