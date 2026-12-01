// A beat may carry timings of its own. They must reach the drawing — the focus as well as the His —
// and they must decide that beat's retrograde conduction on their own, whatever the ladder does.
import { buildLadder, CONDUCTIONS, AP_BEAT_READINGS, FOCI, FOCUS_READINGS, focusOf, overAccessoryPathway } from '../engine.js';
import { plausibleParams } from '../rhythm.js';
import { toLaddergramJson, fromLaddergramJson } from '../export.js';

let pass = 0, fail = 0;
const ok = (name, cond) => cond ? (pass++, console.log('  ok   ' + name)) : (fail++, console.log('  FAIL ' + name));

const sinus = (n, rr = 900, pr = 160) => ({
    beats: Array.from({ length: n }, (_, i) => ({ id: 'b' + i, qrsOnMs: 500 + i * rr, qrsOffMs: 500 + i * rr + 90, quality: 'normal' })),
    atrial: Array.from({ length: n }, (_, i) => ({ id: 'a' + i, tMs: 500 + i * rr - pr })),
});
const retroOf = (L, beatId) => L.events.find(e => e.role === 'p-retro' && e.beatId === beatId);

console.log('\nretrograde conduction of one beat');
{
    // A PVC among sinus beats, the ladder concealing every retrograde wave.
    const { beats, atrial } = sinus(4);
    const pvc = { id: 'pvc1', qrsOnMs: 500 + 2 * 900 + 400, qrsOffMs: 500 + 2 * 900 + 400 + 160, quality: 'pvc' };
    const all = [...beats, pvc].sort((a, b) => a.qrsOnMs - b.qrsOnMs);
    const plain = buildLadder({ beats: all, atrial, mechanism: 'pvc', params: { ectopicVA: null }, durationMs: 5000 });
    ok('ladder conceals: no retrograde P', !retroOf(plain, 'pvc1'));

    const own = buildLadder({
        beats: all.map(b => (b.id === 'pvc1' ? { ...b, params: { ectopicVA: 160 } } : b)),
        atrial, mechanism: 'pvc', params: { ectopicVA: null }, durationMs: 5000,
    });
    const ev = retroOf(own, 'pvc1');
    ok('the beat’s own VA draws its retrograde P even when the ladder conceals', !!ev && Math.abs(ev.tMs - (pvc.qrsOnMs + 160)) <= 1);
    ok('no other beat gained one', own.events.filter(e => e.role === 'p-retro').length === 1);
}
{
    // The other way: the ladder draws them, this beat does not.
    const { beats, atrial } = sinus(4);
    const pvc = { id: 'pvc1', qrsOnMs: 500 + 2 * 900 + 400, qrsOffMs: 500 + 2 * 900 + 400 + 160, quality: 'pvc' };
    const all = [...beats, pvc].sort((a, b) => a.qrsOnMs - b.qrsOnMs);
    const drawn = buildLadder({ beats: all, atrial, mechanism: 'pvc', params: { ectopicVA: 160 }, durationMs: 5000 });
    ok('ladder draws them: a retrograde P', !!retroOf(drawn, 'pvc1'));
    const own = buildLadder({
        beats: all.map(b => (b.id === 'pvc1' ? { ...b, params: { ectopicVA: null } } : b)),
        atrial, mechanism: 'pvc', params: { ectopicVA: 160 }, durationMs: 5000,
    });
    ok('the beat’s own empty VA conceals it', !retroOf(own, 'pvc1'));
    ok('and it is drawn concealed instead', own.paths.some(p => p.beatId === 'pvc1' && p.role === 'av-concealed'));
}

console.log('\nthe focus of a beat with its own timings');
{
    // Complete block with a narrow escape: the junctional focus sits HV before the QRS.
    const beats = [0, 1400, 2800, 4200].map((t, i) => ({ id: 'b' + i, qrsOnMs: t, qrsOffMs: t + 90, quality: 'normal' }));
    const atrial = Array.from({ length: 6 }, (_, i) => ({ id: 'a' + i, tMs: 200 + i * 800 }));
    const own = beats.map(b => (b.id === 'b2' ? { ...b, params: { HV: 80 } } : b));
    const L = buildLadder({ beats: own, atrial, mechanism: 'avb3', params: { HV: 45, blockBelowHis: 0 }, durationMs: 5200 });
    const foc = (id) => L.events.find(e => e.role === 'focus-junctional' && e.beatId === id);
    ok('a beat with its own HV moves its junctional focus', !!foc('b2') && Math.abs(foc('b2').tMs - (2800 - 80)) <= 1);
    ok('the other beats keep the ladder’s HV', !!foc('b1') && Math.abs(foc('b1').tMs - (1400 - 45)) <= 1);
}
{
    // A ventricular focus: its own vExit and HV set where the retrograde climb starts and ends.
    const { beats, atrial } = sinus(4);
    const pvc = { id: 'pvc1', qrsOnMs: 500 + 2 * 900 + 400, qrsOffMs: 500 + 2 * 900 + 400 + 160, quality: 'pvc', params: { vExit: 90, HV: 70 } };
    const all = [...beats, pvc].sort((a, b) => a.qrsOnMs - b.qrsOnMs);
    const L = buildLadder({ beats: all, atrial, mechanism: 'pvc', params: { ectopicVA: null, vExit: 40, HV: 45 }, durationMs: 5000 });
    const his = L.paths.find(p => p.beatId === 'pvc1' && p.role === 'his-retro');
    ok('its own vExit and HV carry the retrograde climb', !!his && Math.abs(his.to.tMs - (pvc.qrsOnMs + 90 + 70)) <= 1);
}

console.log('\none beat over the accessory pathway');
{
    // Sinus rhythm; the third beat is pre-excited: PR 100 (below the pairing window), wide, set to 'AP'.
    const { beats, atrial } = sinus(4);
    const mark = (list) => list.map(b => (b.id === 'b2' ? { ...b, qrsOnMs: b.qrsOnMs - 60, qrsOffMs: b.qrsOnMs - 60 + 140, conduction: 'AP' } : b));
    const tiers = ['SN', 'A', 'AV', 'His', 'RBB', 'LBB', 'V'];
    ok('AP is one of the conductions a beat can carry', CONDUCTIONS.includes('AP'));
    const L = buildLadder({ beats: mark(beats), atrial, mechanism: 'avnodal', tiers, durationMs: 4000 });
    const ap = L.paths.filter(p => p.role === 'ap-ante');
    ok('sinus / AV conduction draws that beat over the pathway, and only that one', ap.length === 1 && ap[0].beatId === 'b2');
    ok('from its P onset to the delta wave', ap[0].from.tMs === 500 + 2 * 900 - 160 && ap[0].to.tMs === 500 + 2 * 900 - 60 && ap[0].atrialId === 'a2');
    ok('the nodal wave fuses with it (a fusion mark after the delta wave)', L.events.some(e => e.role === 'fusion' && e.beatId === 'b2' && e.tMs > 500 + 2 * 900 - 60));
    ok('its P is not also drawn as a blocked P', !L.paths.some(p => p.atrialId === 'a2' && p.terminal === 'block'));
    ok('no AH is read off a pre-excited PR', L.intervals.find(i => i.beatId === 'b2').AHms === null);
    ok('the other beats keep theirs', L.intervals.filter(i => i.beatId !== 'b2').every(i => i.AHms === 80));
    ok('no short-PR caution, no wide-unmarked caution', !L.notes.some(n => /PR shorter than|without a marked bundle-branch/.test(n)));
    ok('a note says what it is', L.notes.some(n => /over the accessory pathway \(pre-excited\): P-to-delta 100 ms/.test(n)));
    ok('the AP is not counted as a bundle-branch block', !L.notes.some(n => /Aberrant conduction|add the bundle-branch tiers/.test(n)));
    const noBB = buildLadder({ beats: mark(beats), atrial, mechanism: 'avnodal', tiers: ['SN', 'A', 'AV', 'His', 'V'], durationMs: 4000 });
    ok('and needs no bundle-branch tiers', noBB.paths.some(p => p.role === 'ap-ante' && p.beatId === 'b2') && !noBB.notes.some(n => /bundle-branch tiers/.test(n)));

    // the same beat, unmarked: the PR is too short to pair, it is drawn as junctional
    const plain = buildLadder({ beats: mark(beats).map(b => ({ ...b, conduction: null })), atrial, mechanism: 'avnodal', tiers, durationMs: 4000 });
    ok('unmarked, nothing is drawn over a pathway', !plain.paths.some(p => p.role === 'ap-ante'));

    // atrial tachycardia, His extrasystoles: the same drawing
    for (const mech of ['at', 'hisExtra', 'pvc']) {
        const M = buildLadder({ beats: mark(beats), atrial, mechanism: mech, tiers, durationMs: 4000 });
        ok(`${mech}: the beat goes over the pathway`, M.paths.filter(p => p.role === 'ap-ante').map(p => p.beatId).join() === 'b2');
    }
    // sinus with pre-excitation: a beat set over the pathway is drawn so even when the assumed AH says the node won
    const wpwBeats = beats.map(b => (b.id === 'b1' ? { ...b, conduction: 'AP' } : b));
    const W = buildLadder({ beats: wpwBeats, atrial, mechanism: 'wpw', tiers, params: { preAH: 60 }, durationMs: 4000 });
    ok('wpw: the beat set over the pathway is drawn over it', W.paths.filter(p => p.role === 'ap-ante').map(p => p.beatId).join() === 'b1');
    ok('wpw: and the note says the node would have come first', W.notes.some(n => /would reach the ventricle before that.*Lengthen the AH/.test(n)) && !W.notes.some(n => /No beat is pre-excited/.test(n)));
    // sinus / AV conduction, a normal PR set over the pathway: the pathway alone, and no advice about a timing it does not list
    const longPR = buildLadder({ beats: beats.map(b => (b.id === 'b1' ? { ...b, conduction: 'AP' } : b)), atrial, mechanism: 'avnodal', tiers, durationMs: 4000 });
    ok('avnodal, PR 160 over the pathway: the pathway alone', longPR.paths.some(p => p.role === 'ap-ante' && p.beatId === 'b1') && !longPR.events.some(e => e.role === 'fusion'));
    ok('and the note does not point at a timing the reading does not show', longPR.notes.some(n => /nodal wave is not drawn — only the pathway, as set\. A pre-excited PR/.test(n)));
    // atrial fibrillation: the beat set over the pathway, even in plain AF; a wide beat with a bundle-branch block is nodal
    const af = mark(beats).map(b => (b.id === 'b0' ? { ...b, qrsOffMs: b.qrsOnMs + 150, conduction: 'RBBB' } : b));
    const F = buildLadder({ beats: af, atrial: [], mechanism: 'afib', tiers, durationMs: 4000 });
    ok('afib: the beat set over the pathway is drawn over it', F.paths.filter(p => p.role === 'ap-ante').map(p => p.beatId).join() === 'b2');
    const FP = buildLadder({ beats: af, atrial: [], mechanism: 'afibPre', tiers, durationMs: 4000 });
    ok('afibPre: a wide beat with a bundle-branch block went over the node', !FP.paths.some(p => p.role === 'ap-ante' && p.beatId === 'b0'));
    // a circuit: nothing to draw, and the note says why
    const R = buildLadder({ beats: mark(beats), atrial, mechanism: 'avnrt', tiers, durationMs: 4000 });
    ok('a circuit reading says it cannot draw it', !R.paths.some(p => p.role === 'ap-ante') && R.notes.some(n => /not drawn over it: this reading draws every beat/.test(n)));
    ok('the readings that draw it are the ones listed', ['avnodal', 'at', 'pvc', 'hisExtra', 'wpw', 'afib', 'afibPre'].every(m => AP_BEAT_READINGS.has(m)) && !AP_BEAT_READINGS.has('avnrt'));
    // the file keeps it
    const back = fromLaddergramJson(toLaddergramJson({ beats: mark(beats), atrial, mechanism: 'avnodal', tiers, durationMs: 4000, ladder: L }));
    ok('the ladder file keeps a beat over the pathway', back.beats.find(b => b.id === 'b2').conduction === 'AP');
}

console.log('\nWenckebach is drawn with straight lines');
{
    // 4:3 Wenckebach (PR 170 → 250 → 300, then a blocked P), and the same with a beat over the pathway in each group
    const atrial = [], beats = [];
    for (let k = 0; k < 12; k++) {
        const t = 200 + k * 760, pr = [170, 250, 300][k % 4];
        atrial.push({ id: 'a' + k, tMs: t });
        if (k % 4 !== 3) beats.push({ id: 'b' + k, qrsOnMs: t + pr, qrsOffMs: t + pr + 90, quality: 'normal' });
    }
    const L = buildLadder({ beats, atrial, mechanism: 'avnodal', durationMs: 9500 });
    ok('it is read as Wenckebach', L.notes.some(n => /Wenckebach \(Mobitz I\)/.test(n)));
    ok('and no AV line is bowed: the slope is the AH', L.paths.filter(p => p.role === 'av').every(p => !p.curve));
    const withAp = buildLadder({ beats: beats.map(b => (b.id.endsWith('1') || b.id === 'b5' || b.id === 'b9') ? { ...b, qrsOnMs: b.qrsOnMs - 160, qrsOffMs: b.qrsOnMs - 160 + 120, conduction: 'AP' } : b),
                                 atrial, mechanism: 'avnodal', durationMs: 9500 });
    ok('a beat over the pathway in the group bows nothing either', withAp.paths.every(p => !p.curve));
}

console.log('\nwhere a beat that nothing conducted arose: the reader says it');
{
    const focusOn = (L, id) => L.events.filter(e => e.beatId === id && /^focus-/.test(e.role || '')).map(e => e.role);
    // sinus at 900 ms, narrow beats; b2 is said to have arisen on its own
    const { beats, atrial } = sinus(4);
    const set = (patch) => beats.map(b => (b.id === 'b2' ? { ...b, ...patch } : b));
    const run = (patch, mechanism = 'avnodal', extra = {}) => buildLadder({ beats: set(patch), atrial, mechanism, durationMs: 4200, ...extra });
    ok('unsaid, a narrow beat on its own is read as junctional', focusOn(run({ noConductedP: true }), 'b2').join() === 'focus-junctional');
    ok('said ventricular, a narrow beat is drawn from a ventricular focus', focusOn(run({ focus: 'ventricular' }), 'b2').join() === 'focus-ventricular');
    ok('saying the focus says no P conducted it (no AV line to it)', !run({ focus: 'ventricular' }).paths.some(p => p.role === 'av' && p.beatId === 'b2'));
    ok('…even when a P had been named for it', focusOn(run({ focus: 'ventricular', pairedAtrialId: 'a2' }), 'b2').join() === 'focus-ventricular');
    const wide = { qrsOffMs: beats[2].qrsOnMs + 160, qrsWidthMs: 160 };
    ok('unsaid, a wide beat on its own is read as ventricular', focusOn(run({ ...wide, noConductedP: true }), 'b2').join() === 'focus-ventricular');
    ok('said junctional, a wide beat is drawn from the His', focusOn(run({ ...wide, focus: 'junctional' }), 'b2').join() === 'focus-junctional');
    ok('said junctional, a beat marked PVC is drawn from the His', focusOn(run({ focus: 'junctional', quality: 'pvc' }), 'b2').join() === 'focus-junctional');
    ok('a junctional beat keeps its bundle-branch block', run({ focus: 'junctional', conduction: 'RBBB' }, 'avnodal', { tiers: ['A', 'AV', 'His', 'RBB', 'LBB', 'V'] })
        .paths.some(p => p.beatId === 'b2' && p.role === 'bb-block'));
    ok('a beat at a focus is not over the pathway', !overAccessoryPathway({ conduction: 'AP', focus: 'junctional' }) && !run({ focus: 'junctional', conduction: 'AP' }).paths.some(p => p.role === 'ap-ante'));
    ok('a focus the reader gives is not a caution about an unexplained narrow beat', !run({ focus: 'junctional' }).notes.some(n => /narrow QRS without a conducting P/.test(n)));
    ok('the vocabulary', FOCI.join() === ',junctional,ventricular' && focusOf({ focus: 'atrial' }) === null);

    // every reading that draws a beat on its own from a focus honours it
    for (const m of ['avnodal', 'pvc', 'at', 'hisExtra', 'wpw', 'flutter', 'paced']) {
        const L = run({ focus: 'ventricular' }, m, m === 'flutter' ? { atrial: [], params: { fWaveMs: 225, fPhaseMs: 100 } } : {});
        ok(`${m}: drawn from the ventricle`, focusOn(L, 'b2').join() === 'focus-ventricular');
        const J = run({ ...wide, focus: 'junctional' }, m, m === 'flutter' ? { atrial: [], params: { fWaveMs: 225, fPhaseMs: 100 } } : {});
        ok(`${m}: drawn from the His`, focusOn(J, 'b2').join() === 'focus-junctional');
    }
    // atrial fibrillation: a beat that arose on its own is not conducted from an f wave
    const af = beats.map((b, i) => ({ ...b, qrsOnMs: 500 + i * 700 + (i % 2) * 130, qrsOffMs: 590 + i * 700 + (i % 2) * 130 }));
    const AF = buildLadder({ beats: af.map(b => (b.id === 'b2' ? { ...b, focus: 'junctional' } : b)), atrial: [], mechanism: 'afib', durationMs: 4000 });
    ok('afib: a junctional beat is not conducted from an f wave', focusOn(AF, 'b2').join() === 'focus-junctional' && !AF.paths.some(p => p.beatId === 'b2' && p.role === 'av'));
    ok('afib: "no P conducted it" alone changes nothing (no marked P conducts in AF)', !focusOn(buildLadder({ beats: af.map(b => (b.id === 'b2' ? { ...b, noConductedP: true } : b)), atrial: [], mechanism: 'afib', durationMs: 4000 }), 'b2').length);
    // complete heart block: the escape, and the block level that goes with it
    const esc = [0, 1400, 2800, 4200].map((t, i) => ({ id: 'e' + i, qrsOnMs: t, qrsOffMs: t + 90, quality: 'normal' }));
    const pw = Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, tMs: 200 + i * 800 }));
    const V = esc.map(b => ({ ...b, focus: 'ventricular' }));
    const H = buildLadder({ beats: V, atrial: pw, mechanism: 'avb3', durationMs: 5200 });
    ok('avb3: a narrow escape said ventricular is drawn from the ventricle', esc.every(b => focusOn(H, b.id).join() === 'focus-ventricular'));
    ok('avb3: and its block is put below the His', plausibleParams('avb3', V, pw).params.blockBelowHis === 1);
    ok('avb3: unsaid, the narrow escape keeps the AV-nodal block', plausibleParams('avb3', esc, pw).params.blockBelowHis === 0);
    ok('avb3: a wide escape said junctional is drawn from the His, block in the node',
       focusOn(buildLadder({ beats: esc.map(b => ({ ...b, qrsOffMs: b.qrsOnMs + 150, focus: 'junctional' })), atrial: pw, mechanism: 'avb3', durationMs: 5200 }), 'e1').join() === 'focus-junctional'
       && plausibleParams('avb3', esc.map(b => ({ ...b, qrsOffMs: b.qrsOnMs + 150, focus: 'junctional' })), pw).params.blockBelowHis === 0);
    // VT: a capture said junctional, a narrow beat said ventricular
    const vt = [0, 400, 800, 1200, 1600].map((t, i) => ({ id: 'v' + i, qrsOnMs: 300 + t, qrsOffMs: 300 + t + (i === 2 ? 90 : 160), quality: 'normal' }));
    const VT = buildLadder({ beats: vt.map(b => (b.id === 'v2' ? { ...b, focus: 'ventricular' } : b)), atrial: [], mechanism: 'vt', durationMs: 2400 });
    ok('vt: a narrow beat said ventricular is one of the run', focusOn(VT, 'v2').join() === 'focus-ventricular');
    ok('the readings that draw it are the ones listed', ['avnodal', 'pvc', 'vt', 'at', 'avb3', 'hisExtra', 'wpw', 'afib', 'afibPre', 'flutter', 'paced'].every(m => FOCUS_READINGS.has(m))
       && !['avnrt', 'avrt', 'pjrt', 'jt', 'bbrt'].some(m => FOCUS_READINGS.has(m)));
    // the file keeps it, and drops what is not a focus
    const L = run({ focus: 'ventricular' });
    const back = fromLaddergramJson(toLaddergramJson({ beats: set({ focus: 'ventricular', noConductedP: true }), atrial, mechanism: 'avnodal', durationMs: 4200, ladder: L }));
    ok('the ladder file keeps a beat’s focus', back.beats.find(b => b.id === 'b2').focus === 'ventricular');
    const junk = fromLaddergramJson({ ...toLaddergramJson({ beats: set({ focus: 'atrial' }), atrial, mechanism: 'avnodal', durationMs: 4200, ladder: L }) });
    ok('and drops one it does not know', !('focus' in junk.beats.find(b => b.id === 'b2')));
}

console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
