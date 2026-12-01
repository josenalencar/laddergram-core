// A first QRS whose atrial activation fell before the strip began (laddergram-core 1.35.1): conducted from the
// atria, drawn from the strip's left edge (dashed, inferred), never as a junctional focus — set by the reader
// (`origin: 'offstrip'`) or read so for the leading beat(s) of a reading in which the atria conduct. The readings
// whose first beat can arise at a focus by design keep their drawing; a focus the reader gave wins.
//
//   node packages/laddergram-core/test/offstrip.test.mjs
import { buildLadder, OFFSTRIP_READINGS, isOffstrip } from '../engine.js';
import { toLaddergramJson, fromLaddergramJson } from '../export.js';
import { extractFeatures } from '../features.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')));
const mk = (qs, w = 90) => qs.map((q, i) => ({ id: 'b' + i, qrsOnMs: q, qrsOffMs: q + w, quality: 'normal', source: 'user' }));
const offOf = (L, id = 'b0') => L.events.some(e => e.role === 'p-offstrip' && e.beatId === id);
const junctional = (L, id = 'b0') => L.events.some(e => e.role === 'focus-junctional' && e.beatId === id);
const of = (L, id = 'b0') => ({ ev: L.events.filter(e => e.beatId === id), paths: L.paths.filter(p => p.beatId === id) });

// the three strips: AF, sinus, flutter — each with its first QRS at 84 ms
const AF = { beats: mk([84, 700, 1250, 2000, 2600, 3400]), atrial: [], mechanism: 'afib', durationMs: 4000 };
const SINUS = { beats: mk([84, 984, 1884, 2784]), atrial: [824, 1724, 2624].map((t, i) => ({ id: 'a' + i, tMs: t, source: 'user' })), mechanism: 'avnodal', durationMs: 3200 };
const FLUTTER = { beats: mk([84, 1084, 2084]), atrial: [{ id: 'f1', tMs: 300, source: 'user' }, { id: 'f2', tMs: 550, source: 'user' }], mechanism: 'flutter', durationMs: 2500 };

console.log('\nread: the first beat at 84 ms is conducted from an atrial event before the strip');
for (const [name, input] of [['afib', AF], ['sinus', SINUS], ['flutter', FLUTTER]]) {
    const L = buildLadder(input);
    const { ev, paths } = of(L);
    const a = ev.find(e => e.role === 'p-offstrip');
    ok(`${name}: offstrip, no junctional asterisk`, offOf(L) && !junctional(L) && !L.events.some(e => e.role === 'focus-junctional'));
    ok(`${name}: the atrial event clipped at t = 0, dashed and inferred`, a && a.tMs === 0 && a.tier === 'A' && a.source === 'inferred'
        && paths.some(p => p.role === 'atrium-offstrip' && p.style === 'dashed' && p.from.tMs === 0));
    ok(`${name}: then the AV node, His and V as a conducted beat`, paths.some(p => p.role === 'av' && p.from.tMs === 0) && paths.some(p => p.role === 'his') && ev.some(e => e.role === 'qrs'));
    ok(`${name}: listed and noted`, L.offstrip?.join() === 'b0' && L.claims.some(c => c.code === 'offstrip'));
    ok(`${name}: the other beats are untouched`, input.beats.slice(1).every(b => !offOf(L, b.id)));
}
{
    const AT = buildLadder({ ...SINUS, mechanism: 'at' });
    ok('at, pvc, hisExtra, wpw, afibPre read it the same', offOf(AT) && ['pvc', 'hisExtra', 'wpw'].every(m => offOf(buildLadder({ ...SINUS, mechanism: m })))
        && offOf(buildLadder({ ...AF, mechanism: 'afibPre' })));
    // the sinus PR of the strip is used: QRS 84 − PR 160 < 0 → at the edge; a later first beat reaches into the strip
    const late = buildLadder({ ...SINUS, beats: mk([400, 984, 1884, 2784]) });
    ok('a first QRS late enough that its P would show is not read offstrip (left as before)', !offOf(late) && junctional(late));
    ok('nor is one with a visible atrial mark before it', !offOf(buildLadder({ ...SINUS, atrial: [{ id: 'x', tMs: 5, source: 'user' }, ...SINUS.atrial] })));
    ok('nor a PVC, a wide unexplained QRS, or a beat said to have arisen on its own',
        !offOf(buildLadder({ ...SINUS, beats: SINUS.beats.map((b, i) => (i ? b : { ...b, quality: 'pvc' })), mechanism: 'pvc' }))
        && !offOf(buildLadder({ ...SINUS, beats: SINUS.beats.map((b, i) => (i ? b : { ...b, qrsOffMs: 84 + 160 })) }))
        && !offOf(buildLadder({ ...SINUS, beats: SINUS.beats.map((b, i) => (i ? b : { ...b, noConductedP: true })) })));
}

console.log('\nthe readings whose first beat can be junctional or ventricular by design are unchanged');
{
    const jt = buildLadder({ beats: mk([84, 584, 1084]), atrial: [], mechanism: 'jt', durationMs: 1500 });
    ok('jt: a junctional focus', junctional(jt) && !offOf(jt));
    const vt = buildLadder({ beats: mk([84, 484, 884, 1284], 160), atrial: [], mechanism: 'vt', durationMs: 1600 });
    ok('vt: a ventricular focus', vt.events.some(e => e.role === 'focus-ventricular' && e.beatId === 'b0') && !offOf(vt));
    const b3 = buildLadder({ beats: mk([84, 1584, 3084]), atrial: [300, 1100, 1900, 2700].map((t, i) => ({ id: 'a' + i, tMs: t })), mechanism: 'avb3', durationMs: 3400 });
    ok('avb3: an escape beat', junctional(b3) && !offOf(b3));
    ok('the readings that read it are the ones listed', ['avnodal', 'pvc', 'at', 'hisExtra', 'wpw', 'afib', 'afibPre', 'flutter'].every(m => OFFSTRIP_READINGS.has(m))
        && !['jt', 'vt', 'avb3', 'paced', 'avnrt', 'avrt', 'pjrt', 'bbrt'].some(m => OFFSTRIP_READINGS.has(m)));
}

console.log('\nwhat the reader says wins');
{
    const said = (o, input = SINUS) => buildLadder({ ...input, beats: input.beats.map((b, i) => (i ? b : { ...b, ...o })) });
    ok('junctional focus (His) is drawn junctional', junctional(said({ focus: 'junctional' })) && !offOf(said({ focus: 'junctional' })));
    ok('in AF too', junctional(said({ focus: 'junctional' }, AF)) && !offOf(said({ focus: 'junctional' }, AF)));
    ok('ventricular focus is drawn ventricular', said({ focus: 'ventricular' }).events.some(e => e.role === 'focus-ventricular' && e.beatId === 'b0'));
    ok('a focus beats origin offstrip', !isOffstrip({ origin: 'offstrip', focus: 'junctional' }) && junctional(said({ origin: 'offstrip', focus: 'junctional' })));
    // said offstrip on a beat in the middle of the strip (an old file, 1.35.1): it cannot be — read as conducted from the atria (1.35.2)
    const L = buildLadder({ ...SINUS, beats: SINUS.beats.map(b => (b.id === 'b2' ? { ...b, origin: 'offstrip' } : b)) });
    ok('said offstrip mid-strip: read as atrial, conducted from its P, no dashed line', !offOf(L, 'b2') && L.paths.some(p => p.beatId === 'b2' && p.atrialId === 'a1')
        && !L.paths.some(p => p.role === 'atrium-offstrip' && p.beatId === 'b2'));
}

console.log('\nexport / import');
{
    const beats = SINUS.beats.map((b, i) => (i ? b : { ...b, origin: 'offstrip' }));
    const L = buildLadder({ ...SINUS, beats });
    const back = fromLaddergramJson(JSON.parse(JSON.stringify(toLaddergramJson({ ...SINUS, beats, ladder: L }))));
    ok('the ladder file keeps origin offstrip', back.beats[0].origin === 'offstrip' && back.beats.slice(1).every(b => !b.origin));
    ok('and reopens as the same drawing', offOf(buildLadder({ ...SINUS, beats: back.beats })));
    const junk = fromLaddergramJson({ ...toLaddergramJson({ ...SINUS, beats: beats.map((b, i) => (i ? b : { ...b, origin: 'nonsense' })), ladder: L }) });
    ok('an origin it does not know is dropped', !('origin' in junk.beats[0]));
}

console.log('\nfeatures');
{
    const cases = [['sinus', SINUS, 'sinus', 'P_offstrip'], ['afib', AF, 'atrial_fibrillation', 'fibrillation'], ['flutter', FLUTTER, 'atrial_flutter', 'flutter'],
                   ['at', { ...SINUS, mechanism: 'at' }, 'atrial_focus', 'focus_a']];
    for (const [name, input, origin, source] of cases) {
        const L = buildLadder(input);
        const f = extractFeatures(L, input.beats, input.atrial);
        const b = f.beats[0];
        ok(`${name}: origin ${origin}, conducted, p_before_strip, P inferred and not listed`, b.origin === origin && b.conducted && b.flags.includes('p_before_strip')
            && b.pBasis === 'inferred' && f.pWaves.length === input.atrial.length, JSON.stringify(b));
        const s = f.relations.sources[0];
        ok(`${name}: relations source ${source}, basis inferred (not focus_j)`, s.source === source && s.basis === 'inferred', JSON.stringify(s));
        ok(`${name}: no junctional beat counted`, f.relations.counts.junctional === 0);
    }
    const jt = buildLadder({ beats: mk([84, 584, 1084]), atrial: [], mechanism: 'jt', durationMs: 1500 });
    const fj = extractFeatures(jt, mk([84, 584, 1084]), []);
    ok('jt: the first beat stays junctional, no p_before_strip', fj.beats[0].origin === 'junctional' && !fj.beats[0].flags.includes('p_before_strip'));
}

console.log('\nstripStartMs (1.38.1): a time axis whose zero is not the strip\'s left edge');
{
    // the same AF strip, its marks 1500 ms later on an axis whose tracing begins at −1500 ms (zero = a grid click)
    const shift = -1500;
    const moved = { ...AF, beats: AF.beats.map(b => ({ ...b, qrsOnMs: b.qrsOnMs + shift, qrsOffMs: b.qrsOffMs + shift })) };
    const L = buildLadder({ ...moved, stripStartMs: shift });
    const a = L.events.find(e => e.role === 'p-offstrip');
    ok('only the first beat is offstrip, counted from the strip start', L.events.filter(e => e.role === 'p-offstrip').length === 1 && offOf(L, 'b0'));
    ok('its atrial event clipped at the strip start, before its QRS', a && a.tMs === shift && a.tMs < moved.beats[0].qrsOnMs);
    const base = buildLadder(AF);
    // the first beat (its AF f waves are schematic over the strip, so only the beat's own conduction is compared)
    const sig = (X, d) => X.paths.filter(p => p.beatId === 'b0').map(p => `${p.role}|${p.from.tier}${Math.round(p.from.tMs - d)}>${p.to.tier}${Math.round(p.to.tMs - d)}`).join(' ');
    ok('the first beat is drawn as on the unshifted strip, shifted', sig(L, shift) === sig(base, 0), sig(L, shift) + ' vs ' + sig(base, 0));
    // a beat just left of zero in the middle of the strip is not the strip's first
    const mid = buildLadder({ beats: mk([-1400, -800, -28, 600, 1250]), atrial: [], mechanism: 'afib', durationMs: 2000, stripStartMs: -1500 });
    ok('a beat at −28 ms mid-strip is not offstrip, and no atrial event follows its QRS',
        !offOf(mid, 'b2') && !mid.paths.some(p => p.beatId === 'b2' && p.from.tier === 'AV' && p.from.tMs > -28));
    ok('without stripStartMs nothing changes (0)', sig(buildLadder({ ...AF, stripStartMs: undefined }), 0) === sig(base, 0));
}

console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
