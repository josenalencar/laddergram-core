// Where a reader stops a P (30/11/2026): the AV node, inside the His ('intraHis', as the Mobitz II reading draws it)
// or below it ('His': with the bundle tiers drawn, both branches). Synthetic marks.
import { buildLadder } from '../engine.js';
import { toLaddergramJson, fromLaddergramJson } from '../export.js';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const atrial = [], beats = [];
for (let i = 0; i < 12; i++) {
    atrial.push({ id: `a${i}`, tMs: 200 + i * 760, source: 'user' });
    if (i % 4 !== 3) beats.push({ id: `b${i}`, qrsOnMs: 200 + i * 760 + 236, qrsOffMs: 200 + i * 760 + 326, quality: 'normal', source: 'auto', conduction: 'RBBB' });
}
const tiers = ['SN', 'A', 'AV', 'His', 'RBB', 'LBB', 'V'];
const run = (lvl) => buildLadder({ beats, atrial: atrial.map(a => a.id === 'a3' ? { ...a, blockedAt: lvl } : a), mechanism: 'avnodal', tiers, durationMs: 10000 });
const blocks = (L, id) => L.paths.filter(p => p.atrialId === id && p.terminal === 'block').map(p => p.from.tier).sort().join(',');
ok(blocks(run(null), 'a7') === 'His', 'as read: the Mobitz II block is drawn inside the His');
ok(blocks(run('intraHis'), 'a3') === 'His', "'intraHis': the P stops inside the His, like the reading");
ok(blocks(run('His'), 'a3') === 'LBB,RBB', "'His' with bundle tiers: the P stops in both branches");
ok(blocks(run('AV'), 'a3') === 'AV', "'AV': the P stops in the node");
const L = run('His');
ok(L.notes.some(n => /1 blocked P drawn where you stopped it: 1 below the His/.test(n)), 'a hand-placed block is named, not called an AV-node guess');
ok(!L.notes.some(n => /without a QRS in the PR window/.test(n)), 'and not left as unexplained');
const LI = run('intraHis');
const back = fromLaddergramJson(JSON.parse(JSON.stringify(toLaddergramJson({ beats, atrial: atrial.map(a => a.id === 'a3' ? { ...a, blockedAt: 'intraHis' } : a),
    mechanism: 'avnodal', params: {}, tiers: LI.tiers, ladder: LI, durationMs: 10000 }))));
ok(back?.atrial?.find(a => a.id === 'a3')?.blockedAt === 'intraHis', "'intraHis' survives the JSON round trip");
console.log(`\n${pass} ok, ${fail} fail`);
process.exitCode = fail ? 1 : 0;
