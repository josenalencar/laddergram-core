// Wenckebach notes (30/11/2026): baseline PR (the shortest, after each pause), the N:(N−1) of each complete cycle,
// a cycle cut by the strip's start, and a detector P at 0 ms that gives no PR. Synthetic marks.
import { buildLadder } from '../engine.js';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
// P every 660 ms from 0; cycles: P0 conducts (edge), P1 blocked, then 5 conducted + block, 6 conducted + block
const PRs = [300, null, 256, 330, 360, 382, 408, null, 252, 334, 360, 376, 384, 412, null];
const atrial = [], beats = [];
PRs.forEach((pr, i) => {
    const t = i * 660;
    atrial.push({ id: `a${i}`, tMs: t, source: i === 0 ? 'auto' : 'user' });
    if (pr != null) beats.push({ id: `b${i}`, qrsOnMs: t + pr, qrsOffMs: t + pr + 98, quality: 'normal', source: 'auto' });
});
const L = buildLadder({ beats, atrial, mechanism: 'avnodal', tiers: ['SN', 'A', 'AV', 'His', 'V'], durationMs: 10000 });
const notes = L.notes.join(' | ');
ok(/baseline PR 252 ms/.test(notes), 'the 1st-degree delay is the baseline (shortest) PR');
ok(/lengthening to 412 ms/.test(notes), 'the longest PR is the end of the progression');
ok(/3 blocked P/.test(notes), 'every blocked P is counted together');
ok(/cycles 6:5, 7:6/.test(notes), 'the ratio of each complete cycle');
ok(/cut by the start of the strip/.test(notes), 'the first cycle is cut by the strip');
ok(!/without a QRS in the PR window/.test(notes), 'the edge block is not left unexplained');
ok(L.intervals[0].PRms == null && L.intervals[0].flags.includes('p-at-strip-start'), 'a detector P at 0 ms gives no PR');
ok(L.intervals[1].PRms === 256, 'the next PR is measured');
console.log(`\n${pass} ok, ${fail} fail`);
process.exitCode = fail ? 1 : 0;
