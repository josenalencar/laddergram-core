/**
 * Laddergram engine — builds a Lewis ladder diagram from surface-ECG timing.
 *
 * Pure: no DOM, no globals, deterministic (the AF f-waves use a fixed seed).
 * Node-testable (test_laddergram.mjs).
 *
 * The idea: the only things the ECG tells us are WHEN the ventricles start
 * (QRS onset, tier V) and WHEN the atria start (P onset, tier A). Everything
 * between them — how long the AV node took, when the His fired, where a
 * blocked P died — is filled in by plausibility: interval arithmetic with
 * physiologic defaults (PA, HV, AH), and a mechanism the user chooses.
 *
 * Ground truth = `beats` + `atrial` (user-editable). The ladder is ALWAYS
 * derived from them; never edit a ladder in place.
 *
 * Geometry convention (what the renderer and the lewis-ladder export read):
 *   every tier is a horizontal BAND; a point is (tier, tMs, frac) where frac
 *   is the vertical position inside the band (0 = top edge, 1 = bottom edge).
 *   Conduction through a tier is a segment (tIn, frac 0) → (tOut, frac 1), so
 *   its slope IS the conduction time. The bottom edge of one tier is the top
 *   edge of the next (A frac 1 ≡ AV frac 0), so segments chain continuously.
 *   Retrograde conduction runs bottom → top with an arrowhead.
 *   The two chambers are instantaneous at this scale: the atrium is a vertical
 *   line at P onset through the A tier, the ventricle a vertical line at QRS
 *   onset through the V tier, on every beat. Conduction between them is drawn
 *   in the tiers in between: the AV band runs from P onset to His activation
 *   (PH, the surface counterpart of AH), His to QRS onset is HV. PA stays in the
 *   interval arithmetic (AH = PR − PA − HV) but has no drawn extent.
 *   Every point sits at the time of the event it stands for (A = P onset,
 *   V = QRS onset, His = QRS onset − HV). The drawing rules, with their
 *   reasons, are listed in PREMISES.md.
 *
 * Optional tiers (the user picks them): AV fast + AV slow (replace AV), His,
 * the bundle branches and the fascicles. The accessory pathway has no tier of
 * its own: it is one straight line labelled "AP" crossing the junction. Parallel
 * structures are stacked bands; the impulse reaches a band that is not the
 * next one down through a thin vertical PASS connector (style 'pass') —
 * "traversed, no delay attributed here". A segment always lives inside one band.
 */

// ─── tiers ──────────────────────────────────────────────────────────────────

/**
 * kind: which ground-truth marker a click on that band edits
 * (atrial → P onsets, ventricular → QRS onsets, both → nearest).
 * group: parallel structures — drawn with a dashed boundary between them.
 */
export const TIER_CATALOG = Object.freeze({
    SN: { label: 'SN', rank: 1, h: 24, kind: 'atrial' },
    A: { label: 'A', rank: 2, h: 42, kind: 'atrial' },
    AV: { label: 'AV', rank: 3, h: 66, kind: 'both' },
    AVf: { label: 'AV fast', rank: 3.1, h: 38, kind: 'both', group: 'av-dual' },
    AVs: { label: 'AV slow', rank: 3.2, h: 38, kind: 'both', group: 'av-dual' },
    His: { label: 'His', rank: 4, h: 34, kind: 'ventricular' },   // tall enough that the HV segment reads as nearly vertical
    RBB: { label: 'RBB', rank: 5, h: 26, kind: 'ventricular', group: 'branches' },
    LBB: { label: 'LBB', rank: 5.5, h: 26, kind: 'ventricular', group: 'branches' },
    LAF: { label: 'LAF', rank: 5.6, h: 22, kind: 'ventricular', group: 'fascicles' },
    LPF: { label: 'LPF', rank: 5.7, h: 22, kind: 'ventricular', group: 'fascicles' },
    V: { label: 'V', rank: 6, h: 42, kind: 'ventricular' },
    // The pacemaker: not a structure of the heart but the device's timing row (a marker channel), drawn under
    // the ventricle in the paced reading only — its stimuli and the intervals that time them (AV delay, V–A,
    // lower rate). Optional; other readings leave it empty.
    PM: { label: 'PM', rank: 7, h: 30, kind: 'both' },
});
export const DEFAULT_TIERS = Object.freeze(['SN', 'A', 'AV', 'His', 'V']);
/** @deprecated use DEFAULT_TIERS / ladder.tiers */
export const TIERS = DEFAULT_TIERS;

/** His share of HV when the bundle branches are drawn; LBB-trunk share of the rest when fascicles are. */
export const JUNCTION = Object.freeze({ hisShare: 0.35, lbbShare: 0.4, stubMs: 20, stubDepth: 0.4 });
/**
 * How a supraventricular beat reached the ventricle, per beat: normal (null), a bundle-branch or fascicular block,
 * or 'AP' — over an accessory pathway (pre-excited: the P conducts down the pathway to the delta wave, and the nodal
 * wave fuses with it when it arrives after it). Drawn wherever a marked P conducts (sinus / AV conduction, atrial
 * tachycardia, PVCs, His extrasystoles, sinus with pre-excitation) and in atrial fibrillation.
 */
export const CONDUCTIONS = Object.freeze([null, 'RBBB', 'LBBB', 'LAFB', 'LPFB', 'RBBB+LAFB', 'RBBB+LPFB', 'AP']);
/** What a reader calls each conduction. */
export const CONDUCTION_LABELS = Object.freeze({ RBBB: 'RBBB', LBBB: 'LBBB', LAFB: 'LAFB', LPFB: 'LPFB', 'RBBB+LAFB': 'RBBB+LAFB',
                                                 'RBBB+LPFB': 'RBBB+LPFB', AP: 'accessory pathway (pre-excited)' });
/**
 * Where a beat that nothing conducted arose, as the reader says it: a junctional focus (the His, or low in the AV
 * junction when the His is not drawn) or a ventricular one. Unsaid (null), the engine reads it off the QRS: a PVC or
 * a wide QRS no bundle-branch block explains is ventricular, anything else junctional. Saying it also says that no P
 * conducted the beat.
 */
export const FOCI = Object.freeze([null, 'junctional', 'ventricular']);
/** What a reader calls each focus. */
export const FOCUS_LABELS = Object.freeze({ junctional: 'junctional (His)', ventricular: 'ventricular' });
/** The focus the reader gave a beat, or null. */
export const focusOf = (b) => (b && (b.focus === 'junctional' || b.focus === 'ventricular') ? b.focus : null);
/** A beat the reader says conducted over the accessory pathway (a beat that arose at a focus did not). */
export const overAccessoryPathway = (b) => !!b && b.conduction === 'AP' && b.quality !== 'pvc' && !focusOf(b);
/**
 * Where an onset came from, when it was found on the tracing: placed by the reader ('user'), the delineator
 * ('auto'), the rhythm detector ('engine') or another editor ('imported'). A ladder dot standing on one of these is
 * measured and drawn open; one the engine worked out ('derived') — or an onset only estimated — is inferred and
 * drawn filled. Who placed a mark is the editor's business (its handle on the strip says it), not the figure's.
 */
export const MEASURED_SOURCES = Object.freeze(new Set(['user', 'auto', 'engine', 'imported']));
/** A ladder event that stands on an onset found on the tracing (data only since 1.40: every dot is drawn filled). */
export const isMeasured = (e) => !!e && MEASURED_SOURCES.has(e.source);
/** Readings in which a marked P conducts to the QRS after it: which P conducted a beat is the reader's to say. */
export const CHAINED_READINGS = Object.freeze(new Set(['avnodal', 'at', 'pvc', 'hisExtra']));
/** Readings that draw a beat set over the accessory pathway (`conduction: 'AP'`) over it. */
export const AP_BEAT_READINGS = Object.freeze(new Set([...CHAINED_READINGS, 'wpw', 'afib', 'afibPre']));
/**
 * Readings that draw a beat nothing conducted from its own focus, so a beat's `focus` is drawn: every reading
 * in which the P or F waves conduct, complete heart block (the escape rhythm), VT and the paced reading. The
 * circuits (AVNRT, AVRT, PJRT, BBRT, …) and junctional tachycardia draw every beat from the circuit or the focus.
 */
export const FOCUS_READINGS = Object.freeze(new Set([...AP_BEAT_READINGS, 'vt', 'avb3', 'flutter', 'paced']));
/**
 * A beat conducted from the atria whose atrial activation is not on the tracing: the first QRS of a strip that
 * starts a PR (or an f/F wave) after the atrium fired. `origin: 'offstrip'` says it outright; the readings in which
 * the atria conduct also read it so on their own for the leading beat(s) with no atrial mark that could have
 * conducted them inside the strip. Drawn as ordinary AV conduction from an atrial event at the strip's left edge
 * (dashed, inferred), never as a junctional focus. The readings whose first beat can arise at a focus by design
 * (junctional tachycardia, VT, complete block, the paced reading, the circuits) keep their own drawing.
 */
export const OFFSTRIP_READINGS = Object.freeze(new Set(['avnodal', 'pvc', 'at', 'hisExtra', 'wpw', 'afib', 'afibPre', 'flutter']));
/** A beat the reader says was conducted from an atrial activation before the strip (a focus or a PVC says otherwise). */
export const isOffstrip = (b) => !!b && b.origin === 'offstrip' && !focusOf(b) && b.quality !== 'pvc';
/**
 * `origin: 'atrial'`: the reader says this beat was conducted from the atria — from a P, an f wave or an F wave —
 * whatever the detector called it. It is supraventricular: no focus is drawn, a PVC label is overruled, and a wide
 * QRS is drawn conducted (aberrant; the branch is the one set in its conduction, if any). In the readings below it
 * takes the P (or f / F wave) that can cross the AV node; with none on the tracing an atrial event is inferred at the
 * strip's PR. Elsewhere it means nothing and is ignored: complete AV block (the QRS are escapes), VT (a conducted
 * beat there is a capture), the paced reading and the circuits (every beat comes from the circuit or the focus).
 */
export const ATRIAL_ORIGIN_READINGS = OFFSTRIP_READINGS;
/** A beat the reader says was conducted from the atria (a focus the reader gave says otherwise). */
export const isAtrialOrigin = (b) => !!b && b.origin === 'atrial' && !focusOf(b);

/**
 * Make a tier list legal: known ids, anatomic order, A and V always, AV or the
 * AV fast/slow pair (the pair wins), branches and fascicles as pairs (fascicles
 * need the branches).
 */
export function normalizeTiers(ids) {
    if (!Array.isArray(ids) || !ids.length) return DEFAULT_TIERS.slice();
    const s = new Set(ids.filter(t => Object.prototype.hasOwnProperty.call(TIER_CATALOG, t)));
    s.add('A'); s.add('V');
    if (s.has('AVf') || s.has('AVs')) { s.add('AVf'); s.add('AVs'); s.delete('AV'); }
    else s.add('AV');
    if (s.has('RBB') || s.has('LBB')) { s.add('RBB'); s.add('LBB'); }
    if (s.has('LAF') || s.has('LPF')) {
        if (s.has('LBB')) { s.add('LAF'); s.add('LPF'); } else { s.delete('LAF'); s.delete('LPF'); }
    }
    return [...s].sort((a, b) => TIER_CATALOG[a].rank - TIER_CATALOG[b].rank);
}

function tierContext(list) {
    const idx = Object.fromEntries(list.map((t, i) => [t, i]));
    const has = (t) => Object.prototype.hasOwnProperty.call(idx, t);
    const dual = has('AVf');
    return {
        list, idx, has, dual,
        lvl: (t, f) => idx[t] + f,
        av: dual ? 'AVf' : 'AV',          // where antegrade AV-nodal conduction runs
        avLow: dual ? 'AVs' : 'AV',       // the band touching the His / branches
        hasSN: has('SN'), hasHis: has('His'), hasBB: has('RBB'), hasFasc: has('LAF'), hasPM: has('PM'),
    };
}

// ─── parameters ─────────────────────────────────────────────────────────────

/** Stamped into every ladder and every export, so a figure can say which engine drew it. */
export const ENGINE_NAME = 'laddergram-core';
export const ENGINE_VERSION = '1.40.0';   // = package.json version (test_versions.mjs)
/** The plausibility rules (rhythm.js) as their own versioned component — history in rhythm.js and the viewer's js/versions.js. */
export const PLAUSIBILITY_VERSION = 'P4';

/** Sources for the default intervals and plausibility thresholds shown to users. */
export const REFERENCES = {
    josephson: "Josephson ME. Josephson's Clinical Cardiac Electrophysiology: Techniques and Interpretations. 6th ed. Wolters Kluwer; 2021.",
    issa: "Issa ZF, Miller JM, Zipes DP. Clinical Arrhythmology and Electrophysiology: A Companion to Braunwald's Heart Disease. 3rd ed. Elsevier; 2019.",
    esc2019: 'Brugada J, Katritsis DG, Arbelo E, et al. 2019 ESC Guidelines for the management of patients with supraventricular tachycardia. Eur Heart J. 2020;41:655-720.',
    shi2025: 'Shi N, Liu I, Klein G, Antiperovitch P. Utility of the surface electrocardiogram RP interval cutoff for diagnosis of atrioventricular nodal reentrant tachycardia. J Electrocardiol. 2025;92:154094.',
    ceresnak2015: 'Ceresnak SR, Doan LN, Motonaga KS, et al. 50 is the new 70: short ventriculoatrial times are common in children with atrioventricular reciprocating tachycardia. Heart Rhythm. 2015;12:1541-7.',
    klein1979: 'Klein GJ, Bashore TM, Sellers TD, et al. Ventricular fibrillation in the Wolff-Parkinson-White syndrome. N Engl J Med. 1979;301:1080-5.',
    castellanos1975: 'Castellanos A, Agha AS, Befeler B, Myerburg RJ. Double accessory pathways in Wolff-Parkinson-White syndrome. Circulation. 1975;51:1020-5.',
    tchou1988: 'Tchou P, Lehmann MH, Jazayeri M, Akhtar M. Atriofascicular connection or a nodoventricular Mahaim fiber? Circulation. 1988;77:837-48.',
    ozcan2021: 'Ozcan EE, Turan OE, Akdemir B, et al. Comparison of electrophysiological characteristics of right- and left-sided Mahaim-type accessory pathways. J Cardiovasc Electrophysiol. 2021;32:360-9.',
    caceres1989: 'Caceres J, Jazayeri M, McKinnie J, et al. Sustained bundle branch reentry as a mechanism of clinical tachycardia. Circulation. 1989;79:256-70.',
    mazur2005: 'Mazur A, Kusniec J, Strasberg B. Bundle branch reentrant ventricular tachycardia. Indian Pacing Electrophysiol J. 2005;5:86-95.',
};

export const DEFAULT_PARAMS = Object.freeze({
    SACT: 60,        // sinoatrial conduction: SN discharge → P onset
    PA: 35,          // intra-atrial: P onset → AV-node entry (high RA → low septum)
    HV: 45,          // His → ventricular onset
    AHmin: 40,       // shortest plausible AV-nodal conduction
    PRmin: 80,       // pairing window: a P conducts to a QRS only if PR ∈ [PRmin, PRmax]
    PRmax: 600,
    VA: 40,          // SVT: QRS onset → retrograde P onset
    apVdelay: 20,    // AVRT: QRS onset → activation of the pathway's ventricular end
    apToAV: 20,      // AVRT: retrograde atrial activation → AV-node entry
    vExit: 40,       // PVC: focus → retrograde exit into the His-Purkinje system
    ectopicVA: null, // PVC / junctional: retrograde VA; null = concealed (no retro P)
    wideQrsMs: 120,  // wide QRS → ventricular (not junctional) origin when unpaired
    fWaveMs: null,   // flutter F–F override; null = fitted from the F waves you mark
    fPhaseMs: null,  // flutter phase override (time of one F wave)
    fFitted: null,   // 1 = fWaveMs/fPhaseMs are the fit to the F marks, saved with the file: re-fitted from the marks when
                     // they define a cycle, used as saved when they do not (a file whose marks were lost)
    fibMeanMs: 170,  // AF: mean f–f cycle of the schematic f waves
    concealDepth: 0.5, // how far a concealed retrograde wave penetrates the AV node
    blockDepth: 0.45,  // how far a blocked antegrade wave penetrates the AV node
    blockBelowHis: 0,  // complete block: 0 = in the AV node, 1 = below the His (infra-Hisian)
    jtNodeMs: 25,      // junctional tachycardia: focus → His entry (the focus sits in the node)
    apAnteMs: 50,      // antidromic AVRT: atrial end of the pathway → delta wave (a Kent pathway conducts fast)
    vhMs: 80,          // antidromic AVRT: QRS onset → retrograde His — the slow part: ventricular muscle back to the His–Purkinje system
    hPrimeLead: 70,    // concealed His extrasystole: H′ this long before the P reaches the node
    LRI: null,         // pacing: lower rate interval; null = from the paced cycles you marked
    AVI: null,         // pacing: AV delay (sensed or paced P → paced QRS); null = from your marks
    PVARP: 250,        // pacing: post-ventricular atrial refractory period (the device ignores a P inside it)
    VRP: 250,          // pacing: ventricular refractory period (the device ignores a QRS inside it)
    pacingMode: null,  // pacing: the device's behaviour when the reader states it (1 = AAI, 2 = VVI, 3 = DDD); null = read from the paced marks
    saBlock: 0,        // sinoatrial exit block on the SN tier: 0 = none, 1 = type I (SA Wenckebach), 2 = type II
    snCycleMs: null,   // the sinus node's own cycle when it fires faster than the P waves (persistent 2:1 SA block: no pause to detect)
    preAH: 80,         // pre-excitation: AH of the nodal route that runs beside the pathway (Josephson: AH 55–125 ms)
    afVhMs: 16,        // atriofascicular (Mahaim) tachycardia: QRS onset → retrograde His, up the right bundle (Ozcan 2021: median 16 ms)
    septMs: 30,        // bundle-branch re-entry: QRS onset → the retrograde bundle branch, across the septum
    bbrtType: 0,       // bundle-branch re-entry: 0 = down the RBB, up the LBB (LBBB-like QRS, the usual form); 1 = the reverse (RBBB-like)
});

/** Labels/units for the params panel. `adv` = hidden under "advanced". */
export const PARAM_INFO = {
    SACT: { kind: 'assumed', needsTier: ['SN'], label: 'SA conduction', unit: 'ms', normal: [45, 125], ref: 'josephson', what: 'sinus-node discharge → P onset: the slope across the SN tier' },
    PA: { kind: 'assumed', label: 'PA (intra-atrial)', unit: 'ms', normal: [25, 55], ref: 'josephson', what: 'P onset → AV-node entry: used to estimate AH (PR − PA − HV); the atrial tier itself is drawn instantaneous, so the AV band spans PA + AH' },
    HV: { kind: 'assumed', needsTier: ['His', 'RBB'], label: 'HV', unit: 'ms', normal: [35, 55], ref: 'josephson', what: 'His → QRS onset: the His line ends this long before the V line' },
    AHmin: { kind: 'assumed', label: 'AH minimum', unit: 'ms', normal: [55, 125], normalOf: 'AH', ref: 'josephson', what: 'the fastest the AV node conducts; a PR shorter than PA + AH min + HV is drawn as pre-excitation' },
    PRmin: { kind: 'pairing', label: 'PR min (pairing)', unit: 'ms', adv: true, what: 'a P closer than this to a QRS is not the one that conducted it' },
    PRmax: { kind: 'pairing', label: 'PR max (pairing)', unit: 'ms', adv: true, what: 'a P further than this from a QRS is not the one that conducted it' },
    VA: { kind: 'clinical', label: 'VA (QRS onset → retro P)', unit: 'ms', threshold: { at: 90, meaning: 'surface RP ≤ 90 ms favours typical AVNRT (the 70 ms cut-off is the intracardiac VA); orthodromic AVRT is unlikely under 70 ms and has not been recorded under 50 ms' }, ref: 'esc2019', what: 'QRS onset → retrograde P onset: where the returning wave reaches the atrium' },
    apVdelay: { kind: 'assumed', label: 'QRS onset → AP ventricular end', unit: 'ms', adv: true, what: 'QRS onset → the ventricular end of the accessory pathway' },
    apToAV: { kind: 'orphan', label: 'Retro A → AV-node entry', unit: 'ms', adv: true, what: 'retrograde atrial activation → the next entry into the AV node (AH estimate only; the atrium is drawn instantaneous)' },
    vExit: { kind: 'assumed', label: 'PVC focus → His exit', unit: 'ms', adv: true, what: 'ectopic focus → exit into the His–Purkinje system (retrograde)' },
    ectopicVA: { kind: 'clinical', label: 'Ectopic retro VA (empty = concealed)', unit: 'ms', what: 'ectopic QRS onset → retrograde P; empty = the wave dies in the AV node' },
    wideQrsMs: { kind: 'pairing', label: 'Wide QRS from', unit: 'ms', adv: true, what: 'a QRS at least this wide, with no bundle-branch block marked, is drawn as ventricular' },
    fWaveMs: { kind: 'schematic', label: 'F–F override (empty = from your F marks)', unit: 'ms', adv: true, what: 'fixed F–F cycle instead of the one fitted to your F marks' },
    fPhaseMs: { kind: 'schematic', label: 'F phase override (one F at)', unit: 'ms', adv: true, what: 'time of one F wave, to shift the fitted F waves' },
    fibMeanMs: { kind: 'schematic', label: 'Mean f–f cycle', unit: 'ms', what: 'spacing of the schematic f waves' },
    concealDepth: { kind: 'geometry', label: 'Concealed depth (0–1)', unit: '', adv: true, what: 'how far into the AV node a concealed retrograde wave is drawn' },
    blockDepth: { kind: 'geometry', label: 'Block depth (0–1)', unit: '', adv: true, what: 'how far into the AV node a blocked P is drawn' },
    blockBelowHis: { kind: 'assumed', label: 'Block below the His (0 = AV node, 1 = infra-His)', unit: '', what: 'where the block sits: 0 = AV node, 1 = below the His (complete block: ventricular escape; 2:1 or other drops that are not Wenckebach: the His is recorded and the ventricle is not reached)' },
    jtNodeMs: { kind: 'assumed', label: 'Focus → His (in the node)', unit: 'ms', adv: true, what: 'junctional focus → His entry' },
    apAnteMs: { kind: 'assumed', label: 'Pathway conduction (atrial end → delta wave)', unit: 'ms', what: 'atrial end of the pathway → delta wave: the pre-excited descent' },
    vhMs: { kind: 'assumed', needsTier: ['His'], label: 'QRS onset → retrograde His (through ventricular muscle)', unit: 'ms', adv: true, what: 'QRS onset → retrograde His: the slow return through ventricular muscle' },
    hPrimeLead: { kind: 'assumed', label: 'H′ before the P reaches the node', unit: 'ms', what: 'how long before the P reaches the node the hidden H′ fires' },
    LRI: { kind: 'clinical', label: 'Lower rate interval (empty = from your marks)', unit: 'ms', what: 'the longest the device waits before it paces: the paced-to-paced cycle' },
    AVI: { kind: 'clinical', label: 'AV delay (empty = from your marks)', unit: 'ms', what: 'P (sensed or paced) → paced QRS in a dual-chamber device' },
    PVARP: { kind: 'assumed', label: 'PVARP', unit: 'ms', normal: [200, 350], what: 'after each ventricular event the device ignores atrial activity this long (it is not tracked)' },
    pacingMode: { kind: 'clinical', label: 'Pacing mode (1 AAI, 2 VVI, 3 DDD; empty = from your marks)', unit: '', what: 'the device behaviour you know (a report, the interrogation): a DDD fully inhibited (AS–VS) has no paced mark to read it from' },
    VRP: { kind: 'assumed', label: 'VRP', unit: 'ms', normal: [200, 300], what: 'after each ventricular event the device ignores ventricular activity this long' },
    preAH: { kind: 'assumed', label: 'AH of the nodal route (pre-excitation)', unit: 'ms', normal: [55, 125], normalOf: 'AH', ref: 'josephson', what: 'P onset + PA + this AH = the His: the nodal wave that fuses with the pre-excited one (the pathway reaches the ventricle first, so the His falls at or after the delta wave)' },
    afVhMs: { kind: 'assumed', needsTier: ['His'], label: 'QRS onset → retrograde His (atriofascicular)', unit: 'ms', ref: 'ozcan2021', what: 'the pathway inserts in the right bundle, so the His is reached up the right bundle shortly after the QRS onset' },
    septMs: { kind: 'assumed', label: 'Transseptal conduction (bundle-branch re-entry)', unit: 'ms', adv: true, what: 'QRS onset → the bundle branch that conducts retrogradely, across the septum' },
    bbrtType: { kind: 'assumed', needsTier: ['RBB'], label: 'Bundle-branch re-entry: 0 = down RBB (LBBB-like), 1 = down LBB (RBBB-like)', unit: '', what: 'which branch is the antegrade limb' },
    snCycleMs: { kind: 'assumed', needsTier: ['SN'], label: 'Sinus-node cycle (SA block with a fixed ratio)', unit: 'ms', what: 'the node fires every snCycleMs and only some discharges leave it: 2:1 SA block when the P–P is twice this — the same ECG as a sinus bradycardia at half the rate, a different ladder' },
    saBlock: { kind: 'assumed', needsTier: ['SN'], label: 'SA exit block (0 none, 1 type I, 2 type II)', unit: '', what: 'a sinus pause read as a sinus discharge that did not leave the node: type II keeps the sinus cycle (the pause is a multiple of it), type I lengthens the SA conduction before the drop (SA Wenckebach)' },
};

const ALWAYS = ['SACT', 'PA', 'HV', 'AHmin', 'PRmin', 'PRmax', 'wideQrsMs', 'concealDepth', 'blockDepth'];
export const MECHANISMS = [
    { id: 'avnodal', label: 'Sinus / AV conduction (1st-degree, Wenckebach, Mobitz II, 2:1)', params: [...ALWAYS, 'ectopicVA', 'blockBelowHis', 'saBlock', 'snCycleMs'] },
    { id: 'avb3', label: 'Complete (3rd-degree) AV block', params: [...ALWAYS, 'blockBelowHis'] },
    { id: 'hisExtra', label: 'Concealed His extrasystoles (pseudo AV block)', params: [...ALWAYS, 'hPrimeLead'] },
    { id: 'avnrt', label: 'AVNRT — typical / atypical by VA', params: [...ALWAYS, 'VA'] },
    { id: 'avrt', label: 'Orthodromic AVRT (accessory pathway)', params: [...ALWAYS, 'VA', 'apVdelay'] },
    { id: 'pjrt', label: 'PJRT (orthodromic AVRT over a slow, decremental pathway — long RP)', params: [...ALWAYS, 'VA', 'apVdelay'] },
    { id: 'avrtAnti', label: 'Antidromic AVRT (anterograde over the pathway)', params: [...ALWAYS, 'VA', 'apAnteMs', 'vhMs'] },
    { id: 'at', label: 'Atrial tachycardia (atrial focus)', params: ALWAYS },
    { id: 'jt', label: 'Junctional tachycardia (nodal focus)', params: [...ALWAYS, 'VA', 'jtNodeMs'] },
    { id: 'pvc', label: 'Sinus + ectopic beats (PVC / junctional)', params: [...ALWAYS, 'ectopicVA', 'vExit'] },
    { id: 'vt', label: 'Ventricular tachycardia (AV dissociation, capture beats)', params: [...ALWAYS, 'ectopicVA', 'vExit'] },
    { id: 'afib', label: 'Atrial fibrillation', params: [...ALWAYS, 'fibMeanMs'] },
    { id: 'flutter', label: 'Atrial flutter', params: [...ALWAYS, 'fWaveMs', 'fPhaseMs'] },
    { id: 'wpw', label: 'Sinus rhythm with ventricular pre-excitation (fusion: accessory pathway + AV node)', params: [...ALWAYS, 'preAH'] },
    { id: 'afibPre', label: 'Pre-excited atrial fibrillation (wide QRS over the pathway, narrow over the node)', params: [...ALWAYS, 'fibMeanMs', 'apAnteMs'] },
    { id: 'atriofascicular', label: 'Atriofascicular (Mahaim) tachycardia — antidromic over a decremental pathway into the right bundle', params: [...ALWAYS, 'VA', 'apAnteMs', 'afVhMs'] },
    { id: 'bbrt', label: 'Bundle-branch re-entry VT (down one branch, up the other)', params: [...ALWAYS, 'septMs', 'bbrtType'] },
    { id: 'paced', label: 'Paced rhythm (VVI, AAI, DDD — from the marks you flag as paced)', params: [...ALWAYS, 'LRI', 'AVI', 'PVARP', 'VRP'], needs: 'pacedMarks' },
];

export const AP_COLOR = '#b45309';
const DEDUP_MS = 40;

// ─── small utilities ────────────────────────────────────────────────────────

const r1 = (t) => Math.round(t * 10) / 10;
const byT = (a, b) => a.tMs - b.tMs;
const byQ = (a, b) => a.qrsOnMs - b.qrsOnMs;
function median(a) {
    if (!a.length) return null;
    const s = a.slice().sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const isWide = (b, P) => (b.qrsWidthMs ?? (b.qrsOffMs - b.qrsOnMs)) >= P.wideQrsMs;
/** Ventricular origin: the focus the reader gave it, else a PVC, or a wide QRS nobody explained with a bundle-branch block. */
const isEctopicLike = (b, P) => focusOf(b) ? focusOf(b) === 'ventricular' : isAtrialOrigin(b) ? false : (b.quality === 'pvc' || (isWide(b, P) && !b.conduction));
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(+v)) ? null : +v;

export function resolveParams(params) {
    const P = { ...DEFAULT_PARAMS };
    for (const [k, v] of Object.entries(params || {})) {
        if (!(k in DEFAULT_PARAMS)) continue;
        P[k] = num(v) ?? DEFAULT_PARAMS[k];
    }
    return P;
}

// Deterministic LCG so the AF drawing is identical on every rebuild.
function lcg(seed) {
    let s = seed >>> 0;
    return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

// ─── pairing ────────────────────────────────────────────────────────────────

/**
 * Pair each QRS with the P that conducted it: the NEAREST preceding P whose
 * PR falls inside [minLead, PRmax] and that no earlier QRS already claimed.
 * Greedy in QRS order — nearest-preceding is what resolves 2:1 and Wenckebach
 * (the extra P sits too close to, or too far from, the QRS and stays unpaired).
 */
/**
 * A PR shorter than this is not conduction, whatever the rest of the strip says. Pre-excitation can be
 * very short, so this sits below the shortest accessory-pathway PR rather than at the nodal floor.
 */
export const PR_FLOOR_MS = 40;

/**
 * Which P conducted to which QRS.
 *
 * The window [PRmin, PRmax] is a prior about hearts in general, and the strip in front of us is evidence
 * about this one. When most beats agree on a PR, a beat whose only candidate P sits a little outside the
 * general window is far more likely to be the same thing as its neighbours than to be a coincidence — a
 * tracing marked at a PR of 85 ms will have some beats at 75, and drawing those two as blocked while
 * drawing the other fourteen as conducted describes no heart that exists.
 *
 * So: pair with the general window first; then, only if that left a QRS with no P at all, and only if the
 * PRs it did find agree closely with each other, widen the window around what this strip actually does and
 * try once more. The wider pass is kept only when it explains more of the strip.
 */
export function pairAtrialToBeats(beats, atrial, params, { minLeadMs } = {}) {
    const P = resolveParams(params);
    const minLead = minLeadMs ?? P.PRmin;
    const B = beats.slice().sort(byQ), A = atrial.slice().sort(byT);
    const aById = new Map(A.map(a => [a.id, a]));

    // What the reader has said outright is never re-decided: a beat told which P conducted it keeps that P,
    // a beat that says none conducted it is never given one, and a P called blocked conducts nothing.
    const forced = new Map();
    for (const b of B) if (!b.noConductedP && !focusOf(b) && b.pairedAtrialId && aById.has(b.pairedAtrialId)) forced.set(b.id, b.pairedAtrialId);
    const alone = new Set(B.filter(b => b.noConductedP || focusOf(b) || isOffstrip(b)).map(b => b.id));
    // A P named as the one a beat went back up to was activated from below, so it is not available to
    // have conducted anything from above. Reserving it here is what makes that answer mean something.
    const spoken = new Set([
        ...forced.values(),
        ...A.filter(a => a.blockedAt).map(a => a.id),
        ...B.map(b => b.retroAtrialId).filter(id => id && aById.has(id)),
    ]);

    const run = (lo, hi) => {
        const claimed = new Set(spoken);
        const pairs = new Map(forced);
        const unpairedV = [];
        for (const b of B) {
            if (alone.has(b.id)) { unpairedV.push(b); continue; }
            if (pairs.has(b.id)) continue;
            let best = null;
            // a beat the reader says went over the pathway has the short PR of pre-excitation
            const floor = overAccessoryPathway(b) ? Math.min(lo, PR_FLOOR_MS) : lo;
            for (const a of A) {
                if (claimed.has(a.id)) continue;
                const lead = b.qrsOnMs - a.tMs;
                if (lead < floor || lead > hi) continue;
                if (!best || a.tMs > best.tMs) best = a;
            }
            if (!best) { unpairedV.push(b); continue; }
            pairs.set(b.id, best.id);
            claimed.add(best.id);
        }
        return { pairs, unpairedA: A.filter(a => !claimed.has(a.id)), unpairedV };
    };

    const first = run(minLead, P.PRmax);
    // Nothing to rescue, or too little agreement to learn from.
    if (!first.unpairedV.length || first.pairs.size < 3) return first;

    const bById = new Map(B.map(b => [b.id, b]));
    const prs = [...first.pairs].map(([bId, aId]) => bById.get(bId).qrsOnMs - aById.get(aId).tMs);
    const med = median(prs);
    const mad = median(prs.map(x => Math.abs(x - med)));
    // Wenckebach lengthens the PR on purpose, so its PRs do not agree and the window must not move.
    if (!(mad <= Math.max(15, 0.15 * med))) return first;

    const lo = Math.max(PR_FLOOR_MS, Math.min(minLead, med - Math.max(35, 4 * mad)));
    if (lo >= minLead) return first;
    const second = run(lo, P.PRmax);
    return second.pairs.size > first.pairs.size ? second : first;
}

/** RR, PR, AH, HV per beat for a given pairing. */
export function measureIntervals(beats, atrial, pairs, params) {
    const P = resolveParams(params);
    const aById = new Map(atrial.map(a => [a.id, a]));
    const B = beats.slice().sort(byQ);
    return B.map((b, i) => {
        const a = pairs.get(b.id) ? aById.get(pairs.get(b.id)) : null;
        // a detector P at the very start of the strip is where the strip begins, not where the P began: no PR
        const atEdge = !!a && a.tMs < 20 && a.source !== 'user';
        const PR = a && !atEdge ? r1(b.qrsOnMs - a.tMs) : null;
        return {
            beatId: b.id,
            RRms: i > 0 ? r1(b.qrsOnMs - B[i - 1].qrsOnMs) : null,
            PRms: PR,
            AHms: PR != null ? r1(PR - P.PA - (b.params?.HV ?? P.HV)) : null,
            HVms: b.params?.HV ?? P.HV,
            VAms: null,
            conduction: b.conduction ?? null,
            flags: atEdge ? ['p-at-strip-start'] : [],
        };
    });
}

// ─── flutter ────────────────────────────────────────────────────────────────

/**
 * F–F cycle and phase from ≥ 2 marked F-wave onsets (they need not be
 * consecutive). The smallest gap between marks is taken as n cycles, n chosen
 * so one cycle lands in the flutter range (160–350 ms); each mark then gets
 * its cycle index and a least-squares line t = phase + k·cycle is fitted
 * (twice, re-indexing with the first estimate).
 * @returns {{cycleMs, phaseMs, n, residualMs, rateBpm}|null}
 */
export function fitFlutter(marks, { minCycle = 160, maxCycle = 350, typical = 250 } = {}) {
    const t = [...new Set((marks || []).map(m => (typeof m === 'number' ? m : m.tMs)).filter(Number.isFinite))]
        .sort((a, b) => a - b);
    if (t.length < 2) return null;
    const gaps = [];
    for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] > 40) gaps.push(t[i] - t[i - 1]);
    if (!gaps.length) return null;
    const g0 = Math.min(...gaps);
    const n = g0 >= minCycle && g0 <= maxCycle ? 1 : Math.max(1, Math.round(g0 / typical));
    let cycle = g0 / n;
    let a = t[0];
    for (let pass = 0; pass < 2; pass++) {
        // each mark's cycle index from the gap to the previous mark (a few cycles at most), not from the first mark:
        // a cycle estimate a few ms off would misnumber the marks far along the strip
        const k = [0];
        for (let i = 1; i < t.length; i++) k.push(k[i - 1] + Math.round((t[i] - t[i - 1]) / cycle));
        if (new Set(k).size < 2) return null;
        const mk = k.reduce((s, v) => s + v, 0) / k.length, mt = t.reduce((s, v) => s + v, 0) / t.length;
        let sxy = 0, sxx = 0;
        k.forEach((kv, i) => { sxy += (kv - mk) * (t[i] - mt); sxx += (kv - mk) ** 2; });
        cycle = sxy / sxx;
        a = mt - cycle * mk;
    }
    const k = [0];
    for (let i = 1; i < t.length; i++) k.push(k[i - 1] + Math.round((t[i] - t[i - 1]) / cycle));
    const k0 = Math.round((t[0] - a) / cycle);
    for (let i = 0; i < k.length; i++) k[i] += k0;
    const residualMs = Math.max(...t.map((x, i) => Math.abs(x - (a + k[i] * cycle))));
    return { cycleMs: r1(cycle), phaseMs: r1(a), n: t.length, residualMs: r1(residualMs), rateBpm: Math.round(60000 / cycle) };
}

// ─── the builder ────────────────────────────────────────────────────────────

function makeBuilder(mechanism, P, T) {
    const L = { tiers: T.list.slice(), mechanism, params: P, events: [], paths: [], intervals: [], notes: [], claims: [] };
    let ne = 0, np = 0;
    const links = new Set();
    const ev = (tier, tMs, frac, o = {}) => {
        const e = { id: 'e' + (ne++), tier, tMs: r1(tMs), frac, style: o.style || 'dot', dir: o.dir || 'ante',
                    role: o.role || '', beatId: o.beatId ?? null, atrialId: o.atrialId ?? null, source: o.source || 'derived',
                    ...(o.timeHandle ? { timeHandle: o.timeHandle } : {}), ...(o.exitSite ? { exitSite: o.exitSite } : {}) };
        L.events.push(e);
        return e;
    };
    const seg = (from, to, o = {}) => {
        const p = { id: 'p' + (np++), beatId: o.beatId ?? null, atrialId: o.atrialId ?? null,
                    from: { tier: from[0], tMs: r1(from[1]), frac: from[2] },
                    to: { tier: to[0], tMs: r1(to[1]), frac: to[2] },
                    style: o.style || 'solid', terminal: o.terminal || 'point', arrow: o.arrow || 'none',
                    curve: o.curve || 0, label: o.label || null, color: o.color || null, role: o.role || '',
                    ...(o.labelAnchor ? { labelAnchor: o.labelAnchor } : {}),
                    ...(o.timeHandle ? { timeHandle: o.timeHandle } : {}) };
        L.paths.push(p);
        return p;
    };
    /** Pass connector: vertical at t between two band positions; nothing when they touch. */
    const link = (t, tierA, fracA, tierB, fracB, o = {}) => {
        if (!T.has(tierA) || !T.has(tierB)) return null;
        const la = T.lvl(tierA, fracA), lb = T.lvl(tierB, fracB);
        if (Math.abs(la - lb) < 1e-6) return null;
        const key = `${r1(t)}|${la}|${lb}`;
        if (links.has(key)) return null;
        links.add(key);
        return seg([tierA, t, fracA], [tierB, t, fracB], { ...o, style: 'pass', role: 'pass' });
    };
    // notes: plain strings (what the viewer lists); claims: the same text with a level and a code, so a
    // UI can badge warnings and link a claim to the elements it concerns
    const note = (s, level = 'info', code = '') => {
        if (L.notes.includes(s)) return;
        L.notes.push(s);
        L.claims.push({ level, code, text: s });
    };
    return { L, ev, seg, link, note, P, T };
}

/** When the wave leaves each junctional level, for a QRS at qrsOn. */
/**
 * Where a beat crosses the junction. A beat may carry timings of its own — an ectopic beat does not
 * conduct through the His–Purkinje system the way the sinus beats around it do — and those win for that
 * beat alone, leaving the rest of the ladder on the ladder's own values.
 */
const beatParams = (B, b) => (b && b.params ? { ...B.P, ...b.params } : B.P);

function junctionTimes(B, qrsOn, own = null) {
    const T = B.T;
    const P = own ? { ...B.P, ...own } : B.P;
    const tHisIn = qrsOn - P.HV;
    const tHb = T.hasBB ? qrsOn - (1 - JUNCTION.hisShare) * P.HV : qrsOn;
    const tLb = T.hasFasc ? tHb + JUNCTION.lbbShare * (qrsOn - tHb) : qrsOn;
    const tAvOut = T.hasHis ? tHisIn : tHb;
    return { tHisIn, tHb, tLb, tAvOut };
}

// Segment builders. Each takes the builder `B` first.

/**
 * Where in the sinus node complex (or below it) a P leaves, and how high on the SN tier its discharge sits:
 * the superior node (the head, near the superior vena cava), its middle, the inferior node / low crista
 * terminalis, or — below the node altogether — the coronary sinus ostium (drawn as an atrial focus low in A).
 */
export const EXIT_SITES = Object.freeze({ superior: 0.2, mid: 0.5, inferior: 0.85, cs: null });
const snFracOf = (a) => (a && a.exitSite && EXIT_SITES[a.exitSite] != null ? EXIT_SITES[a.exitSite] : 0.5);

function sinusEntry(B, a, { sn = true, focus = false, snT = null } = {}) {
    const { P, T } = B;
    if (a.exitSite === 'cs' && !focus) {
        // a low atrial (coronary sinus ostium) focus: it starts low in the atrial tier and spreads up and down
        B.ev('A', a.tMs, 0.75, { style: 'asterisk', role: 'focus-atrial', atrialId: a.id, source: a.source || 'auto', exitSite: 'cs' });
        B.seg(['A', a.tMs, 0.75], ['A', a.tMs, 0], { atrialId: a.id, role: 'atrium-up', arrow: 'end' });
        B.seg(['A', a.tMs, 0.75], ['A', a.tMs, 1], { atrialId: a.id, role: 'atrium' });
        return;
    }
    if (focus) {
        // an atrial focus: the line starts de novo inside the atrial tier, nothing enters it
        B.ev('A', a.tMs, 0.3, { style: 'asterisk', role: 'focus-atrial', atrialId: a.id, source: a.source || 'auto' });
        B.seg(['A', a.tMs, 0.3], ['A', a.tMs, 1], { atrialId: a.id, role: 'atrium' });
        return;
    }
    if (sn && T.hasSN) {
        // The sinus dot sits one sinoatrial conduction time before the P: dragging it is setting SACT.
        // (In SA exit block the discharge times come from the sinus cycle instead, and are not a handle.)
        const own = snT != null && Math.abs(snT - (a.tMs - P.SACT)) > 0.5;
        const h = own ? undefined : { at: 'from', param: 'SACT', atrialId: a.id };
        const t0 = own ? snT : a.tMs - P.SACT;
        const fr = snFracOf(a);
        B.ev('SN', t0, fr, { role: 'sn', atrialId: a.id, timeHandle: h, ...(a.exitSite ? { exitSite: a.exitSite } : {}) });
        B.seg(['SN', t0, fr], ['A', a.tMs, 0], { atrialId: a.id, role: 'sa', timeHandle: h });
    }
    B.ev('A', a.tMs, 0, { role: 'p', atrialId: a.id, source: a.source || 'auto', ...(a.exitSite ? { exitSite: a.exitSite } : {}) });
    B.seg(['A', a.tMs, 0], ['A', a.tMs, 1], { atrialId: a.id, role: 'atrium' });
}

/** Antegrade AV-nodal conduction (in AV, or AV fast when the pair is drawn). */
/**
 * Dual AV-nodal response: the beats the reader gave a P that an EARLIER beat was also given (both pairedAtrialId).
 * The earliest QRS of the P is its fast-pathway beat; every later one is a slow-pathway beat. → Map beatId → atrialId.
 */
function dualSlowBeats(pairs, bById) {
    const byA = new Map();
    for (const [bId, aId] of pairs) { const b = bById.get(bId); if (b && b.pairedAtrialId === aId) (byA.get(aId) || byA.set(aId, []).get(aId)).push(b); }
    const slow = new Map();
    for (const [aId, bs] of byA) if (bs.length >= 2) bs.slice().sort(byQ).slice(1).forEach(b => slow.set(b.id, aId));
    return slow;
}

function dualNote(B, slowOf) {
    if (!slowOf.size) return;
    const iv = new Map(B.L.intervals.map(i => [i.beatId, i]));
    const fast = [], slow = [];
    for (const [bId, aId] of slowOf) {
        if (iv.get(bId)?.PRms != null) slow.push(iv.get(bId).PRms);
        const f = B.L.intervals.find(i => i.beatId !== bId && !slowOf.has(i.beatId) && B.L.paths.some(p => p.role === 'av' && p.beatId === i.beatId && p.atrialId === aId));
        if (f?.PRms != null) fast.push(f.PRms);
    }
    const span = (a) => { if (!a.length) return '…'; const lo = Math.round(Math.min(...a)), hi = Math.round(Math.max(...a)); return lo === hi ? `${lo}` : `${lo}–${hi}`; };
    const n = new Set(slowOf.values()).size;
    B.note(`Dual AV-nodal response (1:2): ${n} P conducted twice — down the fast pathway (PR ${span(fast)} ms) and the slow pathway (PR ${span(slow)} ms, wavy), two QRS from one P.`, 'info', 'dual-response');
}

function avConduct(B, tIn, tOut, o = {}) {
    return B.seg([B.T.av, tIn, 0], [B.T.av, tOut, 1], { role: 'av', ...o });
}

function avBlock(B, tIn, depth, o = {}) {
    B.seg([B.T.av, tIn, 0], [B.T.av, tIn + B.P.AHmin, depth ?? B.P.blockDepth],
          { terminal: 'block', role: 'av-block', ...o });
}

/** Retrograde up the AV node (the fast pathway when the pair is drawn), from its bottom at tFrom. */
function avRetro(B, tFrom, tTo, o = {}) {
    const { T } = B;
    const fromFrac = o.fromFrac ?? 1;
    if (T.dual) B.link(tFrom, 'AVs', fromFrac, 'AVf', 1, { beatId: o.beatId });
    B.seg([T.av, tFrom, T.dual ? 1 : fromFrac], [T.av, tTo, 0], { arrow: 'end', role: 'av-retro', beatId: o.beatId, style: o.style, label: o.label });
}

/** Concealed retrograde penetration: a dashed stub from the bottom of the node. */
function avConcealed(B, tFrom, o = {}) {
    const { T, P } = B;
    B.seg([T.avLow, tFrom, 1], [T.avLow, tFrom + 60, 1 - P.concealDepth],
          { style: 'dashed', terminal: 'block', role: 'av-concealed', ...o });
}

function blockStub(B, tier, t, o = {}) {
    B.seg([tier, t, 0], [tier, t + JUNCTION.stubMs, JUNCTION.stubDepth], { terminal: 'block', role: 'bb-block', ...o });
}

const blockedParts = (c) => new Set(c ? String(c).split('+') : []);

/** RBB / LBB (and LAF / LPF) for one beat, from `src` bottom at tHb, per beat.conduction. */
function branches(B, b, J, src) {
    const { T } = B;
    const q = b.qrsOnMs, o = { beatId: b.id };
    const blk = blockedParts(b.conduction);
    B.link(J.tHb, src, 1, 'LBB', 0, o);                 // entry: crosses RBB
    const ends = [];                                    // tiers that conduct all the way to qrsOn
    if (blk.has('RBBB')) blockStub(B, 'RBB', J.tHb, o);
    else { B.seg(['RBB', J.tHb, 0], ['RBB', q, 1], { ...o, role: 'bb' }); ends.push('RBB'); }
    if (blk.has('LBBB')) blockStub(B, 'LBB', J.tHb, o);
    else if (!T.hasFasc) { B.seg(['LBB', J.tHb, 0], ['LBB', q, 1], { ...o, role: 'bb' }); ends.push('LBB'); }
    else {
        B.seg(['LBB', J.tHb, 0], ['LBB', J.tLb, 1], { ...o, role: 'bb' });
        if (blk.has('LAFB')) blockStub(B, 'LAF', J.tLb, o);
        else { B.seg(['LAF', J.tLb, 0], ['LAF', q, 1], { ...o, role: 'bb' }); ends.push('LAF'); }
        B.link(J.tLb, 'LBB', 1, 'LPF', 0, o);
        if (blk.has('LPFB')) blockStub(B, 'LPF', J.tLb, o);
        else { B.seg(['LPF', J.tLb, 0], ['LPF', q, 1], { ...o, role: 'bb' }); ends.push('LPF'); }
    }
    const top = ends.sort((x, y) => T.idx[x] - T.idx[y])[0];
    if (top) B.link(q, top, 1, 'V', 0, o);
}

/** His (if drawn), branches (if drawn), and the vertical V line. `from` = band the wave leaves the AV level by. */
function hisAndV(B, b, { from, noV = false } = {}) {
    const { T } = B;
    from = from || T.av;
    const J = junctionTimes(B, b.qrsOnMs, b.params);
    if (T.hasHis) {
        B.link(J.tHisIn, from, 1, 'His', 0, { beatId: b.id });
        // Where this segment starts IS the HV, measured back from the QRS onset: an editor can let a
        // reader drag the dot instead of typing the number.
        B.seg(['His', J.tHisIn, 0], ['His', J.tHb, 1],
              { beatId: b.id, role: 'his', timeHandle: { at: 'from', param: 'HV', beatId: b.id } });
    }
    const src = T.hasHis ? 'His' : from;
    if (T.hasBB) branches(B, b, J, src);
    else B.link(b.qrsOnMs, src, 1, 'V', 0, { beatId: b.id });
    if (!noV) vTier(B, b);
}

/**
 * The V tier of a beat: a vertical line at QRS onset, narrow or wide, conducted,
 * aberrant or pre-excited (PREMISES.md: the ventricle is marked by the onset of
 * its activation; a wide QRS is shown by the blocked branch, the pathway or the
 * ventricular focus, not by the V line).
 */
function vTier(B, b) {
    B.ev('V', b.qrsOnMs, 0, { role: 'qrs', beatId: b.id, source: b.source || 'auto' });
    const end = b.qrsOnMs;
    const label = b.origin === 'capture' ? 'capture' : b.origin === 'fusion' ? 'fusion' : null;
    B.seg(['V', b.qrsOnMs, 0], ['V', end, 1], { beatId: b.id, role: 'ventricle', label });
}

function atrialRetro(B, tA, o = {}) {
    B.ev('A', tA, 1, { role: 'p-retro', dir: 'retro', ...o });
    B.seg(['A', tA, 1], ['A', tA, 0], { arrow: 'end', role: 'atrium-retro', ...o });
}

/** Junctional focus (His tier, or low in the AV node when His is hidden). retroTo = retro P time or null. */
function junctionalFocus(B, b, retroTo, { retro = true } = {}) {
    const { T } = B;
    const P = beatParams(B, b);
    const tF = b.qrsOnMs - P.HV;
    const J = junctionTimes(B, b.qrsOnMs, b.params);
    if (T.hasHis) {
        B.ev('His', tF, 0, { style: 'asterisk', role: 'focus-junctional', beatId: b.id });
        hisAndV(B, b, { from: T.avLow });
    } else {
        B.ev(T.avLow, tF, 0.8, { style: 'asterisk', role: 'focus-junctional', beatId: b.id });
        B.seg([T.avLow, tF, 0.8], [T.avLow, J.tAvOut, 1], { beatId: b.id, role: 'junction' });
        hisAndV(B, b, { from: T.avLow });
    }
    if (!retro) return null;
    const fromFrac = T.hasHis ? 1 : 0.8;
    if (retroTo != null) {
        const tA = Math.max(retroTo, tF + 10);
        avRetro(B, tF, tA, { beatId: b.id, fromFrac });
        atrialRetro(B, tA, { beatId: b.id });
        return tA;
    }
    avConcealed(B, tF, { beatId: b.id });
    return null;
}

/** Leave the ventricle at time t: a slant from mid-V (the focus / activation) to the top of V. */
function vExit(B, b, t, role = 'ventricle-retro') {
    B.seg(['V', b.qrsOnMs, 0.5], ['V', t, 0], { beatId: b.id, role });
}

/** Ventricular focus (PVC / ventricular escape). retroTo as above. */
function ventricularFocus(B, b, retroTo, { retro = true } = {}) {
    const { T } = B;
    const P = beatParams(B, b);
    B.ev('V', b.qrsOnMs, 0.5, { style: 'asterisk', role: 'focus-ventricular', beatId: b.id, source: b.source || 'auto' });
    B.seg(['V', b.qrsOnMs, 0.5], ['V', b.qrsOnMs, 1], { beatId: b.id, role: 'ventricle' });
    if (!retro) return null;
    const tExit = b.qrsOnMs + P.vExit;
    vExit(B, b, tExit);
    const upper = T.hasHis ? 'His' : T.avLow;
    let tUp = tExit;                                    // time the wave reaches the bottom of `upper`
    if (T.hasBB) {
        const share = (1 - JUNCTION.hisShare) * P.HV;
        tUp = tExit + share;
        B.seg(['V', tExit, 0], ['RBB', tUp, 0], { beatId: b.id, role: 'bb-retro' });
        B.link(tUp, 'RBB', 0, upper, 1, { beatId: b.id });
    } else B.link(tExit, 'V', 0, upper, 1, { beatId: b.id });
    let tAV = tUp;
    if (T.hasHis) {
        tAV = tExit + P.HV;
        B.seg(['His', tUp, 1], ['His', tAV, 0], { arrow: 'end', beatId: b.id, role: 'his-retro' });
    }
    if (retroTo != null) {
        const tA = Math.max(retroTo, tAV + 10);
        if (retroTo < tAV + 10) B.note(`Ectopic VA ${Math.round(retroTo - b.qrsOnMs)} ms is shorter than the retrograde path (vExit + HV); drawn at the minimum.`, 'warning', 'ectopic-va-short');
        avRetro(B, tAV, tA, { beatId: b.id });
        atrialRetro(B, tA, { beatId: b.id });
        snInvade(B, tA, { beatId: b.id });
        return tA;
    }
    avConcealed(B, tAV, { beatId: b.id });
    return null;
}

/**
 * Retrograde atrial activation continues into the sinus node and discharges it
 * (resets its cycle) — drawn only when the SN tier is shown.
 */
function snInvade(B, tA, o = {}) {
    const { P, T } = B;
    if (!T.hasSN) return;
    B.seg(['A', tA, 0], ['SN', tA + P.SACT, 0.5], { arrow: 'end', role: 'sn-retro', ...o });
}

/** Retrograde over the accessory pathway: one straight line labelled AP, ventricle → atrium (at the retrograde P onset). */
function apRetro(B, b, tA, { longRP = false } = {}) {
    const t = b.qrsOnMs + B.P.apVdelay;
    vExit(B, b, t, 'v-to-ap');
    B.seg(['V', t, 0], ['A', tA, 1], { label: 'AP', color: AP_COLOR, arrow: 'end', style: longRP ? 'wavy' : 'solid', beatId: b.id, role: 'ap' });
}

// ─── the atrial activation before the strip ─────────────────────────────────

/** The PR an off-strip beat is drawn with when the strip gives none: PA + a typical AH (80 ms, ≥ AH min) + HV. */
const typicalPR = (P) => P.PA + P.HV + Math.max(P.AHmin, 80);

/**
 * The AV conduction time a strip shows: the median PR of the beats its P waves conducted (the median FR in flutter,
 * on the F-wave grid fitted from the marks), else the engine's typical PR (PA + 80 + HV) — always the typical PR in
 * AF, whose f waves are schematic. A beat over the accessory pathway is no yardstick (its PR is the pathway's), except
 * in the pre-excitation reading, where every PR is.
 */
export function stripConductionMs({ beats = [], atrial = [], mechanism = 'avnodal', params = null, durationMs = null } = {}) {
    const P = resolveParams(params);
    const B = beats.slice().sort(byQ), A = atrial.slice().sort(byT);
    if (mechanism === 'afib' || mechanism === 'afibPre') return typicalPR(P);
    if (mechanism === 'flutter') {
        const w = flutterWaves(B, A, P, durationMs);
        if (!w.F) return typicalPR(P);
        const { pairs } = pairAtrialToBeats(B.filter(b => !isEctopicLike(b, P)), w.F, P, { minLeadMs: P.PA + P.HV + P.AHmin });
        const fT = new Map(w.F.map(f => [f.id, f.tMs]));
        return median(B.filter(b => pairs.has(b.id)).map(b => b.qrsOnMs - fT.get(pairs.get(b.id)))) ?? typicalPR(P);
    }
    const wpw = mechanism === 'wpw';
    const { pairs } = pairAtrialToBeats(wpw ? B : B.filter(b => isAtrialOrigin(b) || b.quality !== 'pvc'), A, P, wpw ? { minLeadMs: PR_FLOOR_MS } : {});
    const aT = new Map(A.map(a => [a.id, a.tMs]));
    return median(B.filter(b => pairs.has(b.id) && (wpw || !overAccessoryPathway(b))).map(b => b.qrsOnMs - aT.get(pairs.get(b.id)))) ?? typicalPR(P);
}

/** How near the strip's start (ms after QRS onset − AV conduction) an atrial event still counts as before it. */
export const OFFSTRIP_MARGIN_MS = 40;

/**
 * Where the tracing begins, on the marks' time axis: `input.stripStartMs`, else 0. An editor whose time zero is not
 * the strip's left edge (Lewis Ladder: zero is the first grid click, so the marks left of it are negative) says it here;
 * without it a beat at −30 ms would be read as the strip's first and its atrial event clipped to 0, after its QRS.
 */
export const stripStartOf = (input) => (input && Number.isFinite(input.stripStartMs) ? input.stripStartMs : 0);

/**
 * The beats whose atrial activation could have fallen before the strip began: the leading beat(s) whose QRS onset
 * comes before the strip's AV conduction time (stripConductionMs) plus a small margin, with no atrial mark before
 * them. Only the first beat(s) of a strip can qualify — a beat in the middle of it never does, in AF and flutter as
 * in sinus rhythm (where there are no P marks at all, "no mark before it" alone would let every beat in). Empty in
 * the readings that do not read 'offstrip'.
 */
export function offstripCandidates(input = {}) {
    const mechanism = input.mechanism;
    if (!OFFSTRIP_READINGS.has(mechanism)) return new Set();
    const pr = stripConductionMs(input);
    // in AF and flutter the atrial marks are the waves themselves (schematic, or the F grid): they are not P waves
    const visible = mechanism === 'afib' || mechanism === 'afibPre' || mechanism === 'flutter' ? [] : (input.atrial || []);
    const start = stripStartOf(input);
    const out = new Set();
    for (const b of (input.beats || []).slice().sort(byQ)) {
        if (b.qrsOnMs - pr - start > OFFSTRIP_MARGIN_MS) break;
        if (visible.some(a => a.tMs < b.qrsOnMs)) break;
        out.add(b.id);
    }
    return out;
}

/**
 * A beat saved with `origin: 'offstrip'` where it cannot be (the middle of the strip, or with a P before it) is a beat
 * conducted from the atria: it is read as `origin: 'atrial'`. In the readings that know neither, both are dropped.
 * Returns the beats (the same objects when nothing changes).
 */
export function resolveBeatOrigins(input = {}) {
    const beats = input.beats || [];
    const mech = input.mechanism;
    if (!beats.some(b => b && (b.origin === 'offstrip' || b.origin === 'atrial'))) return beats;
    const known = OFFSTRIP_READINGS.has(mech);
    const cand = known ? offstripCandidates(input) : new Set();
    return beats.map(b => {
        if (!b || (b.origin !== 'offstrip' && b.origin !== 'atrial')) return b;
        if (!known) { const { origin, ...rest } = b; return rest; }
        if (b.origin === 'offstrip' && !cand.has(b.id)) return { ...b, origin: 'atrial' };
        return b;
    });
}

/** What the 'atrial' origin is called, by the mechanism's atrial activity. */
export function atrialOriginLabel(mechanism) {
    return mechanism === 'afib' || mechanism === 'afibPre' ? 'atrial (conduzido da FA)'
        : mechanism === 'flutter' ? 'atrial (conduzido do flutter)' : 'atrial (conduzido da P)';
}

/**
 * The Origin choices an editor offers for one QRS — pure, so it can be tested without a page.
 *   ''           as read (what the engine drew, in brackets)
 *   'offstrip'   atrial, before the tracing: only for a first beat whose atrial event falls at or before t = 0
 *   'atrial'     conducted from the atria (P / f / F): in ATRIAL_ORIGIN_READINGS, never on a paced beat
 *   'junctional' / 'ventricular'  a focus
 * @param o.beat    the QRS; o.beats, o.atrial, o.mechanism, o.params, o.durationMs the strip; o.ladder the drawing;
 *                  o.hasHis names the junctional focus
 * @returns {{ options: {value:string,label:string,title?:string}[], selected: string, asRead: string }}
 */
export function beatOriginChoices({ beat, beats = [], atrial = [], mechanism = 'avnodal', params = null, durationMs = null, ladder = null, hasHis = true } = {}) {
    const mech = RULES[mechanism] ? mechanism : 'avnodal';
    const ev = (ladder?.events || []).filter(e => e.beatId === beat.id);
    const drawnFocus = ev.find(e => e.role === 'focus-junctional' || e.role === 'focus-ventricular')?.role;
    const asRead = drawnFocus === 'focus-ventricular' ? 'ventricular focus' : drawnFocus === 'focus-junctional' ? 'junctional focus'
        : ev.some(e => e.role === 'p-offstrip') ? 'atrial, antes do traçado' : 'conducted';
    const devised = beat.origin === 'paced' || beat.origin === 'capture' || beat.origin === 'fusion';
    const offOk = !devised && OFFSTRIP_READINGS.has(mech) && offstripCandidates({ beats, atrial, mechanism: mech, params, durationMs }).has(beat.id);
    const atrialOk = !devised && ATRIAL_ORIGIN_READINGS.has(mech);
    const focus = focusOf(beat);
    // an 'offstrip' that cannot be (an old file, the middle of the strip) is shown — and drawn — as 'atrial'
    const origin = beat.origin === 'offstrip' && !offOk ? 'atrial' : beat.origin;
    const selected = focus || (origin === 'offstrip' && offOk ? 'offstrip' : origin === 'atrial' && atrialOk ? 'atrial' : '');
    const options = [{ value: '', label: `as read (${asRead})` }];
    if (offOk) options.push({ value: 'offstrip', label: 'atrial, antes do traçado (não visível)', title: 'Conducted from the atria; the atrial activation fell before the tracing began' });
    if (atrialOk) options.push({ value: 'atrial', label: atrialOriginLabel(mech), title: 'Conducted from the atria: no focus; a wide QRS is drawn conducted (aberrant)' });
    options.push({ value: 'junctional', label: hasHis ? 'junctional focus (His)' : 'junctional focus (AV junction)' });
    options.push({ value: 'ventricular', label: 'ventricular focus' });
    return { options, selected, asRead };
}

/**
 * Which beats are conducted from an atrial activation before the strip: the offstrip candidates (offstripCandidates)
 * the reader set so — `origin: 'offstrip'`, or `'atrial'` with no wave on the tracing to conduct it — and, read, not
 * said, the leading run of candidates nothing conducted, while nothing says a beat arose on its own (a focus, a PVC
 * or a wide QRS no block explains, "no P conducted it", a retrograde P, a paced / capture / fusion beat).
 * @param beats      sorted by QRS onset
 * @param conducted  (beat) → true when the reading already conducted it from a mark or a wave
 * @param cand       offstripCandidates of the strip
 */
function offstripBeats(B, beats, conducted, cand = new Set()) {
    const out = new Set(beats.filter(b => cand.has(b.id) && (isOffstrip(b) || (isAtrialOrigin(b) && !conducted(b)))).map(b => b.id));
    for (const b of beats) {
        if (out.has(b.id)) continue;
        if (conducted(b)) break;
        if (b.origin || focusOf(b) || b.quality === 'pvc' || b.noConductedP || b.retroAtrialId || isEctopicLike(b, B.P)) break;
        if (!cand.has(b.id)) break;
        out.add(b.id);
    }
    return out;
}

/**
 * A beat the reader says was conducted from the atria (`origin: 'atrial'`) with no P, f or F wave on the tracing
 * that could have conducted it: the atrial event is inferred at the strip's PR before the QRS (a filled dot, solid —
 * it is inside the strip), then the AV node, His, branches and ventricle as any conducted beat.
 */
function inferredAtrialBeat(B, b, prMs, { wave = 'p' } = {}) {
    const J = junctionTimes(B, b.qrsOnMs, b.params);
    const tA = Math.max(0, b.qrsOnMs - prMs);
    B.ev('A', tA, 0, { style: wave === 'f' ? 'none' : 'dot', role: 'p-inferred', beatId: b.id, source: 'inferred' });
    B.seg(['A', tA, 0], ['A', tA, 1], { beatId: b.id, role: 'atrium-inferred' });
    avConduct(B, tA, Math.max(J.tAvOut, tA + 10), { beatId: b.id });
    hisAndV(B, b);
}

/**
 * An off-strip beat: the atrium fired PR before the QRS — before the strip, so it is drawn at the left edge
 * (t = 0, the PR clipped there), dashed and inferred — then the AV node, His, branches and ventricle as any
 * conducted beat. `wave` is what the atrial event was: a P ('p'), an f wave ('f', drawn without a dot, as the
 * f waves are) or an F wave ('F').
 */
function offstripBeat(B, b, prMs, { wave = 'p' } = {}) {
    const J = junctionTimes(B, b.qrsOnMs, b.params);
    const tA = Math.max(B.stripStartMs ?? 0, b.qrsOnMs - prMs);
    B.ev('A', tA, 0, { style: wave === 'f' ? 'none' : 'dot', role: 'p-offstrip', beatId: b.id, source: 'inferred' });
    B.seg(['A', tA, 0], ['A', tA, 1], { beatId: b.id, role: 'atrium-offstrip', style: 'dashed' });
    avConduct(B, tA, Math.max(J.tAvOut, tA + 10), { beatId: b.id });
    hisAndV(B, b);
}

function offstripNote(B, off, wave = 'P') {
    if (!off.size) return;
    B.L.offstrip = [...off];
    B.note(`${off.size} beat(s) conducted from an atrial activation before the strip began (no ${wave} on the tracing): drawn from the strip's left edge (dashed), not as a junctional focus.`, 'info', 'offstrip');
}

function rrStats(beats) {
    const B = beats.slice().sort(byQ);
    const rr = [];
    for (let i = 1; i < B.length; i++) rr.push(B[i].qrsOnMs - B[i - 1].qrsOnMs);
    return { rr, med: median(rr) };
}

// ─── sinoatrial exit block ──────────────────────────────────────────────────

/**
 * Sinoatrial exit block from the P–P series alone: the sinus discharge is not on the ECG, its exit is.
 * A pause is a P–P at least 1.4 × the basic cycle (the median of the others), entered abruptly (at least
 * 1.35 × the P–P before it): the shape a dropped P gives, not the gradual swing of a sinus arrhythmia.
 *   type II — every pause a whole multiple (2 or 3, ± 10 %) of the basic cycle: the node kept its rhythm,
 *             one exit failed;
 *   type I  — every pause shorter than twice the P–P before it and no multiple of the basic one (≤ 1.85 ×):
 *             SA Wenckebach, the exit time grows, the P–P shorten before the drop.
 * The same rule as the rhythm detector's R11 sinoatrialBlock (which adds waveform checks), on the marks.
 * It also places the sinus node for the SN tier: type II on the basic cycle; type I on ONE sinus clock for the
 * whole strip — the node fires regularly, the SA conduction grows through each group and one discharge does
 * not leave. A group's first P carries the shortest SA time (the conduction recovered during the drop), so
 * from one group start to the next is a whole number of sinus cycles (n conducted + 1 dropped); the clock's
 * cycle is the fit through every group start, its phase puts the group starts at `sact`. `force` (1 or 2)
 * draws that type even when the pauses do not say it.
 * @returns {{ kind: 1|2|null, basicMs, pauses: [{ i, ppMs, ratio }], snOf: Map<atrialId, number>, blocked: number[], why,
 *            clock: { cycleMs, phaseMs, fits, sactMs[] } | null (type I) } | null}
 */
export function sinoatrialPattern(atrial, { sact = DEFAULT_PARAMS.SACT, force = 0 } = {}) {
    const A = atrial.filter(a => !isPacedMark(a)).slice().sort(byT);
    if (A.length < 4) return null;
    const pp = A.slice(1).map((a, i) => a.tMs - A[i].tMs);
    const med0 = median(pp);
    const long = pp.map(x => x >= 1.4 * med0);
    // the basic cycle: neither a pause, nor a premature cycle (a PAC), nor the cycle after one (its reset)
    const premature = pp.map(x => x < 0.8 * med0);
    const rest = pp.filter((x, i) => !long[i] && !premature[i] && !(i > 0 && premature[i - 1]));
    if (rest.length < 3 || !long.some(Boolean)) return null;
    const basic = median(rest);
    const mu = rest.reduce((a, x) => a + x, 0) / rest.length;
    const restCv = Math.sqrt(rest.reduce((a, x) => a + (x - mu) ** 2, 0) / rest.length) / mu;
    const pauses = [];
    for (let i = 0; i < pp.length; i++) {
        if (!long[i]) continue;
        const prev = i > 0 && !long[i - 1] ? pp[i - 1] : null;
        // a premature P before the pause (a PAC and its reset) is not an exit block
        if (prev != null && prev < 0.8 * med0) return null;
        if (prev != null && pp[i] < 1.35 * prev && !force) return null;
        pauses.push({ i, ppMs: pp[i], prev, ratio: +(pp[i] / basic).toFixed(2) });
    }
    const mult = (p) => { const m = Math.round(p.ppMs / basic); return m >= 2 && m <= 3 && Math.abs(p.ppMs / basic - m) <= 0.1 * m ? m : 0; };
    const t1 = (p) => !mult(p) && p.ppMs / basic <= 1.85 && (p.prev == null || p.ppMs < 2 * p.prev);
    // type I on two such pauses, or on one in an otherwise steady sinus rhythm (the P–P off it within a CV of 0.06):
    // one long cycle in a rhythm that varies anyway is more often a sinus arrhythmia or a hidden PAC
    // (and not on one pause in a strip with PACs: a blocked PAC hidden in the T and the reset after it look the same)
    let kind = pauses.every(mult) ? 2 : pauses.every(p => t1(p) || mult(p)) && pauses.some(t1) && (pauses.length >= 2 || (restCv <= 0.06 && !premature.some(Boolean))) ? 1 : null;
    if (force === 1 || force === 2) kind = force;
    const snOf = new Map(A.map(a => [a.id, a.tMs - sact]));
    const blocked = [];
    let clock = null, basicClock = null;
    if (kind === 2) {
        for (const p of pauses) {
            const k = Math.max(2, Math.round(p.ppMs / basic));
            for (let j = 1; j < k; j++) blocked.push(r1(A[p.i].tMs - sact + j * p.ppMs / k));
        }
    } else if (kind === 1) {
        // one sinus clock: the index of each discharge counts the conducted P and one dropped discharge per pause
        const idx = [0];
        for (let i = 1; i < A.length; i++) idx.push(idx[i - 1] + (long[i - 1] ? 2 : 1));
        // group starts: the P after each pause (and the first P of the strip, when the first pause gives no
        // second start to fit with)
        const starts = pauses.map(p => p.i + 1);
        let cycle;
        if (starts.length >= 2) {
            // least squares through (index, time) of the group starts: the slope is the sinus cycle
            const xs = starts.map(i => idx[i]), ys = starts.map(i => A[i].tMs);
            const mx = xs.reduce((a, x) => a + x, 0) / xs.length, my = ys.reduce((a, y) => a + y, 0) / ys.length;
            const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
            cycle = xs.reduce((a, x, k) => a + (x - mx) * (ys[k] - my), 0) / sxx;
        } else cycle = (A[starts[0]].tMs - A[0].tMs) / (idx[starts[0]] - idx[0]);
        // the phase: the group starts at the shortest SA time
        const phase = starts.reduce((a, i) => a + (A[i].tMs - sact - idx[i] * cycle), 0) / starts.length;
        const S = (k) => phase + k * cycle;
        const sacts = A.map((a, i) => a.tMs - S(idx[i]));
        let fits = sacts.every(x => x >= sact - 15 && x <= 400);
        for (let i = 1; i < A.length && fits; i++) if (!long[i - 1] && sacts[i] < sacts[i - 1] - 10) fits = false;
        A.forEach((a, i) => snOf.set(a.id, r1(S(idx[i]))));
        for (const p of pauses) blocked.push(r1(S(idx[p.i] + 1)));
        clock = { cycleMs: r1(cycle), phaseMs: r1(phase), fits, sactMs: sacts.map(r1) };
        basicClock = cycle;
    }
    const fmt = pauses.map(p => `${Math.round(p.ppMs)} ms (${p.ratio}×)`).join(', ');
    const why = kind === 2 ? `sinus pause(s) of ${fmt}, a whole multiple of the basic P–P (${Math.round(basic)} ms): SA exit block type II`
        : kind === 1 ? `abrupt sinus pause(s) of ${fmt}, shorter than twice the P–P before and no multiple of the basic one (${Math.round(basic)} ms): SA exit block type I (SA Wenckebach), the node drawn on one clock of ${Math.round(basicClock)} ms${clock && !clock.fits ? ' — the P waves do not fit one clock with a growing SA conduction: read it with care' : ''}`
        : `sinus pause(s) of ${fmt} that fit neither type of SA exit block`;
    return { kind, basicMs: Math.round(basic), pauses: pauses.map(p => ({ i: p.i, ppMs: Math.round(p.ppMs), ratio: p.ratio })), snOf, blocked, why, clock };
}

/** A sinus discharge that did not leave the node: a dot on the SN tier and a line that stops inside it. */
function saExitBlock(B, t, frac = 0.5) {
    B.ev('SN', t, frac, { role: 'sn-blocked' });
    B.seg(['SN', t, frac], ['SN', t + B.P.SACT * 0.6, Math.max(frac + 0.3, 0.95)], { terminal: 'block', role: 'sa-block' });
}

/**
 * The sinus node drawn exactly as given: `sn` = [{ tMs | t, exit: true | false, sact? }]. A discharge that exits
 * is the one of the P at t + sact (or, without sact, the first P after it within 400 ms); one that does not is a
 * blocked discharge. Nothing is inferred: a P without a discharge is drawn at the plain SA time.
 * @returns {{ snOf: Map<atrialId, number>, blocked: number[], unmatched: number }}
 */
export function explicitSinusNode(sn, atrial, { sact = DEFAULT_PARAMS.SACT } = {}) {
    const A = atrial.slice().sort(byT);
    const snOf = new Map(), blocked = [];
    let unmatched = 0;
    for (const m of sn.slice().map(x => ({ ...x, tMs: num(x.tMs ?? x.t) })).filter(x => x.tMs != null).sort(byT)) {
        if (m.exit === false) { blocked.push(r1(m.tMs)); continue; }
        const want = num(m.sact) != null ? m.tMs + num(m.sact) : null;
        const free = A.filter(a => !snOf.has(a.id));
        const hit = want != null ? free.find(a => Math.abs(a.tMs - want) <= DEDUP_MS)
                                 : free.find(a => a.tMs > m.tMs && a.tMs - m.tMs <= 400);
        if (hit) snOf.set(hit.id, r1(m.tMs)); else unmatched++;
    }
    return { snOf, blocked, unmatched };
}

/**
 * A sinus node faster than the P waves (`snCycleMs`): every P keeps its plain SA time, and the discharges of the
 * same clock that fall between two P waves (and before the first, after the last) did not leave the node.
 * Persistent 2:1 SA block: the ECG is a sinus bradycardia at half the rate, only the ladder differs.
 */
function sinusClockBlocks(atrial, cycle, sact, durationMs) {
    const A = atrial.filter(a => !isPacedMark(a)).slice().sort(byT);
    const out = [];
    if (!A.length || !(cycle >= 200)) return out;
    for (let i = 0; i < A.length; i++) {
        const sn = A[i].tMs - sact;
        const next = i + 1 < A.length ? A[i + 1].tMs - sact : null;
        const k = next != null ? Math.round((next - sn) / cycle) : 0;
        for (let j = 1; j < k; j++) out.push(r1(sn + j * (next - sn) / k));
    }
    // the same clock beyond the first and the last P, when the P–P says how many discharges each P takes
    const pp = A.length > 1 ? median(A.slice(1).map((a, i) => a.tMs - A[i].tMs)) : null;
    const k = pp ? Math.round(pp / cycle) : 0;
    if (k >= 2) {
        const first = A[0].tMs - sact, last = A[A.length - 1].tMs - sact;
        for (let j = 1; j < k && first - j * cycle >= 0; j++) out.push(r1(first - j * cycle));
        for (let j = 1; j < k && (durationMs == null || last + j * cycle <= durationMs - 20); j++) out.push(r1(last + j * cycle));
    }
    return out.sort((a, b) => a - b);
}

// ─── mechanisms ─────────────────────────────────────────────────────────────

/**
 * Sinus / AV conduction. Covers normal conduction, 1st-degree, both types of
 * 2nd-degree and 2:1 WITHOUT separate rules: AH is a per-beat residual
 * (PR − PA − HV) measured from where the P and the QRS really are, so a
 * lengthening AH, a dropped P or a constant-AH drop all fall out of pairing.
 */
function buildAvNodal(B, input, { excludeWide = false, vt = false, atFocus = false } = {}) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ);
    // In VT the delineator's "P onsets" are one per QRS, found in the previous
    // T wave — noise. Only the P waves the user marks count (as in AF), and those a caller placed from the
    // diagnosis on a regular atrial grid (source 'inferred': the dissociated P a report of VT implies).
    const atrial = (vt ? input.atrial.filter(a => a.source === 'user' || a.source === 'inferred' || a.anchor === 'D') : input.atrial).slice().sort(byT);
    // In VT the wide beat is the dominant one, so the morphology classifier flags
    // the NARROW capture beat as different — width decides there, relative to the
    // run: a capture measured a little wide (T and P overlap) is still clearly
    // narrower than the VT beats around it.
    const wOf = (b) => b.qrsWidthMs ?? (b.qrsOffMs - b.qrsOnMs);
    const medW = median(beats.map(wOf)) ?? 0;
    // The VT reading is the reader's: the run's dominant beat is ventricular whatever its width in this lead (the
    // delineator under-measures a wide QRS in II) and whatever bundle-branch label a supraventricular reading of
    // the same marks gave it (a report of SVT + RBBB labels every beat). Only a beat set to another focus, a fusion /
    // capture, or one clearly narrower than the run (a capture) is not.
    const ectopic = vt ? (b) => focusOf(b) ? focusOf(b) === 'ventricular'
                                : b.origin !== 'fusion' && b.origin !== 'capture' && !isAtrialOrigin(b) && wOf(b) >= 0.85 * medW
                       : (b) => !isAtrialOrigin(b) && (b.quality === 'pvc' || (excludeWide && isWide(b, P) && !b.conduction));

    const { pairs } = pairAtrialToBeats(beats.filter(b => !ectopic(b)), atrial, P);
    const bById = new Map(beats.map(b => [b.id, b]));
    // Dual AV-nodal response (1.39): the reader gave ONE P to two QRS (both told, pairedAtrialId) — the P went down
    // the fast pathway (the first QRS) and the slow pathway (the later one). Only the fast beat is the P's beat for the
    // conduction pattern, the AH and the PR notes; the slow one is drawn wavy from the same P. Never read on its own.
    const slowOf = dualSlowBeats(pairs, bById);
    const beatOfA = new Map([...pairs].filter(([bId]) => !slowOf.has(bId)).map(([bId, aId]) => [aId, bId]));
    // The first beat(s) whose P fell before the strip began: conducted, drawn from the left edge (not in VT).
    const prOff = median([...pairs].filter(([bId]) => !overAccessoryPathway(bById.get(bId)))
        .map(([bId, aId]) => bById.get(bId).qrsOnMs - atrial.find(x => x.id === aId).tMs)) ?? typicalPR(P);
    const off = vt ? new Set() : offstripBeats(B, beats, (b) => pairs.has(b.id) || ectopic(b), input.offstripOk);

    // Retrograde P of an ectopic beat: claim a marked P near qrsOn + ectopicVA.
    const retroOf = new Map();          // beatId → atrial (or {tMs} if derived)
    const claimedRetro = new Set();
    // A beat the reader has pointed at its own retrograde P: that P is the one it went back up to,
    // whatever the VA parameter would have found, and it is taken before any of them are guessed.
    for (const b of beats) {
        if (!b.retroAtrialId || pairs.has(b.id) || off.has(b.id) || (!vt && isAtrialOrigin(b))) continue;
        const hit = atrial.find(a => a.id === b.retroAtrialId && !beatOfA.has(a.id));
        if (hit) { claimedRetro.add(hit.id); retroOf.set(b.id, hit); }
    }
    // A beat may carry its own retrograde VA: it is drawn with a retro P even when the ladder conceals
    // them, and concealed (its own value empty) even when the ladder draws them.
    for (const b of beats) {
        if (pairs.has(b.id) || retroOf.has(b.id) || off.has(b.id) || (!vt && isAtrialOrigin(b))) continue;
        const va = b.params && 'ectopicVA' in b.params ? b.params.ectopicVA : P.ectopicVA;
        if (va == null) continue;
        const want = b.qrsOnMs + va;
        const hit = atrial.find(a => !beatOfA.has(a.id) && !claimedRetro.has(a.id) && Math.abs(a.tMs - want) <= DEDUP_MS);
        if (hit) { claimedRetro.add(hit.id); retroOf.set(b.id, hit); }
        else retroOf.set(b.id, { tMs: want });
    }

    // AH per conducted P, then the conduction pattern (which decides where a
    // blocked P is drawn: AV node, or His for a Mobitz II pattern).
    const ahOf = new Map();
    // A beat over the pathway says nothing about the node from its PR: its nodal wave is the assumed one.
    for (const [bId, aId] of pairs) {
        if (slowOf.has(bId)) continue;
        const a = atrial.find(x => x.id === aId), b = bById.get(bId);
        ahOf.set(aId, overAccessoryPathway(b) ? beatParams(B, b).preAH : b.qrsOnMs - P.HV - (a.tMs + P.PA));
    }
    // The AH a blocked P is drawn crossing the node with is read off the measured beats: a beat over the
    // pathway carries only the assumed nodal AH, so it is no yardstick (unless nothing else conducted).
    const measuredAHs = [...pairs].filter(([bId]) => !slowOf.has(bId) && !overAccessoryPathway(bById.get(bId))).map(([, aId]) => ahOf.get(aId));
    const AHs = measuredAHs.length ? measuredAHs : [...ahOf.values()];
    const ectopicOnsets = beats.filter(b => !pairs.has(b.id) && !off.has(b.id) && (vt || !isAtrialOrigin(b))).map(b => b.qrsOnMs);
    // A P so close to the end that its QRS would fall after the record is not
    // a blocked P — the strip just stops. Enter the node, leave the end open.
    const pairedPR = [...pairs].filter(([bId]) => !slowOf.has(bId)).map(([bId, aId]) => bById.get(bId).qrsOnMs - atrial.find(x => x.id === aId).tMs);
    const reachMs = (pairedPR.length ? Math.max(...pairedPR) : 200) + 40;
    const lastQ = beats.length ? beats[beats.length - 1].qrsOnMs : -Infinity;
    const truncated = new Set(atrial.filter(a => !beatOfA.has(a.id) && !claimedRetro.has(a.id) &&
        a.tMs > lastQ && input.durationMs != null && input.durationMs - a.tMs < reachMs).map(a => a.id));
    // In VT a P before the first QRS belongs to a beat before the strip began (its
    // retrograde P, or a dissociated one): draw the atrial activation only.
    const firstQ = beats.length ? beats[0].qrsOnMs : Infinity;
    const leading = new Set(vt ? atrial.filter(a => !beatOfA.has(a.id) && !claimedRetro.has(a.id) && a.tMs < firstQ).map(a => a.id) : []);

    const pattern = classifyConduction(atrial, beatOfA, ahOf, new Set([...claimedRetro, ...truncated, ...leading]), ectopicOnsets);
    // What the conduction pattern is, for anyone reading the ladder (the rhythm rules read it, never redraw it)
    B.L.conduction = { twoToOne: pattern.twoToOne, wenckebach: pattern.wenckebach, mobitz2: pattern.mobitz2.size,
                       pac: pattern.pac, blocked: pattern.blocked, explained: pattern.explained, maxRunBlocked: pattern.maxRunBlocked ?? 0 };
    // Sinoatrial exit block (SN tier, saBlock 1 or 2): where the node fired for each P, and where it fired in vain
    const sinusP = atrial.filter(a => !claimedRetro.has(a.id));
    // the sinus node: drawn as given (explicit discharges), on a fixed clock faster than the P (snCycleMs), or
    // read from the pauses (saBlock)
    const given = T.hasSN && !atFocus && !vt && input.sn && input.sn.length ? explicitSinusNode(input.sn, sinusP, { sact: P.SACT }) : null;
    const sa = !given && T.hasSN && P.saBlock >= 1 && !atFocus && !vt
        ? sinoatrialPattern(sinusP, { sact: P.SACT, force: P.saBlock >= 1.5 ? 2 : 1 }) : null;
    const clockBlocked = !given && !sa && T.hasSN && !atFocus && !vt && P.snCycleMs != null ? sinusClockBlocks(sinusP, P.snCycleMs, P.SACT, input.durationMs) : null;
    if (given) {
        for (const t of given.blocked) saExitBlock(B, t);
        B.L.saBlock = { kind: null, explicit: true, blocked: given.blocked.length };
        if (given.unmatched) B.note(`${given.unmatched} sinus discharge(s) marked as exiting have no P after them: not drawn.`, 'caution', 'sn-unmatched');
    } else if (sa) {
        for (const t of sa.blocked) saExitBlock(B, t);
        B.L.saBlock = { kind: sa.kind, basicMs: sa.basicMs, pauses: sa.pauses, blocked: sa.blocked.length, ...(sa.clock ? { clock: sa.clock } : {}) };
    } else if (clockBlocked) {
        for (const t of clockBlocked) saExitBlock(B, t);
        const pp = sinusP.length > 1 ? median(sinusP.slice(1).map((a, i) => a.tMs - sinusP[i].tMs)) : null;
        const ratio = pp ? Math.round(pp / P.snCycleMs) : null;
        B.L.saBlock = { kind: 2, fixedRatio: ratio, snCycleMs: P.snCycleMs, blocked: clockBlocked.length };
    }
    const snOf = given ? given.snOf : sa ? sa.snOf : null;

    for (const a of atrial) {
        if (claimedRetro.has(a.id)) continue;   // drawn by its ectopic beat
        if (leading.has(a.id)) {
            B.ev('A', a.tMs, 1, { role: 'p-edge', atrialId: a.id, source: a.source || 'auto' });
            B.seg(['A', a.tMs, 1], ['A', a.tMs, 0], { atrialId: a.id, role: 'atrium-edge' });
            continue;
        }
        sinusEntry(B, a, { focus: atFocus, snT: snOf ? snOf.get(a.id) ?? null : null });
        const tIn = a.tMs;                      // the atrial tier is instantaneous: the AV band starts at P onset (PH)
        if (truncated.has(a.id)) {
            B.seg([T.av, tIn, 0], [T.av, Math.min(input.durationMs, tIn + P.AHmin), 0.4], { terminal: 'open', atrialId: a.id, role: 'av-open' });
        } else if (beatOfA.has(a.id) && overAccessoryPathway(bById.get(beatOfA.get(a.id)))) {
            // drawn with its beat, below: over the pathway, and the nodal wave beside it
        } else if (beatOfA.has(a.id)) {
            const b = bById.get(beatOfA.get(a.id));
            const AH = ahOf.get(a.id);
            const J = junctionTimes(B, b.qrsOnMs, b.params);
            // Straight, always: the slope across the AV tier IS the AH, so a Wenckebach run shows itself as
            // lines growing longer and shallower beat by beat. A bow sized from the AH (until 1.31) grew into a
            // half-circle on a long AH and read as a wave waiting at the bottom of the node.
            avConduct(B, tIn, J.tAvOut, { style: AH < P.AHmin ? 'dashed' : 'solid', atrialId: a.id, beatId: b.id });
            // the same P down the slow pathway: wavy (decremental), to its own QRS
            for (const [sId, sA] of slowOf) if (sA === a.id) avConduct(B, tIn, junctionTimes(B, bById.get(sId).qrsOnMs, bById.get(sId).params).tAvOut,
                { style: 'wavy', atrialId: a.id, beatId: sId, role: 'av-slow' });
        } else if (a.blockedAt === 'AV') {
            avBlock(B, tIn, null, { atrialId: a.id });
        } else if (a.blockedAt === 'intraHis') {
            intraHisBlock(B, a, tIn, tIn + P.PA + (AHs.length ? median(AHs) : 2 * P.AHmin));
        } else if (a.blockedAt && AHs.length) {
            // Below the node, where the reader says it stopped: cross with the AH of the conducted beats.
            infraHisBlock(B, a, tIn, tIn + P.PA + median(AHs));
        } else if (a.blockedAt) {
            avBlock(B, tIn, null, { atrialId: a.id });
        } else if (pattern.mobitz2.has(a.id)) {
            // Constant AH, then a drop: the block is infranodal. Cross the AV
            // node normally and die in the His–Purkinje tier (or at the very
            // bottom of the AV junction when His is not drawn).
            const tH = tIn + P.PA + pattern.mobitz2.get(a.id);
            if (T.hasHis) {
                avConduct(B, tIn, tH, { atrialId: a.id });
                B.link(tH, T.av, 1, 'His', 0, { atrialId: a.id });
                B.seg(['His', tH, 0], ['His', tH + P.HV * 0.5, 0.5], { terminal: 'block', atrialId: a.id, role: 'his-block' });
            } else {
                B.seg([T.av, tIn, 0], [T.av, tH, 0.95], { terminal: 'block', atrialId: a.id, role: 'av-block-low' });
            }
        } else if (P.blockBelowHis >= 0.5 && AHs.length) {
            // block placed below the His (2:1 or any drop the user attributes to the His–Purkinje system): the P
            // crosses the node with the AH of the conducted beats, the His is recorded, the ventricle is not reached
            infraHisBlock(B, a, tIn, tIn + P.PA + median(AHs));
        } else {
            avBlock(B, tIn, null, { atrialId: a.id });
        }
    }

    const aOf = new Map(atrial.map(a => [a.id, a]));
    const overAp = [], nodeFirst = [];
    for (const b of beats) {
        if (pairs.has(b.id) && overAccessoryPathway(b)) {
            const r = preExcitedBeat(B, aOf.get(pairs.get(b.id)), b, { atrialId: pairs.get(b.id) });
            (r.fused ? overAp : nodeFirst).push(r);
            continue;
        }
        if (pairs.has(b.id)) {
            hisAndV(B, b);
            if (b.origin === 'fusion') {
                // the ventricular focus fires while the conducted wavefront is already inside the ventricle:
                // its asterisk sits at the moment it fired (focusDelayMs after QRS onset, from the marks)
                const tF = b.qrsOnMs + (b.focusDelayMs ?? 0);
                B.ev('V', tF, 0.5, { style: 'asterisk', role: 'focus-ventricular', beatId: b.id });
                B.seg(['V', tF, 0.5], ['V', tF, 1], { beatId: b.id, role: 'ventricle-fusion' });
            }
            continue;
        }
        if (off.has(b.id)) { offstripBeat(B, b, prOff); continue; }
        // conducted from the atria, as the reader says, with no P on the tracing at a PR that fits: inferred at the strip's PR
        if (!vt && isAtrialOrigin(b)) { inferredAtrialBeat(B, b, prOff); continue; }
        const retroTo = retroOf.has(b.id) ? retroOf.get(b.id).tMs : null;
        if (vt ? ectopic(b) : isEctopicLike(b, P)) ventricularFocus(B, b, retroTo);
        else junctionalFocus(B, b, retroTo);
    }

    B.L.intervals = measureIntervals(beats, atrial, pairs, P);
    for (const iv of B.L.intervals) if (slowOf.has(iv.beatId)) iv.flags.push('dual-slow');
    for (const iv of B.L.intervals) {
        if (retroOf.has(iv.beatId)) iv.VAms = r1(Math.max(0, retroOf.get(iv.beatId).tMs - bById.get(iv.beatId).qrsOnMs));
        // the PR of a pre-excited beat is the P-to-delta interval over the pathway: no AH can be read from it
        if (pairs.has(iv.beatId) && overAccessoryPathway(bById.get(iv.beatId))) iv.AHms = null;
    }

    if (vt) { vtNotes(B, beats, atrial, pairs, ectopic); preExcitedNotes(B, overAp, nodeFirst); return; }
    if (atFocus) {
        B.note('Atrial tachycardia: every atrial activation starts de novo at the focus (asterisk); no line returns from the ventricle to the atrium — a focus, not a circuit.');
    }
    preExcitedNotes(B, overAp, nodeFirst);
    offstripNote(B, off);

    const edgeIv = B.L.intervals.findIndex(i => i.flags.includes('p-at-strip-start'));
    if (edgeIv >= 0) B.note(`Beat ${edgeIv + 1}: its P is marked at the very start of the strip — the P may have begun before the recording; PR not measured.`, 'info', 'p-at-strip-start');
    // Notes — what the drawing is claiming, in words.
    dualNote(B, slowOf);
    const PRs = B.L.intervals.filter(i => !i.flags.includes('dual-slow')).map(i => i.PRms).filter(x => x != null);
    if (PRs.length && Math.min(...PRs) > 200) {
        // the delay every conducted P carries is the SHORTEST PR (after a pause it recovers to it); the longest is the
        // end of a Wenckebach progression, or the spread of the rhythm, not the first-degree delay
        const lo = Math.round(Math.min(...PRs)), hi = Math.round(Math.max(...PRs));
        B.note(pattern.wenckebach
            ? `1st-degree AV delay under the Wenckebach: baseline PR ${lo} ms (the PR after each pause), lengthening to ${hi} ms before the blocked P — delay drawn in the AV node (AH).`
            : `1st-degree AV delay: PR ${lo === hi ? `${lo}` : `${lo}–${hi}`} ms — delay drawn in the AV node (AH).`);
    } else if (PRs.length && Math.max(...PRs) > 200 && pattern.wenckebach) {
        B.note(`Baseline PR ${Math.round(Math.min(...PRs))} ms, lengthening to ${Math.round(Math.max(...PRs))} ms before the blocked P.`);
    } else if (PRs.length && Math.max(...PRs) > 200) {
        const long = PRs.filter(x => x > 200).length;
        B.note(`${long} of ${PRs.length} PR interval(s) over 200 ms (up to ${Math.round(Math.max(...PRs))} ms) — delay drawn in the AV node (AH).`);
    }
    const shortPR = B.L.intervals.filter(i => i.AHms != null && i.AHms < P.AHmin && !i.flags.includes('dual-slow'));
    if (shortPR.length) B.note(`${shortPR.length} beat(s) with PR shorter than PA + HV + AHmin (${P.PA + P.HV + P.AHmin} ms): pre-excitation or a junctional rhythm? AV segment drawn dashed.`, 'caution', 'pr-short');
    if (pattern.twoToOne) B.note('2:1 AV conduction — the level of block (nodal vs infranodal) cannot be told from the surface ECG; drawn at the AV node.', 'info', 'two-to-one-level');
    if (pattern.wenckebach) {
        const nB = pattern.wenckebach + (pattern.shortEdge || 0);
        const parts = [];
        if (pattern.cycles.length) parts.push(`${pattern.cycles.length === 1 ? 'cycle' : 'cycles'} ${pattern.cycles.join(', ')}`);
        if (pattern.edgeCycles) parts.push(`${pattern.edgeCycles === 1 ? 'one cycle' : `${pattern.edgeCycles} cycles`} cut by the start of the strip`);
        B.note(`Wenckebach (Mobitz I): ${nB} blocked P, each after a progressive PR prolongation${parts.length ? ` — ${parts.join('; ')}` : ''}. Block drawn in the AV node.`);
    }
    if (pattern.pac) B.note(`${pattern.pac} premature P without a QRS — non-conducted PAC (blocked in the AV node), not AV block.`);
    const m2Auto = [...pattern.mobitz2.keys()].filter(id => !atrial.find(a => a.id === id)?.blockedAt).length;
    if (m2Auto) B.note(`Blocked P after a constant AH (${m2Auto}×) — Mobitz II pattern, block drawn ${T.hasHis ? 'in the His (infranodal)' : 'at the bottom of the AV junction'}.`);
    if (given) B.note(`The sinus node is drawn as marked: ${given.snOf.size} discharge(s) that left the node, ${given.blocked.length} that did not (SN tier); the surface ECG shows only the P waves.`, 'info', 'sa-block');
    else if (sa) B.note(`Sinoatrial exit block, type ${sa.kind === 2 ? 'II' : 'I'} as drawn: ${sa.why}. ${sa.blocked.length} sinus discharge(s) did not leave the node (SN tier); the surface ECG shows only the missing P.`, sa.kind ? 'info' : 'caution', 'sa-block');
    else if (clockBlocked) B.note(`Sinoatrial exit block with a fixed ratio as drawn: the node fires every ${P.snCycleMs} ms and ${B.L.saBlock.fixedRatio ? `1 in ${B.L.saBlock.fixedRatio}` : 'only some'} of its discharges leave it — on the surface the same ECG as a sinus bradycardia at that rate; only the ladder differs.`, 'info', 'sa-block');
    else if ((P.saBlock >= 1 || P.snCycleMs != null || (input.sn && input.sn.length)) && !T.hasSN) B.note('SA exit block is drawn on the SN tier: add it.', 'caution', 'tier-missing');
    const byHand = pattern.byHand || [];
    const nOther = pattern.nGuessed ?? (pattern.blocked - pattern.explained);
    if (byHand.length) {
        const LV = { AV: 'in the AV node', intraHis: 'in the His', His: 'below the His' };
        const where = Object.entries(LV).map(([k, w]) => [byHand.filter(x => x === k).length, w]).filter(([n]) => n).map(([n, w]) => `${n} ${w}`);
        B.note(`${byHand.length} blocked P drawn where you stopped ${byHand.length === 1 ? 'it' : 'them'}: ${where.join(', ')}.`, 'info', 'p-blocked-by-hand');
    }
    if (nOther > 0) B.note(`${nOther} P wave(s) without a QRS in the PR window — drawn as blocked in the AV node.`, 'caution', 'p-blocked');
    const unpaired = beats.filter(b => !pairs.has(b.id) && !off.has(b.id) && !isAtrialOrigin(b));
    const nJ = unpaired.filter(b => !isEctopicLike(b, P) && !focusOf(b)).length;
    const nV = unpaired.filter(b => isEctopicLike(b, P)).length;
    if (nJ) B.note(`${nJ} narrow QRS without a conducting P — drawn as junctional (${T.hasHis ? 'His-tier' : 'AV-junction'} focus). Mark the P or change the mechanism if that is wrong.`, 'caution', 'unpaired-narrow');
    if (nV) B.note(`${nV} wide / ectopic QRS — drawn as ventricular focus${P.ectopicVA != null ? ` with retrograde VA ${P.ectopicVA} ms` : ' with concealed retrograde conduction'}.`);
}

/** VT: what the drawing claims — the ventricular rate, the dissociated atria, the captures. */
function vtNotes(B, beats, atrial, pairs, ectopic) {
    const wide = beats.filter(ectopic);
    const rr = [];
    for (let i = 1; i < beats.length; i++) if (ectopic(beats[i]) && ectopic(beats[i - 1])) rr.push(beats[i].qrsOnMs - beats[i - 1].qrsOnMs);
    const vr = median(rr);
    const pp = [];
    for (let i = 1; i < atrial.length; i++) pp.push(atrial[i].tMs - atrial[i - 1].tMs);
    const ar = median(pp);
    const captures = beats.filter(b => pairs.has(b.id) && !ectopic(b)).length;
    // the same drawing names itself by its rate: tachycardia > 100 /min, accelerated idioventricular 50–100, escape below
    const vRate = vr ? Math.round(60000 / vr) : null;
    const vName = vRate == null || vRate > 100 ? 'Ventricular tachycardia' : vRate >= 50 ? 'Accelerated idioventricular rhythm' : 'Ventricular escape rhythm';
    B.note(`${vName}: ${wide.length} wide beat(s)${vr ? ` at ${vRate} /min` : ''}, each drawn from a ventricular focus with concealed retrograde conduction into the AV node.`);
    if (atrial.length >= 2) B.note(`AV dissociation: P waves at ${ar ? Math.round(60000 / ar) : '—'} /min march through independently; those that meet the refractory node are blocked there.`);
    else B.note('Automatic P markers are ignored in VT: mark the dissociated P waves (+ P onset, then “Repeat every … ms”) to draw the AV dissociation.', 'info', 'vt-auto-p-ignored');
    const narrowUnpaired = beats.filter(b => !ectopic(b) && !pairs.has(b.id)).length;
    if (narrowUnpaired) B.note(`${narrowUnpaired} narrower beat(s) without a conducting P — capture or fusion? Mark the P that captured it.`, 'caution', 'capture-or-fusion');
    const fusions = beats.filter(b => pairs.has(b.id) && b.origin === 'fusion').length;
    const caps = captures - fusions;
    if (caps > 0) B.note(`${caps} capture beat(s): a sinus P conducted to a narrow QRS — proof of AV dissociation.`);
    if (fusions) B.note(`${fusions} fusion beat(s): a conducted sinus wavefront and the ventricular one converge on the same QRS (intermediate morphology).`);
}

/**
 * Per blocked P: a premature P (blocked PAC), a Wenckebach cycle, a Mobitz II
 * drop, or part of 2:1?
 *  - Premature: the P–P before it is < 80 % of the median P–P. Checked first —
 *    a PAC in the T wave is the commonest blocked P and is none of the others.
 *  - Wenckebach: AH rises monotonically (±5 ms) over ≥ 2 conducted P, by
 *    ≥ 30 ms in total, and the next conducted AH is ≥ 20 ms shorter. Beat-to-
 *    beat PR jitter in sinus rhythm must not read as decremental conduction.
 *  - Mobitz II: constant AH (spread ≤ 15 ms) before, and after if there is one.
 * Blocked P within 500 ms of an ectopic QRS are left alone — concealed
 * retrograde conduction explains them.
 */
function classifyConduction(atrial, beatOfA, ahOf, claimedRetro, ectopicOnsets) {
    const seq = atrial.filter(a => !claimedRetro.has(a.id))
        .map(a => ({ a, cond: beatOfA.has(a.id), ah: ahOf.get(a.id) }));
    const mobitz2 = new Map();
    const wenckeRun = new Set();
    let wenckebach = 0, pac = 0, explained = 0;
    const cycles = [];          // N:(N−1) of each complete Wenckebach cycle (a blocked P before its first conducted P)
    const edge = [];            // a blocked P whose conducted run starts at the strip's start: a cycle cut by the strip
    const blockedIdx = [];
    const expl = new Set();   // the blocked P a pattern accounts for
    seq.forEach((s, i) => { if (!s.cond) blockedIdx.push(i); });
    const blocked = blockedIdx.length;
    let maxRunBlocked = 0;
    for (let i = 0, run = 0; i < seq.length; i++) { run = seq[i].cond ? 0 : run + 1; maxRunBlocked = Math.max(maxRunBlocked, run); }
    const pp = [];
    for (let i = 1; i < seq.length; i++) pp.push(seq[i].a.tMs - seq[i - 1].a.tMs);
    const medPP = median(pp);
    const premature = (i) => i > 0 && medPP && (seq[i].a.tMs - seq[i - 1].a.tMs) < 0.8 * medPP;

    // 2:1: at least 2 blocked P, every one between two conducted P, regularly
    // spaced (C B C B C …) and none of them premature.
    const twoToOne = blockedIdx.length >= 2 && blockedIdx.every((i, k) =>
        i > 0 && seq[i - 1].cond && (i + 1 >= seq.length || seq[i + 1].cond) &&
        (k === 0 || i - blockedIdx[k - 1] === 2) && !premature(i));
    if (twoToOne) return { mobitz2, wenckeRun, wenckebach: 0, pac: 0, twoToOne: true, blocked, explained: blocked, maxRunBlocked, cycles, edgeCycles: 0 };

    for (const i of blockedIdx) {
        const t = seq[i].a.tMs;
        if (ectopicOnsets.some(q => t >= q - 50 && t - q <= 500)) { explained++; expl.add(t); continue; }
        if (premature(i)) { pac++; explained++; expl.add(t); continue; }
        const run = [], runIds = [];
        let j = i - 1;
        for (; j >= 0 && seq[j].cond; j--) { run.unshift(seq[j].ah); runIds.unshift(seq[j].a.id); }
        const fromStart = j < 0;
        if (run.length < 2) { if (fromStart && run.length) edge.push(i); continue; }
        const after = seq[i + 1]?.cond ? seq[i + 1].ah : null;
        // longest monotonic tail ending at the block
        let k = run.length - 1;
        while (k > 0 && run[k] - run[k - 1] >= -5) k--;
        const tail = run.slice(k), tailIds = runIds.slice(k);
        const rise = tail[tail.length - 1] - tail[0];
        if (tail.length >= 2 && rise >= 30 && (after == null || after <= tail[tail.length - 1] - 20)) {
            wenckebach++; explained++; expl.add(t); tailIds.forEach(id => wenckeRun.add(id));
            if (!fromStart) cycles.push(`${run.length + 1}:${run.length}`);
            else edge.push(-1);   // counted, its ratio unknown: the cycle began before the strip
            continue;
        }
        const spread = Math.max(...run) - Math.min(...run);
        if (spread <= 15 && (after == null || Math.abs(after - median(run)) <= 15)) {
            mobitz2.set(seq[i].a.id, median(run));
            explained++; expl.add(t);
        }
    }
    // a block after a run too short to show the progression, at the strip's start, in a strip of Wenckebach cycles:
    // the same block, its cycle cut by the start of the strip
    const shortEdge = edge.filter(i => i >= 0);
    const edgeCycles = wenckebach ? edge.length : 0;
    if (wenckebach) explained += shortEdge.length;
    // the blocked P no pattern accounts for: one the reader stopped by hand says where it stopped, the rest are guesses
    if (wenckebach) shortEdge.forEach(i => expl.add(seq[i].a.tMs));
    const unexplained = blockedIdx.map(i => seq[i].a).filter(a => !expl.has(a.tMs));
    return { mobitz2, wenckeRun, wenckebach, pac, twoToOne: false, blocked, explained, maxRunBlocked, cycles, edgeCycles, shortEdge: wenckebach ? shortEdge.length : 0,
             byHand: blockedIdx.map(i => seq[i].a).filter(a => a.blockedAt).map(a => a.blockedAt),
             nGuessed: unexplained.filter(a => !a.blockedAt).length };
}

/** A P that crosses the node and the His (H recorded at tH) and dies just below it; without a His tier, low in the node. */
function infraHisBlock(B, a, tIn, tH) {
    const { T } = B;
    if (T.hasHis) {
        avConduct(B, tIn, tH, { atrialId: a.id });
        B.link(tH, T.av, 1, 'His', 0, { atrialId: a.id });
        B.seg(['His', tH, 0], ['His', tH + 15, 1], { atrialId: a.id, role: 'his' });
        if (T.hasBB) {
            // with the bundle tiers drawn, below the His means both branches: the wave stops in each (in a RBBB the
            // left bundle is the one that failed — the right one never conducted)
            const o = { atrialId: a.id };
            B.link(tH + 15, 'His', 1, 'LBB', 0, o);
            B.seg(['RBB', tH + 15, 0], ['RBB', tH + 35, 0.4], { ...o, terminal: 'block', role: 'his-block' });
            B.seg(['LBB', tH + 15, 0], ['LBB', tH + 35, 0.4], { ...o, terminal: 'block', role: 'his-block' });
        } else B.seg(['V', tH + 15, 0], ['V', tH + 30, 0.18], { terminal: 'block', atrialId: a.id, role: 'his-block' });
    } else B.seg([T.av, tIn, 0], [T.av, tH, 0.95], { terminal: 'block', atrialId: a.id, role: 'av-block-low' });
}

/** Intra-Hisian block: the P crosses the node and dies inside the His bundle (as the Mobitz II reading draws it). */
function intraHisBlock(B, a, tIn, tH) {
    const { T, P } = B;
    if (T.hasHis) {
        avConduct(B, tIn, tH, { atrialId: a.id });
        B.link(tH, T.av, 1, 'His', 0, { atrialId: a.id });
        B.seg(['His', tH, 0], ['His', tH + P.HV * 0.5, 0.5], { terminal: 'block', atrialId: a.id, role: 'his-block' });
    } else B.seg([T.av, tIn, 0], [T.av, tH, 0.95], { terminal: 'block', atrialId: a.id, role: 'av-block-low' });
}

/** Complete AV block: nothing pairs; every P blocks, every QRS is an escape. */
function buildAvb3(B, input) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ);
    const atrial = input.atrial.slice().sort(byT);
    const infra = P.blockBelowHis >= 0.5;
    for (const a of atrial) {
        sinusEntry(B, a);
        const tIn = a.tMs;
        if (!infra) { avBlock(B, tIn, null, { atrialId: a.id }); continue; }
        // infra-Hisian block: the node conducts, the wave dies below the His
        infraHisBlock(B, a, tIn, tIn + P.PA + 2 * P.AHmin);
    }
    let nJ = 0, nV = 0;
    for (const b of beats) {
        if (isEctopicLike(b, P)) { ventricularFocus(B, b, null, { retro: false }); nV++; }
        else { junctionalFocus(B, b, null, { retro: false }); nJ++; }
    }
    B.L.intervals = measureIntervals(beats, atrial, new Map(), P);
    const pp = [];
    for (let i = 1; i < atrial.length; i++) pp.push(atrial[i].tMs - atrial[i - 1].tMs);
    const { med: rr } = rrStats(beats);
    const aRate = median(pp), vRate = rr;
    B.note(`AV dissociation: atrial ${aRate ? Math.round(60000 / aRate) : '—'} /min, ventricular ${vRate ? Math.round(60000 / vRate) : '—'} /min; block drawn ${infra ? 'below the His' : 'in the AV node'}.`);
    // read off the width unless the reader gave a focus, and then the width is not what decided it
    const given = beats.some(focusOf);
    if (nJ) B.note(`${nJ} ${given ? '' : 'narrow '}escape beat(s) drawn as junctional (${T.hasHis ? 'His-tier' : 'AV-junction'} focus).`);
    if (nV) B.note(`${nV} ${given ? '' : 'wide '}escape beat(s) drawn as ventricular focus.`);
    if (!atrial.length) B.note('No P waves marked — add them (Add P, then "Repeat every … ms") to show the dissociated atrial rhythm.', 'caution', 'no-p');
}

/** First beat of an SVT: where does the antegrade limb come from? */
function initiatingEntry(B, b0, atrial) {
    const { P } = B;
    const cand = atrial.filter(a => b0.qrsOnMs - a.tMs >= P.PRmin && b0.qrsOnMs - a.tMs <= P.PRmax)
        .sort(byT).pop();
    if (!cand) return null;
    B.ev('A', cand.tMs, 0, { role: 'p', atrialId: cand.id, source: cand.source || 'auto' });
    B.seg(['A', cand.tMs, 0], ['A', cand.tMs, 1], { atrialId: cand.id, role: 'atrium' });
    return cand.tMs;
}

/**
 * AVNRT: the circuit lives INSIDE the AV node — the atria and ventricles are
 * bystanders. Antegrade limb down to the lower turnaround (where the wave
 * leaves the node), retrograde limb back up, reaching the top of the node at
 * QRS onset + VA (= retrograde P onset). The longer limb is the slow pathway
 * (wavy): typical = slow antegrade / fast retrograde; a long VA flips it.
 * With the AV fast / AV slow tiers each limb lives in its own band.
 */
/**
 * The VA of one beat of a re-entry: the strip's VA, unless the reader moved this beat's retrograde P (a 'user' mark
 * named retroP for this beat by the atrial anchoring, anchor.js) — then that P is where the wave reached the atrium.
 */
function beatVA(b, atrial, VA) {
    const a = (atrial || []).find(x => x && x.role === 'retroP' && x.source === 'user' && x.beatId === b.id);
    return a ? a.tMs - b.qrsOnMs : VA;
}

function buildAvnrt(B, input) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ);
    const VA = Math.max(P.VA, 10 - P.HV);
    if (!beats.length) return;
    const { med: rr } = rrStats(beats);
    const tops = beats.map(b => b.qrsOnMs + beatVA(b, input.atrial, VA));   // retro P onsets (a P you moved: yours)
    const lows = beats.map(b => junctionTimes(B, b.qrsOnMs, b.params).tAvOut);
    const antegrade = beats.map((b, i) => lows[i] - (i > 0 ? tops[i - 1] : NaN));
    const medAnte = median(antegrade.filter(Number.isFinite)) ?? (rr ? rr - VA - P.HV : 250);

    let ntBad = 0;
    beats.forEach((b, i) => {
        const tLow = lows[i];
        let tStart, initiated = false;
        if (i > 0) tStart = tops[i - 1];
        else {
            const e = initiatingEntry(B, b, input.atrial);
            initiated = e != null;
            tStart = e ?? tLow - medAnte;
        }
        const dAnte = tLow - tStart, dRetro = tops[i] - tLow;
        if (dAnte <= 0) ntBad++;
        const slowAnte = dAnte >= dRetro;
        if (!T.dual) {
            B.seg(['AV', tStart, 0], ['AV', tLow, 1],
                  { style: slowAnte ? 'wavy' : 'solid', label: slowAnte ? 'slow' : 'fast', beatId: b.id, role: 'av' });
            hisAndV(B, b);
            B.seg(['AV', tLow, 1], ['AV', tops[i], 0],
                  { style: slowAnte ? 'solid' : 'wavy', label: slowAnte ? 'fast' : 'slow', arrow: 'end', beatId: b.id, role: 'av-retro' });
        } else if (slowAnte) {
            // typical: the fast pathway is refractory to the initiating PAC → down the slow one, up the fast one
            if (initiated) blockStub(B, 'AVf', tStart, { beatId: b.id, role: 'avf-block' });
            B.link(tStart, 'AVf', 0, 'AVs', 0, { beatId: b.id });
            B.seg(['AVs', tStart, 0], ['AVs', tLow, 1], { style: 'wavy', beatId: b.id, role: 'av' });
            hisAndV(B, b, { from: 'AVs' });
            B.link(tLow, 'AVs', 1, 'AVf', 1, { beatId: b.id });
            B.seg(['AVf', tLow, 1], ['AVf', tops[i], 0], { arrow: 'end', beatId: b.id, role: 'av-retro' });
        } else {
            // atypical: down the fast pathway, up the slow one
            B.seg(['AVf', tStart, 0], ['AVf', tLow, 1], { beatId: b.id, role: 'av' });
            hisAndV(B, b, { from: 'AVf' });
            B.seg(['AVs', tLow, 1], ['AVs', tops[i], 0], { style: 'wavy', arrow: 'end', beatId: b.id, role: 'av-retro' });
            B.link(tops[i], 'AVs', 0, 'A', 1, { beatId: b.id });
        }
        atrialRetro(B, tops[i], { beatId: b.id });
    });

    B.L.intervals = measureIntervals(beats, [], new Map(), P).map(iv => ({ ...iv, VAms: VA }));
    const atypical = rr && VA > rr / 2;
    if (atypical) B.note(`VA ${VA} ms > RR/2 (${Math.round(rr / 2)} ms): long RP — atypical (fast–slow) AVNRT; slow limb drawn retrograde.`);
    else if (VA <= 90) B.note(`VA ${VA} ms ≤ 90 ms: typical (slow–fast) AVNRT — retrograde P inside or just after the QRS.`);
    else B.note(`VA ${VA} ms: slow–slow or atypical AVNRT, or AVRT — consider the accessory-pathway mechanism.`, 'caution', 'va-ambiguous');
    if (ntBad) B.note(`${ntBad} beat(s) where VA leaves no time for antegrade conduction before the next QRS — VA too long for this cycle length.`, 'warning', 'va-too-long');
}

/**
 * Orthodromic AVRT: down the AV node and His, up an accessory pathway, from
 * the ventricular end (QRS onset + apVdelay) to the atrial end (QRS onset + VA).
 */
function buildAvrt(B, input, { pjrt = false } = {}) {
    const { P } = B;
    const beats = input.beats.slice().sort(byQ);
    if (!beats.length) return;
    const VA = P.VA;
    const { med: rr } = rrStats(beats);
    const tA = beats.map(b => b.qrsOnMs + Math.max(beatVA(b, input.atrial, VA), P.apVdelay + 10));
    const lows = beats.map(b => junctionTimes(B, b.qrsOnMs, b.params).tAvOut);
    const ah = beats.map((b, i) => i > 0 ? lows[i] - (tA[i - 1] + P.apToAV) : NaN);
    const medAH = median(ah.filter(Number.isFinite)) ?? 150;
    const longRP = pjrt || (rr && VA > rr / 2);

    beats.forEach((b, i) => {
        const tLow = lows[i];
        // the atrial tier is instantaneous: the anterograde limb leaves the point where the pathway reached the
        // atrium (the conduction from the atrium to the node is part of the AV band, as in a sinus beat)
        const tIn = i > 0 ? tA[i - 1] : (initiatingEntry(B, b, input.atrial) ?? tLow - medAH);
        avConduct(B, tIn, tLow, { beatId: b.id });
        hisAndV(B, b);
        apRetro(B, b, tA[i], { longRP });
        atrialRetro(B, tA[i], { beatId: b.id });
    });
    B.L.intervals = measureIntervals(beats, [], new Map(), P).map(iv => ({ ...iv, VAms: VA }));
    const rpLong = rr && VA > rr / 2;
    if (VA < 50) B.note(`VA ${VA} ms < 50 ms: too short for orthodromic AVRT (the ventricle and the pathway must be activated first; the shortest VA recorded in AVRT is 50 ms) — typical AVNRT is more likely.`, 'warning', 'va-too-short-for-ap');
    else if (VA < 70) B.note(`VA ${VA} ms < 70 ms: short for orthodromic AVRT — recorded in children and with left-sided pathways, but typical AVNRT is more likely.`, 'caution', 'va-short-for-ap');
    else if (pjrt) B.note(`PJRT, VA ${VA} ms: antegrade AV node → His → V, retrograde over a slowly conducting, decremental accessory pathway (drawn wavy).`);
    else B.note(`Orthodromic AVRT, VA ${VA} ms: antegrade AV node → His → V, retrograde over the accessory pathway (AP).`);
    if (pjrt && rr && !rpLong) B.note(`PJRT has a long RP; here VA ${VA} ms ≤ RR/2 (${Math.round(rr / 2)} ms).`, 'caution', 'pjrt-short-rp');
    if (!pjrt && rpLong) B.note(`Long RP (VA ${VA} ms > RR/2): a fast accessory pathway returns early — a long-RP orthodromic tachycardia is PJRT (choose that reading).`, 'warning', 'long-rp-not-avrt');
}

/** Atrial fibrillation: schematic f waves; one conducts per QRS, the rest are concealed. */
function buildAfib(B, input, { preExcited = false } = {}) {
    const { P } = B;
    // pre-excited AF: a wide QRS is a ventricle reached over the pathway (fast, not decremental — the f wave
    // that reaches it is the latest one apAnteMs before the delta wave), a narrow one over the node
    // A beat the reader set over the pathway is drawn over it in any AF; one given a bundle-branch block went over the node.
    const overAp = (b) => overAccessoryPathway(b) || (preExcited && b.quality !== 'pvc' && !focusOf(b) && (b.preExcited ?? (isWide(b, P) && !b.conduction)));
    const beats = input.beats.slice().sort(byQ);
    if (!beats.length) return;
    const rnd = lcg(1234);
    const tEnd = input.durationMs ?? (beats[beats.length - 1].qrsOffMs + 300);
    const t0 = Math.max(0, beats[0].qrsOnMs - 1000);
    const f = [];
    for (let t = t0 + rnd() * P.fibMeanMs; t < tEnd; t += P.fibMeanMs * (0.7 + 0.6 * rnd())) f.push(r1(t));

    const used = new Map();              // f index → beat
    let last = -1;
    for (const b of beats) {
        // a beat the reader gave a focus arose there, not from an f wave (no marked P conducts in AF, so `noConductedP` says nothing here)
        if (focusOf(b) || isOffstrip(b) || (!overAp(b) && isEctopicLike(b, P))) continue;
        const J = junctionTimes(B, b.qrsOnMs, b.params);
        const latest = overAp(b) ? b.qrsOnMs - P.apAnteMs : J.tAvOut - P.AHmin - P.PA;
        let k = -1;
        for (let i = f.length - 1; i > last; i--) if (f[i] <= latest) { k = i; break; }
        if (k < 0) continue;
        used.set(k, b); last = k;
    }
    const conducted = new Set([...used.values()].map(b => b.id));
    // the first beat(s) whose f wave fell before the strip began
    const off = offstripBeats(B, beats, (b) => conducted.has(b.id) || overAp(b), input.offstripOk);
    f.forEach((t, i) => {
        B.ev('A', t, 0, { style: 'none', role: 'f' });
        B.seg(['A', t, 0], ['A', t, 1], { role: 'atrium' });
        if (used.has(i) && overAp(used.get(i))) {
            const b = used.get(i);
            B.seg(['A', t, 1], ['V', b.qrsOnMs, 0], { label: 'AP', color: AP_COLOR, beatId: b.id, role: 'ap-ante' });
        } else if (used.has(i)) {
            const b = used.get(i);
            avConduct(B, t, junctionTimes(B, b.qrsOnMs, b.params).tAvOut, { beatId: b.id });
        } else {
            B.seg([B.T.av, t, 0], [B.T.av, t + 30, 0.15 + 0.45 * rnd()],
                  { style: 'dashed', terminal: 'block', role: 'av-concealed' });
        }
    });
    for (const b of beats) {
        if (conducted.has(b.id) && overAp(b)) vTier(B, b);
        else if (conducted.has(b.id)) hisAndV(B, b);
        else if (off.has(b.id)) offstripBeat(B, b, typicalPR(P), { wave: 'f' });
        else if (isAtrialOrigin(b)) inferredAtrialBeat(B, b, typicalPR(P), { wave: 'f' });
        else if (isEctopicLike(b, P)) ventricularFocus(B, b, null);
        else junctionalFocus(B, b, null);
    }
    offstripNote(B, off, 'f wave');
    B.L.intervals = measureIntervals(beats, [], new Map(), P);
    const { med } = rrStats(beats);
    if (preExcited) {
        const pre = beats.filter(b => conducted.has(b.id) && overAp(b));
        const rrPre = [];
        for (let i = 1; i < beats.length; i++) if (pre.includes(beats[i]) && pre.includes(beats[i - 1])) rrPre.push(beats[i].qrsOnMs - beats[i - 1].qrsOnMs);
        const sh = rrPre.length ? Math.min(...rrPre) : null;
        B.note(`Pre-excited atrial fibrillation: ${pre.length} of ${beats.length} QRS conducted over the accessory pathway (wide), the rest over the AV node (narrow); a QRS between the two is a fusion.`);
        if (sh != null) B.note(`Shortest RR between pre-excited beats ${sh} ms${sh <= 250 ? ' (≤ 250 ms: a pathway that can conduct atrial fibrillation this fast is the one at risk of ventricular fibrillation — shortest pre-excited RR 180 vs 240 ms in Klein 1979)' : ''}.`, sh <= 250 ? 'warning' : 'info', 'sperri');
        if (!pre.length) B.note('No QRS is wide (or marked pre-excited): every beat is drawn over the AV node.', 'caution', 'no-pre-excited-beat');
    }
    B.note(`Atrial fibrillation: f waves are SCHEMATIC (fixed seed, mean f–f ${P.fibMeanMs} ms) — only the pattern "one conducts, the rest are concealed in the AV node" is meaningful. Ventricular response ${med ? Math.round(60000 / med) : '—'} /min (median RR).`);
}

/** Which atrial marks are F waves the reader (or the rhythm detector) placed: the ones a flutter cycle is fitted to. */
export const isFlutterMark = (a) => !!a && (a.source === 'user' || a.source === 'engine');
/** An atrial mark placed on the flutter grid by arithmetic (not found on the tracing): regenerated, never fitted to. */
export const isInferredF = (a) => !!a && a.source === 'inferred' && a.role === 'F';

/**
 * The F waves of a flutter strip: the cycle and phase from the parameters, or fitted from the F onsets marked
 * (fitFlutter, ≥ 2 marks); F = null when neither gives them. Parameters saved as the fit (`fFitted`) yield to a
 * fit of the marks in hand, and stand in for it when the marks no longer define a cycle.
 * Each F carries the id of the atrial mark on its slot (a mark you placed, one the detector found on the grid, or
 * an inferred one materialised by materializeFlutter), so a QRS can name it as the wave that conducted it.
 */
export function flutterGrid(beats, atrial, P, durationMs) {
    // the F onsets you marked, and the ones the rhythm detector placed (source 'engine') until you remove them
    const marks = atrial.filter(isFlutterMark);
    let cyc, phase, fit = null;
    const fitted = P.fFitted ? fitFlutter(marks) : null;
    if (P.fWaveMs != null && !fitted) {
        cyc = Math.max(120, P.fWaveMs);
        phase = P.fPhaseMs ?? (marks[0] || atrial[0])?.tMs ?? null;
    } else {
        fit = fitted || fitFlutter(marks);
        if (fit) { cyc = fit.cycleMs; phase = (P.fFitted ? null : P.fPhaseMs) ?? fit.phaseMs; }
    }
    if (!cyc || phase == null) return { marks, fit, cyc: cyc ?? null, phase: phase ?? null, F: null };
    const tEnd = durationMs ?? ((beats.length ? beats[beats.length - 1].qrsOffMs : phase) + 300);
    const tStart = Math.max(0, (beats.length ? beats[0].qrsOnMs : phase) - 1000);
    let t = phase;
    while (t - cyc >= tStart) t -= cyc;
    const tol = FLUTTER_SLOT_REL * cyc;
    // the marks that can sit on a slot: yours and the detector's, the inferred F, and a found wave set on the grid (role F)
    const onGrid = atrial.filter(a => isFlutterMark(a) || a.role === 'F');
    const taken = new Set();
    const F = [];
    for (let k = 0; t < tEnd; t += cyc, k++) {
        const best = onGrid.filter(a => !taken.has(a.id) && Math.abs(a.tMs - t) <= tol)
            .sort((a, b) => (isFlutterMark(b) - isFlutterMark(a)) || (Math.abs(a.tMs - t) - Math.abs(b.tMs - t)))[0];
        if (best) taken.add(best.id);
        F.push(best ? { id: best.id, tMs: r1(t), source: best.source || 'auto', mark: true } : { id: 'F' + k, tMs: r1(t), source: 'derived' });
    }
    return { marks, fit, cyc, phase, F };
}
/** A mark within this share of the F–F cycle of a grid slot is that slot's F wave. */
const FLUTTER_SLOT_REL = 0.3;
const flutterWaves = flutterGrid;

/**
 * The flutter grid as atrial marks: every F wave of the fitted (or set) cycle becomes a mark, so it can be drawn,
 * selected, named as the wave that conducted a QRS and saved. Your F marks (and the detector's) stay as they are,
 * tagged role 'F'; a found 'P' that sits on a slot becomes that F wave (role 'F', still measured); every empty slot
 * gets an inferred F (source 'inferred', role 'F'), keeping the id of the inferred F that was there before so a QRS
 * paired with it stays paired. Found 'P' off the grid, and waves inferred halfway for 2:1, are dropped (in flutter
 * they are T waves or noise; the engine never drew them). Without a grid the inferred F are removed and nothing else changes.
 * @returns {{ atrial, cycleMs, phaseMs, fit, inferred: number }}
 */
export function materializeFlutter({ beats = [], atrial = [], params = null, durationMs = null } = {}) {
    const P = resolveParams(params);
    const B = beats.slice().sort(byQ);
    const prev = atrial.filter(isInferredF);
    const rest = atrial.filter(a => !isInferredF(a)).slice().sort(byT);
    const g = flutterGrid(B, rest, P, durationMs);
    if (!g.F) return { atrial: rest.map(a => ({ ...a })), cycleMs: null, phaseMs: null, fit: g.fit, inferred: 0 };
    const tol = FLUTTER_SLOT_REL * g.cyc;
    const onSlot = new Set(g.F.filter(f => f.mark).map(f => f.id));
    // (a wave inferred halfway for 2:1, role 'mid', gives way to the grid's own F)
    const kept = rest.filter(a => isFlutterMark(a) || onSlot.has(a.id)).map(a => ({ ...a, role: 'F' }));
    const used = new Set(kept.map(a => a.id));
    const ids = new Set(atrial.map(a => a.id));
    let seq = 0;
    const freshId = () => { let id; do id = `fi${seq++}`; while (ids.has(id)); ids.add(id); return id; };
    const inferred = [];
    for (const f of g.F) {
        if (f.mark) continue;
        if (f.tMs < 0 || (durationMs != null && f.tMs > durationMs)) continue;
        const old = prev.filter(a => !used.has(a.id) && Math.abs(a.tMs - f.tMs) <= tol).sort((a, b) => Math.abs(a.tMs - f.tMs) - Math.abs(b.tMs - f.tMs))[0];
        const id = old ? old.id : freshId();
        used.add(id);
        inferred.push({ ...(old || {}), id, tMs: Math.round(f.tMs), source: 'inferred', role: 'F' });
    }
    return { atrial: [...kept, ...inferred].sort(byT), cycleMs: r1(g.cyc), phaseMs: r1(g.phase), fit: g.fit, inferred: inferred.length };
}

/**
 * The atrial wave hidden halfway (2:1): when the atrial marks are one per QRS on a regular rhythm and the reading
 * says the atria beat twice per QRS (2:1 AV block, atrial tachycardia with 2:1 block), one inferred mark midway
 * between consecutive found ones — usually hidden in the QRS or the T. Inferred, never measured (source 'inferred',
 * role 'mid'); the ones already there are kept (and their ids), so a call is idempotent.
 * @returns {{ atrial, added: number }} added = 0 when the marks are not one per QRS on a regular rhythm
 */
export function inferMidwayAtrial({ beats = [], atrial = [], durationMs = null } = {}) {
    const B = beats.slice().sort(byQ);
    const prev = atrial.filter(a => a.source === 'inferred' && a.role === 'mid');
    const found = atrial.filter(a => !(a.source === 'inferred' && a.role === 'mid')).slice().sort(byT);
    const keep = { atrial: found.map(a => ({ ...a })), added: 0 };
    const rr = B.slice(1).map((b, i) => b.qrsOnMs - B[i].qrsOnMs);
    const rrMed = median(rr);
    if (B.length < 3 || !rrMed) return keep;
    const regular = rr.filter(x => Math.abs(x - rrMed) <= Math.max(0.12 * rrMed, 60)).length >= 0.8 * rr.length;
    // one wave per QRS cycle: as many found waves as QRS (± 1), their cycle about the RR
    const pp = found.slice(1).map((a, i) => a.tMs - found[i].tMs), ppMed = median(pp);
    const onePerQrs = found.length >= 2 && Math.abs(found.length - B.length) <= 1 && ppMed && Math.abs(ppMed - rrMed) <= 0.15 * rrMed;
    // not (or no longer) one wave per QRS on a regular rhythm: nothing inferred, and the ones inferred before go
    if (!regular || !onePerQrs) return { atrial: found.map(a => ({ ...a })), added: 0 };
    const half = ppMed / 2, tol = 0.2 * ppMed;
    const want = [];
    for (let i = 0; i < found.length; i++) {
        const t = i === 0 ? found[0].tMs - half : (found[i - 1].tMs + found[i].tMs) / 2;
        want.push(t);
    }
    want.push(found[found.length - 1].tMs + half);
    const ids = new Set(atrial.map(a => a.id)), used = new Set();
    let seq = 0;
    const freshId = () => { let id; do id = `mi${seq++}`; while (ids.has(id)); ids.add(id); return id; };
    const out = [];
    for (const t0 of want) {
        const t = Math.round(t0);
        if (t < 20 || (durationMs != null && t > durationMs - 20)) continue;
        if (found.some(a => Math.abs(a.tMs - t) <= tol)) continue;      // a wave was found there
        const old = prev.find(a => !used.has(a.id) && Math.abs(a.tMs - t) <= tol);
        const id = old ? old.id : freshId();
        used.add(id);
        out.push({ ...(old || {}), id, tMs: t, source: 'inferred', role: 'mid' });
    }
    return { atrial: [...found.map(a => ({ ...a })), ...out].sort(byT), added: out.length };
}

/**
 * The atrial waves a QRS can name as the one that conducted it (the editor's "From" list): every atrial mark before the
 * QRS onset within 1200 ms — in flutter the F waves of the grid, inferred ones included — newest last.
 * @returns [{ value: atrialId, label, tMs, inferred }]  label "F at X ms · FR Y" (flutter / an F mark) or "the P at X ms · PR Y"
 */
export function conductingChoices({ beat, atrial = [], mechanism = null } = {}) {
    if (!beat) return [];
    return atrial.filter(a => a.tMs < beat.qrsOnMs && beat.qrsOnMs - a.tMs <= 1200).slice().sort(byT).map(a => {
        const d = Math.round(beat.qrsOnMs - a.tMs), inf = a.source === 'inferred';
        const label = mechanism === 'flutter' || a.role === 'F' ? `F at ${Math.round(a.tMs)} ms · FR ${d}` : `the P at ${Math.round(a.tMs)} ms · PR ${d}`;
        return { value: a.id, label: label + (inf ? ' (inferred)' : ''), tMs: a.tMs, inferred: inf };
    });
}

/** The one-line note for an atrial wave inferred halfway through the cycle (2:1). */
export const MIDWAY_NOTE = 'onda atrial inferida no meio do ciclo (2:1): escondida no QRS/T';

/**
 * Atrial flutter: regular F waves. The cycle and phase come from the F-wave
 * onsets the user marked (fitFlutter, ≥ 2 marks) unless overridden in the
 * params; each QRS takes the latest F that can reach it through the node.
 */
function buildFlutter(B, input) {
    const { P } = B;
    const beats = input.beats.slice().sort(byQ);
    const atrial = input.atrial.slice().sort(byT);
    const { marks, fit, cyc, phase, F } = flutterWaves(beats, atrial, P, input.durationMs);
    B.L.flutter = { fit, marks: marks.length, cycleMs: cyc ?? null, phaseMs: phase ?? null };
    if (!F) {
        for (const b of beats) {
            if (isEctopicLike(b, P)) ventricularFocus(B, b, null, { retro: false });
            else if (focusOf(b) === 'junctional') junctionalFocus(B, b, null, { retro: false });
            else hisAndV(B, b);
        }
        B.L.intervals = measureIntervals(beats, [], new Map(), P);
        B.note(`Atrial flutter: mark the onset of at least two F waves (${marks.length} marked) — the cycle and every other F wave are then computed.`, 'caution', 'flutter-marks');
        return;
    }

    const { pairs } = pairAtrialToBeats(beats.filter(b => !isEctopicLike(b, P)), F, P,
        { minLeadMs: P.PA + P.HV + P.AHmin });
    const beatOfF = new Map([...pairs].map(([b, f]) => [f, b]));
    const bById = new Map(beats.map(b => [b.id, b]));
    for (const f of F) {
        // an F on a mark carries the mark's source: hollow where the tracing shows it, filled where the grid put it
        B.ev('A', f.tMs, 0, { role: 'F', atrialId: f.id, ...(f.mark ? { source: f.source } : {}) });
        B.seg(['A', f.tMs, 0], ['A', f.tMs, 1], { atrialId: f.id, role: 'atrium' });
        if (beatOfF.has(f.id)) {
            const b = bById.get(beatOfF.get(f.id));
            avConduct(B, f.tMs, junctionTimes(B, b.qrsOnMs, b.params).tAvOut, { atrialId: f.id, beatId: b.id });
        } else avBlock(B, f.tMs, 0.3, { atrialId: f.id });
    }
    const frOff = median([...pairs].map(([bId, fId]) => bById.get(bId).qrsOnMs - F.find(x => x.id === fId).tMs)) ?? typicalPR(P);
    const off = offstripBeats(B, beats, (b) => pairs.has(b.id), input.offstripOk);
    for (const b of beats) {
        if (pairs.has(b.id)) hisAndV(B, b);
        else if (off.has(b.id)) offstripBeat(B, b, frOff, { wave: 'F' });
        else if (isAtrialOrigin(b)) inferredAtrialBeat(B, b, frOff, { wave: 'F' });
        else if (isEctopicLike(b, P)) ventricularFocus(B, b, null);
        else junctionalFocus(B, b, null);
    }
    offstripNote(B, off, 'F wave');
    B.L.intervals = measureIntervals(beats, F, pairs, P);
    const { med } = rrStats(beats);
    const ratio = med ? Math.round(med / cyc) : null;
    const FR = median(B.L.intervals.map(i => i.PRms).filter(x => x != null));
    const src = fit ? `fitted from ${fit.n} marked F waves (max residual ${Math.round(fit.residualMs)} ms)` : 'set in the parameters';
    B.note(`Atrial flutter: F–F ${Math.round(cyc)} ms (${Math.round(60000 / cyc)} /min), ${src}${ratio ? `, ~${ratio}:1 conduction` : ''}${FR ? `, FR ≈ ${Math.round(FR)} ms` : ''}.`);
    if (cyc < 160 || cyc > 350) B.note(`F–F ${Math.round(cyc)} ms is outside the usual flutter range (160–350 ms) — check the marks (consecutive F waves are safest).`, 'warning', 'ff-range');
    // 2:1 with F waves the grid placed between the ones on the tracing: the hidden one sits in the QRS or the T
    if (ratio === 2 && F.some(f => f.source === 'inferred')) B.note(MIDWAY_NOTE, 'info', 'midway-atrial');
    if (fit && fit.residualMs > 25) B.note(`Your F marks deviate up to ${Math.round(fit.residualMs)} ms from a regular cycle — move them onto the F onsets.`, 'caution', 'ff-residual');
}


/**
 * Junctional tachycardia: a focus in the AV node (asterisk on the nodal tier)
 * fires each cycle; one line descends to His and ventricle, another ascends
 * to the atrium (retrograde P at QRS onset + VA). Nothing enters the mark and
 * nothing returns to it — a focus, not a circuit.
 */
function buildJt(B, input) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ);
    for (const b of beats) {
        const J = junctionTimes(B, b.qrsOnMs, b.params);
        const tOut = J.tAvOut, tF = tOut - P.jtNodeMs;
        const tier = T.avLow;
        // NH region / lower third of the nodal tier (Fable review; Issa, Miller & Zipes)
        B.ev(tier, tF, 0.7, { style: 'asterisk', role: 'focus-junctional', beatId: b.id });
        B.seg([tier, tF, 0.7], [tier, tOut, 1], { beatId: b.id, role: 'junction' });
        hisAndV(B, b, { from: tier });
        const tA = Math.max(b.qrsOnMs + beatVA(b, input.atrial, P.VA), tF + 15);
        if (T.dual) {
            B.link(tF, 'AVs', 0.7, 'AVf', 1, { beatId: b.id });
            B.seg(['AVf', tF, 1], ['AVf', tA, 0], { arrow: 'end', beatId: b.id, role: 'av-retro' });
        } else B.seg([tier, tF, 0.7], [tier, tA, 0], { arrow: 'end', beatId: b.id, role: 'av-retro' });
        atrialRetro(B, tA, { beatId: b.id });
    }
    B.L.intervals = measureIntervals(beats, [], new Map(), P).map(iv => ({ ...iv, VAms: P.VA }));
    const { med } = rrStats(beats);
    const jRate = med ? Math.round(60000 / med) : null;
    const jName = jRate == null || jRate > 100 ? 'Junctional tachycardia' : jRate > 60 ? 'Accelerated junctional rhythm' : 'Junctional escape rhythm';
    B.note(`${jName}: each cycle starts de novo at a focus in the AV node, conducting down to the ventricles and up to the atria (VA ${P.VA} ms). With 1:1 retrograde conduction the tracing is the same as a reentrant one — only the absence of closure differs.`);
}

/**
 * Antidromic AVRT: anterograde over the accessory pathway (labelled AP) into
 * the ventricle — pre-excited, wide QRS — and back
 * up the His-Purkinje system and AV node to the atrium (retrograde P at QRS + VA).
 */
function buildAvrtAnti(B, input) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ);
    if (!beats.length) return;
    const tA = beats.map(b => b.qrsOnMs + P.VA);
    beats.forEach((b, i) => {
        const q = b.qrsOnMs;
        // The atrial tier is instantaneous, so the pathway line leaves the atrium at the P onset that feeds it
        // (the retrograde P of the previous cycle) and reaches the delta wave: its extent is the P-to-delta
        // interval, i.e. atrial conduction to the pathway's insertion plus pathway conduction, which the
        // surface ECG cannot separate.
        let tAP;
        if (i > 0) tAP = tA[i - 1];
        else { const e = initiatingEntry(B, b, input.atrial); tAP = e ?? q - P.apAnteMs; }
        B.seg(['A', tAP, 1], ['V', q, 0], { label: 'AP', color: AP_COLOR, beatId: b.id, role: 'ap-ante' });
        vTier(B, b);
        const tH = q + P.vhMs;
        let tAV = tH;
        if (T.hasHis) {
            // the slow part of the circuit, drawn: ventricular activation reaches the His–Purkinje system
            // retrogradely and climbs to the His at QRS onset + vhMs — it leaves the V line from mid-band,
            // like the retrograde exit of a ventricular focus
            B.seg(['V', q, 0.5], ['V', tH, 0], { arrow: 'end', beatId: b.id, role: 'v-to-his', label: 'retrograde\nHis–Purkinje', labelAnchor: 'start-below-right' });
            B.link(tH, 'V', 0, 'His', 1, { beatId: b.id });
            tAV = tH + 15;
            B.seg(['His', tH, 1], ['His', tAV, 0], { arrow: 'end', beatId: b.id, role: 'his-retro' });
        } else B.link(tH, 'V', 0, T.avLow, 1, { beatId: b.id });
        if (tA[i] <= tAV + 10) B.note(`VA ${P.VA} ms leaves no time for retrograde conduction through the His and the node.`, 'warning', 'va-no-retro-time');
        avRetro(B, tAV, Math.max(tA[i], tAV + 10), { beatId: b.id });
        atrialRetro(B, tA[i], { beatId: b.id });
    });
    B.L.intervals = measureIntervals(beats, [], new Map(), P).map(iv => ({ ...iv, VAms: P.VA }));
    B.note(`Antidromic AVRT: anterograde over the accessory pathway (maximally pre-excited, wide QRS), retrograde over the His-Purkinje system and AV node (VA ${P.VA} ms). The same circuit as orthodromic AVRT, run the other way.`);
    const { med: rrA } = rrStats(beats);
    if (rrA && rrA - P.VA > 150) B.note(`P-to-delta ${Math.round(rrA - P.VA)} ms: long for a Kent pathway (60–110 ms); an atriofascicular (decremental) pathway fits better.`, 'caution', 'p-delta-long');
}

/**
 * One P that reached the ventricle over the accessory pathway: the orange AP from the P onset to the delta wave,
 * the V line there, and the nodal wave (P + PA + preAH = His, + HV) that fuses with it when it reaches the ventricle
 * after the delta wave. When the nodal wave would have arrived first only the pathway is drawn (`fused: false`):
 * that happens only to a beat the reader called pre-excited, and the note says what to change.
 * The same drawing in every reading where a marked P conducts, and in sinus rhythm with pre-excitation.
 */
function preExcitedBeat(B, a, b, o = {}) {
    const q = b.qrsOnMs, Pb = beatParams(B, b);
    const tHis = a.tMs + Pb.PA + Pb.preAH;            // where the nodal wave reaches the His
    const tVn = tHis + Pb.HV;                         // and where it would have started the ventricle
    B.seg(['A', a.tMs, 1], ['V', q, 0], { label: 'AP', color: AP_COLOR, beatId: b.id, role: 'ap-ante', ...o });
    vTier(B, b);
    const r = { beatId: b.id, hd: Math.round(q - tHis), pre: Math.round(tVn - q), pr: Math.round(q - a.tMs), fused: tVn > q };
    if (!r.fused) return r;
    avConduct(B, a.tMs, junctionTimes(B, tVn, b.params).tAvOut, { beatId: b.id, ...o });
    hisAndV(B, { ...b, qrsOnMs: tVn }, { noV: true });
    B.ev('V', tVn, 0, { role: 'fusion', beatId: b.id, style: 'none' });
    return r;
}

/** What the beats a reader set over the pathway show: their P-to-delta and fusion, or why the node is not drawn. */
function preExcitedNotes(B, fused, nodeFirst) {
    const med = (list, k) => median(list.map(x => x[k]));
    if (fused.length) {
        B.note(`${fused.length} beat(s) over the accessory pathway (pre-excited): P-to-delta ${med(fused, 'pr')} ms; the nodal wave (assumed AH ${B.P.preAH} ms) reaches the ventricle about ${med(fused, 'pre')} ms after the delta wave — the QRS is a fusion of the two.`, 'info', 'ap-beats');
    }
    if (nodeFirst.length) {
        // preAH is a timing the reader can set only where the reading lists it (sinus with pre-excitation)
        const canSet = (MECHANISMS.find(m => m.id === B.L.mechanism)?.params || []).includes('preAH');
        B.note(`${nodeFirst.length} beat(s) set over the accessory pathway with a P-to-delta of ${med(nodeFirst, 'pr')} ms: a nodal route with an AH of ${B.P.preAH} ms would reach the ventricle before that, so the nodal wave is not drawn — only the pathway, as set${canSet ? '. Lengthen the AH of the nodal route (preAH) to draw the fusion' : ''}. A pre-excited PR is usually below 120 ms.`, 'caution', 'ap-node-first');
    }
}

/**
 * Sinus rhythm with manifest pre-excitation (the WPW pattern). Each P reaches the ventricle twice: over the
 * accessory pathway (straight, orange, from the P onset to the delta wave: the P-to-delta interval is the
 * measured PR) and over the AV node and His (P + PA + preAH = His; His + HV = where the nodal wave would have
 * started the ventricle). The pathway gets there first, so the QRS starts with the delta wave and the His
 * falls at or after it (a short or negative H-delta); the nodal wave fuses with the pre-excited one, and the
 * later it arrives the more of the ventricle the pathway has activated. Faster atrial rates delay the node and
 * the His falls further after the delta wave (Castellanos 1975). A beat marked `preExcited: false` conducted
 * over the node alone (intermittent pre-excitation).
 */
function buildWpw(B, input) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ), atrial = input.atrial.slice().sort(byT);
    const { pairs } = pairAtrialToBeats(beats, atrial, P, { minLeadMs: PR_FLOOR_MS });
    const aById = new Map(atrial.map(a => [a.id, a]));
    const conductedP = new Set(pairs.values());
    for (const a of atrial) {
        sinusEntry(B, a);
        if (!conductedP.has(a.id)) avBlock(B, a.tMs, null, { atrialId: a.id });
    }
    const hd = [], nodeFirst = [];
    const prs0 = [...pairs].map(([bId, aId]) => beats.find(x => x.id === bId).qrsOnMs - aById.get(aId).tMs);
    const prOff = median(prs0) ?? typicalPR(P);
    const off = offstripBeats(B, beats, (b) => pairs.has(b.id), input.offstripOk);
    for (const b of beats) {
        const a = aById.get(pairs.get(b.id));
        if (!a && off.has(b.id)) { offstripBeat(B, b, prOff); continue; }
        if (!a && isAtrialOrigin(b)) { inferredAtrialBeat(B, b, prOff); continue; }
        if (!a) { if (isEctopicLike(b, P)) ventricularFocus(B, b, null); else junctionalFocus(B, b, null); continue; }
        const q = b.qrsOnMs, Pb = beatParams(B, b);
        const tVn = a.tMs + Pb.PA + Pb.preAH + Pb.HV;     // where the nodal wave would have started the ventricle
        // the reader saying "over the pathway" is drawn as said, whatever the assumed AH would have decided
        if (!overAccessoryPathway(b) && (b.preExcited === false || tVn <= q)) {
            // the node got there first (or the reader says this beat was not pre-excited): an ordinary beat,
            // and the pathway's wave meets a ventricle already activated
            avConduct(B, a.tMs, junctionTimes(B, q, b.params).tAvOut, { beatId: b.id });
            hisAndV(B, b);
            continue;
        }
        const r = preExcitedBeat(B, a, b);
        (r.fused ? hd : nodeFirst).push(r);
    }
    B.L.intervals = measureIntervals(beats, atrial, pairs, P);
    if (hd.length) {
        const med = (k) => median(hd.map(x => x[k]));
        B.note(`Pre-excitation: P-to-delta (PR) ${med('pr')} ms over the accessory pathway; the nodal wave reaches the His ${-med('hd')} ms after the delta wave (H-delta ${med('hd')} ms, assumed AH ${P.preAH}) and the ventricle about ${med('pre')} ms after it — the QRS is a fusion of the two.`);
    }
    const prs = hd.map(x => x.pr);
    if (prs.length && Math.min(...prs) >= 120) B.note(`PR ${Math.min(...prs)} ms: manifest pre-excitation usually shortens the PR below 120 ms.`, 'caution', 'wpw-pr-long');
    preExcitedNotes(B, [], nodeFirst);
    offstripNote(B, off);
    if (!hd.length && !nodeFirst.length && beats.length) B.note('No beat is pre-excited with these timings: the node reaches the ventricle before the pathway (lower the AH, or the beats are not pre-excited).', 'caution', 'wpw-none');
}

/**
 * Atriofascicular ("Mahaim") tachycardia: antidromic, down a slowly conducting, decremental pathway from the
 * lateral tricuspid annulus that inserts in the distal right bundle (Tchou 1988), so the QRS is LBBB-like, and
 * back up the right bundle to the His — reached shortly after the QRS onset (Ozcan 2021: QRS → His median
 * 16 ms) — and the AV node to the atrium. The pathway is drawn wavy (decremental) and ends in the RBB tier
 * when the bundle branches are shown.
 */
function buildAtriofascicular(B, input) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ);
    if (!beats.length) return;
    const tA = beats.map(b => b.qrsOnMs + P.VA);
    beats.forEach((b, i) => {
        const q = b.qrsOnMs;
        let tAP;
        if (i > 0) tAP = tA[i - 1];
        else { const e = initiatingEntry(B, b, input.atrial); tAP = e ?? q - P.apAnteMs; }
        const tH = q + P.afVhMs;
        let tAV = tH;
        if (T.hasBB) {
            // the pathway ends in the right bundle: the distal RB fires just before the QRS, the wave goes on
            // down to the ventricle (RBB → V) and back up the RBB to the His
            const tIns = q - 10;
            B.seg(['A', tAP, 1], ['RBB', tIns, 1], { label: 'AP', color: AP_COLOR, style: 'wavy', beatId: b.id, role: 'ap-ante' });
            B.link(q, 'RBB', 1, 'V', 0, { beatId: b.id });
            vTier(B, b);
            B.seg(['RBB', tIns, 1], ['RBB', tH, 0], { arrow: 'end', beatId: b.id, role: 'bb-retro' });
        } else {
            B.seg(['A', tAP, 1], ['V', q, 0], { label: 'AP', color: AP_COLOR, style: 'wavy', beatId: b.id, role: 'ap-ante' });
            vTier(B, b);
            if (T.hasHis) {
                B.seg(['V', q, 0.5], ['V', tH, 0], { arrow: 'end', beatId: b.id, role: 'v-to-his', label: 'right bundle', labelAnchor: 'start-below-right' });
                B.link(tH, 'V', 0, 'His', 1, { beatId: b.id });
            } else B.link(tH, 'V', 0, T.avLow, 1, { beatId: b.id });
        }
        if (T.hasHis) {
            tAV = tH + 15;
            B.seg(['His', tH, 1], ['His', tAV, 0], { arrow: 'end', beatId: b.id, role: 'his-retro' });
        }
        if (tA[i] <= tAV + 10) B.note(`VA ${P.VA} ms leaves no time for retrograde conduction through the His and the node.`, 'warning', 'va-no-retro-time');
        avRetro(B, tAV, Math.max(tA[i], tAV + 10), { beatId: b.id });
        atrialRetro(B, tA[i], { beatId: b.id });
    });
    B.L.intervals = measureIntervals(beats, [], new Map(), P).map(iv => ({ ...iv, VAms: P.VA }));
    const { med: rr } = rrStats(beats);
    B.note(`Atriofascicular (Mahaim) tachycardia: antidromic down a decremental pathway into the right bundle (LBBB-like QRS), back up the right bundle to the His ${P.afVhMs} ms after the QRS onset, then the AV node (VA ${P.VA} ms).${rr ? ` P-to-delta ${Math.round(rr - P.VA)} ms.` : ''}`);
    if (!T.hasBB) B.note('Show the RBB / LBB tiers to see the pathway end in the right bundle.', 'info', 'show-branches');
}

/**
 * Bundle-branch re-entry VT (Caceres 1989; Mazur 2005): the circuit is the His–Purkinje system and the
 * septum — down the right bundle, across the septum, up the left bundle to the bifurcation of the His and
 * down the right bundle again (the usual form, LBBB-like QRS; bbrtType 1 runs it the other way, RBBB-like).
 * Every QRS has a His before it, at an HV at least that of sinus rhythm (the HV parameter here is the one of
 * the tachycardia), with the sequence H → RB → V → LB; a change in H–H precedes the change in V–V; the atria
 * are usually dissociated (the P waves marked are drawn blocked in the node).
 */
function buildBbrt(B, input) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ);
    if (!beats.length) return;
    const ante = P.bbrtType === 1 ? 'LBB' : 'RBB', retro = P.bbrtType === 1 ? 'RBB' : 'LBB';
    for (const a of (input.atrial || []).slice().sort(byT)) { sinusEntry(B, a); avBlock(B, a.tMs, null, { atrialId: a.id }); }
    const tB = beats.map(b => b.qrsOnMs - P.HV);        // the turnaround: the bifurcation, one HV before each QRS
    if (!T.hasBB) {
        // without the branches drawn, the loop is His → V → His
        beats.forEach((b, i) => {
            hisAndV(B, b);
            if (i + 1 < beats.length && T.hasHis) {
                B.seg(['V', b.qrsOnMs, 0.5], ['V', b.qrsOnMs + P.septMs, 0], { arrow: 'end', beatId: b.id, role: 'transseptal', label: 'septum' });
                B.link(b.qrsOnMs + P.septMs, 'V', 0, 'His', 1, { beatId: b.id });
            }
        });
        B.note('Bundle-branch re-entry: show the RBB / LBB tiers to see the circuit (down one bundle, up the other).', 'caution', 'bbrt-needs-branches');
    } else {
        beats.forEach((b, i) => {
            const q = b.qrsOnMs, o = { beatId: b.id };
            if (T.hasHis) {
                // the His above the bifurcation is a bystander, activated from below at each turn
                B.seg(['His', tB[i], 1], ['His', tB[i] + 10, 0], { arrow: 'end', ...o, role: 'his-retro' });
            }
            // down the antegrade branch
            if (ante === 'LBB') B.link(tB[i], 'RBB', 0, 'LBB', 0, o);
            B.seg([ante, tB[i], 0], [ante, q, 1], { ...o, role: 'bb' });
            B.link(q, ante, 1, 'V', 0, o);
            vTier(B, b);
            // across the septum, up the other branch to the bifurcation of the next beat
            if (i + 1 < beats.length) {
                const tUp = q + P.septMs;
                B.seg(['V', q, 0.5], ['V', tUp, 0], { arrow: 'end', ...o, role: 'transseptal', label: i === 0 ? 'septum' : null });
                B.link(tUp, 'V', 0, retro, 1, o);
                B.seg([retro, tUp, 1], [retro, tB[i + 1], 0], { arrow: 'end', ...o, role: 'bb-retro' });
                if (retro === 'LBB') B.link(tB[i + 1], 'LBB', 0, 'RBB', 0, o);
            }
        });
    }
    B.L.bbrt = { antegrade: ante, retrograde: retro, morphology: ante === 'RBB' ? 'LBBB' : 'RBBB' };
    B.L.intervals = measureIntervals(beats, [], new Map(), P);
    B.note(`Bundle-branch re-entry: down the ${ante}, across the septum, up the ${retro} (${B.L.bbrt.morphology}-like QRS); a His before every QRS (HV ${P.HV} ms — at least the HV of sinus rhythm), H → ${ante === 'RBB' ? 'RB' : 'LB'} → V; changes in H–H precede those in V–V (Caceres 1989; Mazur 2005).`);
    if (P.HV < 55) B.note(`HV ${P.HV} ms: in bundle-branch re-entry the HV of the tachycardia is at least the (usually prolonged) HV of sinus rhythm.`, 'caution', 'bbrt-hv-short');
}

/**
 * Pseudo AV block by concealed His extrasystoles (Rosen 1970): a premature His
 * depolarization H′, invisible on the surface ECG, penetrates the node
 * retrogradely and the ventricles anterogradely without reaching either, and
 * the next sinus P meets a refractory node. P waves without H′ before them
 * conduct normally (fixed PR).
 */
function buildHisExtra(B, input) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ);
    const atrial = input.atrial.slice().sort(byT);
    const { pairs } = pairAtrialToBeats(beats, atrial, P);
    const beatOfA = new Map([...pairs].map(([bId, aId]) => [aId, bId]));
    const bById = new Map(beats.map(b => [b.id, b]));
    let nH = 0;
    for (const a of atrial) {
        sinusEntry(B, a);
        const tIn = a.tMs;
        if (beatOfA.has(a.id)) {
            const b = bById.get(beatOfA.get(a.id));
            if (!overAccessoryPathway(b)) avConduct(B, tIn, junctionTimes(B, b.qrsOnMs, b.params).tAvOut, { atrialId: a.id, beatId: b.id });
            continue;
        }
        const tH = tIn + P.PA - P.hPrimeLead;       // H′ fires hPrimeLead before the P reaches the node
        nH++;
        if (T.hasHis) {
            B.ev('His', tH, 0.5, { style: 'asterisk', role: 'focus-his', atrialId: a.id });
            B.seg(['His', tH, 0.5], ['His', tH + 6, 0], { atrialId: a.id, role: 'hprime-retro' });
            B.seg([T.avLow, tH + 6, 1], [T.avLow, tH + 50, 0.4], { terminal: 'block', atrialId: a.id, role: 'hprime-retro' });
            B.seg(['His', tH, 0.5], ['His', tH + 12, 0.95], { terminal: 'block', atrialId: a.id, role: 'hprime-ante' });
        } else {
            B.ev(T.avLow, tH, 0.9, { style: 'asterisk', role: 'focus-his', atrialId: a.id });
            B.seg([T.avLow, tH, 0.9], [T.avLow, tH + 50, 0.4], { terminal: 'block', atrialId: a.id, role: 'hprime-retro' });
        }
        avBlock(B, tIn, 0.5, { atrialId: a.id });
    }
    const aOf = new Map(atrial.map(a => [a.id, a]));
    const overAp = [], nodeFirst = [];
    const prOff = median([...pairs].map(([bId, aId]) => bById.get(bId).qrsOnMs - aOf.get(aId).tMs)) ?? typicalPR(P);
    const off = offstripBeats(B, beats, (b) => pairs.has(b.id), input.offstripOk);
    offstripNote(B, off);
    for (const b of beats) {
        if (pairs.has(b.id) && overAccessoryPathway(b)) {
            const r = preExcitedBeat(B, aOf.get(pairs.get(b.id)), b, { atrialId: pairs.get(b.id) });
            (r.fused ? overAp : nodeFirst).push(r);
        } else if (pairs.has(b.id)) hisAndV(B, b);
        else if (off.has(b.id)) offstripBeat(B, b, prOff);
        else if (isAtrialOrigin(b)) inferredAtrialBeat(B, b, prOff);
        else if (isEctopicLike(b, P)) ventricularFocus(B, b, null, { retro: false });
        else junctionalFocus(B, b, null, { retro: false });
    }
    B.L.intervals = measureIntervals(beats, atrial, pairs, P);
    for (const iv of B.L.intervals) if (pairs.has(iv.beatId) && overAccessoryPathway(bById.get(iv.beatId))) iv.AHms = null;
    B.note(`Concealed His extrasystoles: ${nH} premature His depolarization(s) H′ — recorded nowhere on the surface ECG — leave the junction refractory, so the next P is blocked; the other P waves conduct with a fixed PR. Pseudo AV block, not infranodal disease.`);
    if (!T.hasHis) B.note('Add the His tier to draw H′ where it arises.', 'caution', 'tier-missing');
    preExcitedNotes(B, overAp, nodeFirst);
}

// ─── pacing ─────────────────────────────────────────────────────────────────

/** A mark the reader says the device made (the stimulus artefact before it). */
export const isPacedMark = (m) => !!m && m.origin === 'paced';
/** params.pacingMode codes ↔ NBG behaviour. */
export const PACING_MODES = Object.freeze({ 1: 'AAI', 2: 'VVI', 3: 'DDD' });
export const PACING_MODE_CODE = Object.freeze({ AAI: 1, VVI: 2, DDD: 3, VDD: 3, DDI: 3 });
/** How far before a paced QRS a P is looked for as the one the device tracked. */
const AVI_WINDOW_MS = 350;

/**
 * A pacemaker stimulus: its own glyph (a spike), never the focus asterisk — a paced chamber is not a focus
 * the heart made, and a figure has to tell the two apart (PREMISES §9).
 */
function stimulus(B, tier, t, frac, o = {}) {
    return B.ev(tier, t, frac, { style: 'stim', role: tier === 'A' ? 'stim-atrial' : 'stim-ventricular', ...o });
}

/**
 * Paced rhythm. What is paced is declared on the marks (origin: 'paced'); the mode is read from them:
 *   AAI  paced atria, the ventricles conducted;
 *   VVI  paced ventricles, the atria on their own (conducted, blocked or dissociated);
 *   DDD  paced atria and ventricles, or sensed P waves the ventricle follows at a constant AV delay (VAT).
 * A P the paced ventricle follows is not blocked: it enters the node and meets a ventricle already
 * activated — drawn as a dashed, preempted stub. The device's timing (AV delay, PVARP, VRP) is shaded by
 * periods.js; the lower rate interval is stated.
 */
/**
 * What the marks say about the device: the mode, the P each paced QRS tracked, the lower rate interval and
 * the AV delay. Pure; the paced reading draws from it and the rhythm rules rank the pacing readings with it.
 * @returns {{ mode: 'AAI'|'VVI'|'DDD'|null, tracking, trackOf: Map, avis: number[], lriMs, lriMeasuredMs, aviMs,
 *             aPacedN, vPacedN, native, vPaced, pairs, beatOfA }}
 */
export function readPacing(beatsIn = [], atrialIn = [], params = null) {
    const P = params && params.wideQrsMs != null && params.PRmax != null ? params : resolveParams(params);
    const beats = beatsIn.slice().sort(byQ);
    const atrial = atrialIn.slice().sort(byT);
    const native = beats.filter(b => !isPacedMark(b)), vPaced = beats.filter(isPacedMark);
    const aPacedN = atrial.filter(isPacedMark).length;
    const { pairs } = pairAtrialToBeats(native, atrial, P);
    const beatOfA = new Map([...pairs].map(([bId, aId]) => [aId, bId]));

    // The P each paced QRS follows, if the device is tracking: the last free P in the window before it, and
    // only when those delays agree — a P that merely happens to precede a VVI beat is not tracked.
    const window = P.AVI != null ? P.AVI + 60 : AVI_WINDOW_MS;
    let trackOf = new Map();                                   // atrialId → paced beat
    for (const b of vPaced) {
        const a = atrial.filter(x => !beatOfA.has(x.id) && !trackOf.has(x.id) && x.tMs <= b.qrsOnMs - 40 && x.tMs >= b.qrsOnMs - window).pop();
        if (a) trackOf.set(a.id, b);
    }
    const avis = [...trackOf].map(([aId, b]) => b.qrsOnMs - atrial.find(x => x.id === aId).tMs);
    const aviSpread = avis.length ? Math.max(...avis) - Math.min(...avis) : 0;
    // the delays agree: all within 50 ms, or (≥ 3 of them, before ≥ 80 % of the paced QRS) ≥ 80 % within 80 ms of their median — onset marks move 20–40 ms
    // between readers, so two AV delays of one tracking device can differ by up to 80 ms (1.35)
    const aviMed = median(avis);
    const tracking = avis.length >= 2 ? aviSpread <= 50 || (avis.length >= 3 && avis.length >= 0.8 * vPaced.length && avis.filter(x => Math.abs(x - aviMed) <= 80).length >= 0.8 * avis.length)
        : avis.length === 1 && (vPaced.length === 1 || aPacedN > 0);
    if (!tracking) trackOf = new Map();
    const readMode = aPacedN && (vPaced.length || tracking) ? 'DDD' : aPacedN ? 'AAI' : vPaced.length && tracking ? 'DDD' : vPaced.length ? 'VVI' : null;
    // the reader's stated behaviour wins (a DDD fully inhibited, AS–VS, has no paced mark to read it from)
    const forcedMode = PACING_MODES[P.pacingMode] || null;
    const mode = forcedMode || readMode;
    // the paced-to-paced cycle is the lower rate only where the device is escaping: under atrial tracking the
    // ventricle follows the sinus rate
    const cyclesOf = (list) => { const d = []; for (let i = 1; i < list.length; i++) if (isPacedMark(list[i]) && isPacedMark(list[i - 1])) d.push((list[i].tMs ?? list[i].qrsOnMs) - (list[i - 1].tMs ?? list[i - 1].qrsOnMs)); return d; };
    const rateChamber = aPacedN ? atrial : beats;
    const lriMeasuredMs = mode === 'DDD' && !aPacedN ? null : median(cyclesOf(rateChamber));
    const lriMs = P.LRI ?? lriMeasuredMs;
    // the AV delay: tracked P → paced QRS; with paced atria, the paced P → its paced QRS
    const apv = [];
    if (aPacedN) for (const a of atrial.filter(isPacedMark)) {
        const v = vPaced.find(b => b.qrsOnMs > a.tMs + 40 && b.qrsOnMs - a.tMs <= window);
        if (v) apv.push(v.qrsOnMs - a.tMs);
    }
    const aviMs = P.AVI ?? (avis.length && tracking ? median(avis) : apv.length ? median(apv) : null);
    return { mode, readMode, forcedMode, tracking, trackOf, avis, lriMs, lriMeasuredMs, aviMs, aPacedN, vPacedN: vPaced.length, native, vPaced, pairs, beatOfA };
}

/**
 * The PM tier: the device as a marker channel. Atrial events on the upper line (AP a stimulus, AS a sensed P
 * the device tracked), ventricular events on the lower one (VP a stimulus, VS a sensed QRS); a sloped line is
 * the AV delay the device timed from an atrial event to its ventricular stimulus, a dashed one the V–A interval
 * that ran out in an atrial stimulus, or (VVI) the lower rate interval that ran out in a ventricular one. Each
 * interval is labelled once. Nothing here is a structure of the heart: it is what the device counted.
 */
function pacemakerRow(B, beats, atrial, trackOf, mode, beatOfA = new Map()) {
    const A = 0.28, V = 0.78;
    const aEv = [];
    for (const a of atrial) {
        if (isPacedMark(a)) { B.ev('PM', a.tMs, A, { style: 'stim', role: 'pm-ap', atrialId: a.id }); aEv.push({ t: a.tMs, paced: true, id: a.id }); }
        // AS: a P the device sensed — tracked to a paced QRS, or (dual chamber, inhibited) conducted to the own QRS
        else if (trackOf.has(a.id) || (mode !== 'VVI' && beatOfA.has(a.id))) { B.ev('PM', a.tMs, A, { role: 'pm-as', atrialId: a.id }); aEv.push({ t: a.tMs, paced: false, id: a.id }); }
    }
    const vEv = beats.map(b => ({ t: b.qrsOnMs, paced: isPacedMark(b), id: b.id }));
    for (const v of vEv) B.ev('PM', v.t, V, v.paced ? { style: 'stim', role: 'pm-vp', beatId: v.id } : { role: 'pm-vs', beatId: v.id });
    const said = new Set();
    const lab = (k, ms) => { if (said.has(k)) return null; said.add(k); return `${k} ${Math.round(ms)}`; };
    // AV delay: an atrial event to the paced QRS it timed
    for (const a of aEv) {
        const v = vEv.find(x => x.paced && x.t > a.t + 40 && x.t - a.t <= AVI_WINDOW_MS + 60);
        if (!v || vEv.some(x => x.t > a.t && x.t < v.t)) continue;
        B.seg(['PM', a.t, A], ['PM', v.t, V], { role: 'pm-avi', atrialId: a.id, beatId: v.id, label: lab('AVI', v.t - a.t) });
    }
    // V–A: a ventricular event to the atrial stimulus that ended the wait
    for (const a of aEv.filter(x => x.paced)) {
        const v = vEv.filter(x => x.t < a.t).pop();
        if (v && a.t - v.t <= 2500) B.seg(['PM', v.t, V], ['PM', a.t, A], { style: 'dashed', role: 'pm-va', atrialId: a.id, beatId: v.id, label: lab('VA', a.t - v.t) });
    }
    // VVI: the lower rate interval, ventricular event to the next ventricular stimulus
    if (mode === 'VVI') for (let i = 1; i < vEv.length; i++) {
        if (!vEv[i].paced) continue;
        B.seg(['PM', vEv[i - 1].t, V], ['PM', vEv[i].t, V], { style: 'dashed', role: 'pm-lri', beatId: vEv[i].id, label: lab('LRI', vEv[i].t - vEv[i - 1].t) });
    }
}

function buildPaced(B, input) {
    const { P, T } = B;
    const beats = input.beats.slice().sort(byQ);
    const atrial = input.atrial.slice().sort(byT);
    const R = readPacing(beats, atrial, P);
    const { native, vPaced, aPacedN, pairs, beatOfA, trackOf, avis, tracking, mode } = R;
    const bById = new Map(beats.map(b => [b.id, b]));

    for (const a of atrial) {
        if (isPacedMark(a)) {
            stimulus(B, 'A', a.tMs, 0, { atrialId: a.id, source: a.source || 'auto' });
            B.seg(['A', a.tMs, 0], ['A', a.tMs, 1], { atrialId: a.id, role: 'atrium' });
        } else sinusEntry(B, a);
        const tIn = a.tMs;
        if (beatOfA.has(a.id)) {
            const b = bById.get(beatOfA.get(a.id));
            avConduct(B, tIn, junctionTimes(B, b.qrsOnMs, b.params).tAvOut, { atrialId: a.id, beatId: b.id });
        } else if (a.blockedAt === 'intraHis') {
            intraHisBlock(B, a, tIn, tIn + P.PA + 2 * P.AHmin);
        } else if (a.blockedAt === 'His') {
            infraHisBlock(B, a, tIn, tIn + P.PA + 2 * P.AHmin);   // where the reader says it stopped
        } else if (a.blockedAt === 'AV') {
            avBlock(B, tIn, null, { atrialId: a.id });
        } else if (trackOf.has(a.id)) {
            // preempted: the paced ventricle got there first — drawn as any P that stopped in the node, solid with
            // the block bar (1.40: was dashed; the Tratado de ECG draws it solid, and dashed stays concealed conduction)
            B.seg([T.av, tIn, 0], [T.av, tIn + P.AHmin, P.blockDepth], { style: 'solid', terminal: 'block', atrialId: a.id, beatId: trackOf.get(a.id).id, role: 'av-preempted' });
        } else avBlock(B, tIn, null, { atrialId: a.id });
    }
    for (const b of beats) {
        if (isPacedMark(b)) {
            // the whole ventricle, from the lead: up and down from the stimulus, no retrograde conduction claimed
            stimulus(B, 'V', b.qrsOnMs, 0.5, { beatId: b.id, source: b.source || 'auto' });
            B.seg(['V', b.qrsOnMs, 0.5], ['V', b.qrsOnMs, 1], { beatId: b.id, role: 'ventricle-paced' });
            B.seg(['V', b.qrsOnMs, 0.5], ['V', b.qrsOnMs, 0], { beatId: b.id, role: 'ventricle-paced' });
        } else if (pairs.has(b.id)) hisAndV(B, b);
        else if (isEctopicLike(b, P)) ventricularFocus(B, b, null, { retro: false });
        else junctionalFocus(B, b, null, { retro: false });
    }
    B.L.intervals = measureIntervals(native, atrial, pairs, P);

    // The device's timing, as far as the marks show it.
    const vEvents = beats.map(b => b.qrsOnMs);
    const lriMeasured = R.lriMeasuredMs, lri = R.lriMs;
    const avi = P.AVI ?? (avis.length && tracking ? median(avis) : null);
    B.L.pacing = { mode, modeBasis: R.forcedMode ? 'stated' : mode ? 'measured' : null, readMode: R.readMode,
                   lriMs: lri != null ? r1(lri) : null, lriBasis: P.LRI != null ? 'stated' : lri != null ? 'measured' : null,
                   aviMs: avi != null ? r1(avi) : null, aviBasis: P.AVI != null ? 'stated' : avi != null ? 'measured' : null,
                   pvarpMs: P.PVARP, vrpMs: P.VRP,
                   tracked: [...trackOf].map(([aId, b]) => ({ atrialId: aId, beatId: b.id })),
                   sensedConducted: mode && mode !== 'VVI' ? [...beatOfA].filter(([aId]) => !isPacedMark(atrial.find(x => x.id === aId))).map(([aId, bId]) => ({ atrialId: aId, beatId: bId })) : [] };
    if (T.hasPM && mode) pacemakerRow(B, beats, atrial, trackOf, mode, beatOfA);

    if (!mode) {
        B.note('No mark is flagged as paced: open the card of a paced P or QRS (the one after the stimulus) and flag it as paced.', 'caution', 'paced-none');
        return;
    }
    const what = { AAI: 'atrial pacing, the ventricles conducted', VVI: 'ventricular pacing, the atria on their own',
        DDD: aPacedN ? 'dual-chamber pacing' : vPaced.length ? 'the ventricle paced after each sensed P (atrial tracking)' : 'sensed P, own conducted QRS: the device inhibited in both chambers (AS–VS)' }[mode];
    B.note(`Pacemaker ${R.forcedMode ? 'as stated' : 'read from the marks'}: ${mode} — ${what}.${lri != null ? ` Lower rate interval ${Math.round(lri)} ms (${Math.round(60000 / lri)} /min)${P.LRI == null ? ', from the paced cycles' : ''}.` : ''}`
        + `${avi != null && mode === 'DDD' ? ` AV delay ${Math.round(avi)} ms.` : ''}`
        + `${mode === 'DDD' ? ` PVARP ${P.PVARP} ms and VRP ${P.VRP} ms are assumed.` : mode === 'VVI' ? ` VRP ${P.VRP} ms is assumed.` : ''}`, 'info', 'paced-mode');
    if (P.LRI != null && lriMeasured != null && Math.abs(lriMeasured - P.LRI) > 40) {
        B.note(`The paced cycles on the strip (${Math.round(lriMeasured)} ms) differ from the lower rate interval set (${P.LRI} ms) by more than 40 ms: rate hysteresis, rate response, or a different programmed rate?`, 'caution', 'paced-lri');
    }
    // a paced QRS the device should not have delivered
    for (let i = 1; i < beats.length; i++) {
        const b = beats[i], dt = b.qrsOnMs - vEvents[i - 1];
        if (!isPacedMark(b)) continue;
        if (dt < P.VRP) B.note(`A paced QRS ${Math.round(dt)} ms after the previous QRS, inside the ventricular refractory period: failure to sense, or a mark on the wrong beat?`, 'caution', 'paced-inside-vrp');
        else if (!isPacedMark(beats[i - 1]) && lri != null && mode === 'VVI' && dt < lri - 40) B.note(`A paced QRS ${Math.round(dt)} ms after a sensed QRS, sooner than the lower rate interval (${Math.round(lri)} ms): undersensing?`, 'caution', 'paced-undersense');
    }
    // sensed P waves the device ignored because they fell in PVARP
    if (mode === 'DDD') {
        const ignored = atrial.filter(a => !isPacedMark(a) && !trackOf.has(a.id) && !beatOfA.has(a.id)
            && vEvents.some(q => a.tMs > q && a.tMs - q < P.PVARP));
        if (ignored.length) B.note(`${ignored.length} sensed P wave(s) inside PVARP (${P.PVARP} ms after a QRS): not tracked by the device.`, 'info', 'paced-pvarp');
    }
}

const RULES = {
    avnodal: (B, input) => buildAvNodal(B, input),
    pvc: (B, input) => buildAvNodal(B, input, { excludeWide: true }),
    vt: (B, input) => buildAvNodal(B, input, { excludeWide: true, vt: true }),
    at: (B, input) => buildAvNodal(B, input, { atFocus: true }),
    jt: buildJt,
    avrtAnti: buildAvrtAnti,
    hisExtra: buildHisExtra,
    avb3: buildAvb3,
    avnrt: buildAvnrt,
    avrt: (B, input) => buildAvrt(B, input),
    pjrt: (B, input) => buildAvrt(B, input, { pjrt: true }),
    afib: buildAfib,
    flutter: buildFlutter,
    paced: buildPaced,
    wpw: buildWpw,
    afibPre: (B, input) => buildAfib(B, input, { preExcited: true }),
    atriofascicular: buildAtriofascicular,
    bbrt: buildBbrt,
};

/** Notes about per-beat bundle-branch conduction, for every mechanism. */
/** What a beat set conducted from the atria (`origin: 'atrial'`) was drawn as, in words — a wide one above all. */
function atrialOriginNotes(B, beats) {
    if (!ATRIAL_ORIGIN_READINGS.has(B.L.mechanism)) return;
    const set = beats.filter(isAtrialOrigin);
    if (!set.length) return;
    const inferred = new Set(B.L.events.filter(e => e.role === 'p-inferred').map(e => e.beatId));
    const nInf = set.filter(b => inferred.has(b.id)).length;
    const wave = B.L.mechanism === 'afib' || B.L.mechanism === 'afibPre' ? 'f wave' : B.L.mechanism === 'flutter' ? 'F wave' : 'P';
    B.note(`${set.length} beat(s) set conducted from the atria (origin atrial): drawn supraventricular, no focus${nInf ? `; ${nInf} with no ${wave} on the tracing to conduct it — the atrial event is inferred at the strip's ${wave === 'P' ? 'PR' : 'conduction time'}` : ''}.`, 'info', 'atrial-origin');
    const wide = set.filter(b => isWide(b, B.P) && !b.conduction);
    if (wide.length) B.note(`${wide.map(b => `QRS at ${Math.round(b.qrsOnMs)} ms (${Math.round(b.qrsWidthMs ?? (b.qrsOffMs - b.qrsOnMs))} ms wide)`).join(', ')}: conducted from the atria with aberrancy — no branch is chosen in Conduction, so no block is drawn.`, 'caution', 'atrial-origin-wide');
}

function conductionNotes(B, beats) {
    const { T, P } = B;
    const marked = beats.filter(b => b.conduction && b.conduction !== 'AP');
    const ventricular = new Set(B.L.events.filter(e => e.role === 'focus-ventricular').map(e => e.beatId));
    const supra = beats.filter(b => !ventricular.has(b.id));
    // over the pathway: drawn by the readings in which a marked P conducts (and AF); elsewhere say why not
    const overPathway = new Set(B.L.paths.filter(p => p.role === 'ap-ante').map(p => p.beatId));
    const apUndrawn = beats.filter(b => overAccessoryPathway(b) && !overPathway.has(b.id));
    if (apUndrawn.length) {
        B.note(`${apUndrawn.length} beat(s) set over the accessory pathway are not drawn over it: ${AP_BEAT_READINGS.has(B.L.mechanism)
            ? 'no P conducts them — mark the P, or say which P conducted them'
            : 'this reading draws every beat from its own circuit or focus — read the strip as sinus / AV conduction, atrial tachycardia, sinus rhythm with pre-excitation or atrial fibrillation'}.`, 'caution', 'ap-not-drawn');
    }
    if (marked.length) {
        const kinds = [...new Set(marked.map(b => b.conduction))].join(', ');
        if (!T.hasBB) B.note(`${marked.length} beat(s) marked ${kinds} — add the bundle-branch tiers to draw the block.`, 'caution', 'tier-missing');
        else if (!T.hasFasc && marked.some(b => /LAFB|LPFB/.test(b.conduction))) B.note('Fascicular block marked but the fascicle tiers are hidden — add them to draw it.', 'caution', 'tier-missing');
        if (marked.length < supra.length) B.note(`Aberrant conduction on ${marked.length} of ${supra.length} supraventricular beat(s) (${kinds}).`);
        else B.note(`Bundle-branch conduction on every supraventricular beat: ${kinds}.`);
    }
    // a reading whose QRS is wide by its own mechanism (the pathway, the branch it goes down) explains the width
    const explained = new Set(B.L.paths.filter(p => p.role === 'ap-ante').map(p => p.beatId));
    if (T.hasBB && B.L.mechanism !== 'bbrt' && B.L.mechanism !== 'atriofascicular') {
        const wideUnmarked = supra.filter(b => isWide(b, P) && !b.conduction && !explained.has(b.id));
        if (wideUnmarked.length) B.note(`${wideUnmarked.length} wide QRS without a marked bundle-branch block — select the QRS and set its conduction.`, 'caution', 'wide-unmarked');
    }
}

/** The segments of a strip read as more than one rhythm, cleaned: in time order, a known mechanism, no overlap. */
export function cleanSegments(list) {
    if (!Array.isArray(list)) return null;
    const out = list.filter(x => x && Number.isFinite(+x.fromMs) && Number.isFinite(+x.toMs) && +x.toMs > +x.fromMs)
        .map(x => ({ fromMs: r1(+x.fromMs), toMs: r1(+x.toMs), mechanism: RULES[x.mechanism] ? x.mechanism : 'avnodal',
                     ...(x.params && typeof x.params === 'object' ? { params: { ...x.params } } : {}),
                     ...(x.label ? { label: String(x.label) } : {}), ...(x.reading ? { reading: String(x.reading) } : {}) }))
        .sort((a, b) => a.fromMs - b.fromMs);
    for (let i = 1; i < out.length; i++) out[i].fromMs = Math.max(out[i].fromMs, out[i - 1].toMs);
    return out.length >= 2 ? out : null;
}

/**
 * A strip read as more than one rhythm (`input.segments`: [{ fromMs, toMs, mechanism, params?, label? }]).
 * Each stretch is drawn with its own mechanism from the marks inside it: a beat by its QRS onset, a P with
 * the beat it conducts (paired over the whole strip, so the P before the first beat of a stretch stays with
 * that beat), any other P by its own time. Schematic elements a builder draws without a mark (the f and F
 * waves) are kept only inside their own stretch. A dashed line across every tier marks where the mechanism
 * changes. The ladder's `mechanism` is the longest stretch's; `segments` lists them all.
 */
function buildSegmented(input) {
    const segs = cleanSegments(input.segments);
    if (!segs) return buildLadder({ ...input, segments: null });
    const P0 = resolveParams(input.params);
    const beats = input.beats || [], atrial = input.atrial || [];
    const segOf = (t) => {
        const k = segs.findIndex(sg => t >= sg.fromMs && t < sg.toMs);
        return k >= 0 ? k : t < segs[0].fromMs ? 0 : segs.length - 1;
    };
    const { pairs } = pairAtrialToBeats(beats.filter(b => b.quality !== 'pvc'), atrial, P0);
    const bSeg = new Map(beats.map(b => [b.id, segOf(b.qrsOnMs)]));
    const aSeg = new Map([...pairs].map(([bId, aId]) => [aId, bSeg.get(bId)]));
    for (const a of atrial) if (!aSeg.has(a.id)) aSeg.set(a.id, segOf(a.tMs));
    const tiers = normalizeTiers(input.tiers);
    const out = { tiers, mechanism: null, params: P0, events: [], paths: [], intervals: [], notes: [], claims: [], segments: [] };
    let longest = -1;
    segs.forEach((sg, k) => {
        const bs = beats.filter(b => bSeg.get(b.id) === k), as = atrial.filter(a => aSeg.get(a.id) === k);
        const L = buildLadder({ ...input, segments: null, mechanism: sg.mechanism, params: { ...(input.params || {}), ...(sg.params || {}) },
                                beats: bs, atrial: as, durationMs: k === segs.length - 1 ? input.durationMs : sg.toMs });
        const ids = new Set([...bs.map(b => b.id), ...as.map(a => a.id)]);
        const lo = k === 0 ? -Infinity : sg.fromMs, hi = k === segs.length - 1 ? Infinity : sg.toMs;
        const mine = (x, t0, t1) => ids.has(x.beatId) || ids.has(x.atrialId) || (Math.min(t0, t1) >= lo && Math.max(t0, t1) <= hi);
        for (const e of L.events) if (mine(e, e.tMs, e.tMs)) out.events.push({ ...e, id: `s${k}${e.id}` });
        for (const p of L.paths) if (mine(p, p.from.tMs, p.to.tMs)) out.paths.push({ ...p, id: `s${k}${p.id}` });
        out.intervals.push(...L.intervals);
        const tag = `${sg.label || sg.mechanism} (${Math.round(sg.fromMs / 100) / 10}–${Math.round(sg.toMs / 100) / 10} s)`;
        for (const c of L.claims) { const text = `${tag}: ${c.text}`; out.notes.push(text); out.claims.push({ ...c, text }); }
        for (const key of ['flutter', 'pacing', 'conduction', 'saBlock']) if (L[key] && !out[key]) out[key] = L[key];
        if (L.unknownMechanism) out.unknownMechanism = L.unknownMechanism;
        out.segments.push({ ...sg, nBeats: bs.length, nAtrial: as.length });
        if (longest < 0 || sg.toMs - sg.fromMs > segs[longest].toMs - segs[longest].fromMs) longest = k;
    });
    out.mechanism = segs[longest].mechanism;
    // where the mechanism changes: one dashed line through every tier, labelled with what comes next —
    // unless the caller leaves it out (segmentCuts: false, 1.40: a figure that shows the change by its drawing alone)
    for (let k = 1; k < segs.length && input.segmentCuts !== false; k++) {
        const t = segs[k].fromMs;
        out.paths.push({ id: `cut${k}`, beatId: null, atrialId: null, from: { tier: tiers[0], tMs: t, frac: 0 }, to: { tier: tiers[tiers.length - 1], tMs: t, frac: 1 },
                         style: 'dashed', terminal: 'point', arrow: 'none', curve: 0, label: `→ ${segs[k].label || segs[k].mechanism}`, labelAnchor: 'cut-top', color: null, role: 'segment-cut' });
    }
    const qOf = new Map(beats.map(b => [b.id, b.qrsOnMs]));
    out.intervals.sort((a, b) => (qOf.get(a.beatId) ?? 0) - (qOf.get(b.beatId) ?? 0));
    const note = `The strip is read as ${segs.length} rhythms: ${segs.map(sg => `${sg.label || sg.mechanism} ${Math.round(sg.fromMs / 100) / 10}–${Math.round(sg.toMs / 100) / 10} s`).join(', ')} — each stretch is drawn with its own mechanism; the dashed line is where it changes.`;
    out.notes.unshift(note); out.claims.unshift({ level: 'info', code: 'segments', text: note });
    assignKeys(out);
    out.engine = { name: ENGINE_NAME, version: ENGINE_VERSION, plausibility: PLAUSIBILITY_VERSION };
    return out;
}

/**
 * Build the ladder.
 * @param {{beats:object[], atrial:object[], mechanism:string, params?:object, tiers?:string[], durationMs?:number}} input
 */
export function buildLadder(input) {
    if (Array.isArray(input.segments) && input.segments.filter(Boolean).length >= 2) return buildSegmented(input);
    const mechanism = RULES[input.mechanism] ? input.mechanism : 'avnodal';
    const P = resolveParams(input.params);
    const T = tierContext(normalizeTiers(input.tiers));
    const B = makeBuilder(mechanism, P, T);
    // 'offstrip' only where the atrial event can have fallen before the strip; elsewhere it is a beat conducted from the atria
    const strip = { beats: input.beats || [], atrial: input.atrial || [], mechanism, params: input.params, durationMs: input.durationMs,
                    stripStartMs: stripStartOf(input) };
    B.stripStartMs = strip.stripStartMs;
    const beats = resolveBeatOrigins(strip);
    const offstripOk = offstripCandidates({ ...strip, beats });
    RULES[mechanism](B, { beats, atrial: input.atrial || [], durationMs: input.durationMs, sn: Array.isArray(input.sn) ? input.sn : null, offstripOk });
    atrialOriginNotes(B, beats);
    if (mechanism !== 'flutter' && (input.atrial || []).some(a => a.source === 'inferred' && a.role === 'mid')) B.note(MIDWAY_NOTE, 'info', 'midway-atrial');
    if (input.mechanism && !RULES[input.mechanism]) {
        // a reading from a newer engine: say so, rather than pass sinus rhythm off as that reading
        B.L.unknownMechanism = String(input.mechanism);
        B.note(`This engine (${ENGINE_VERSION}) does not know the reading "${input.mechanism}": it is drawn as sinus / AV conduction. `
            + 'Open it in an up-to-date version.', 'caution', 'unknown-mechanism');
    }
    conductionNotes(B, beats);
    assignKeys(B.L);
    B.L.engine = { name: ENGINE_NAME, version: ENGINE_VERSION, plausibility: PLAUSIBILITY_VERSION };
    return B.L;
}

/**
 * Stable keys: the same role on the same beat / P in the same tier position gets the same key on every
 * rebuild (ids are positional and are not). An editor keys its overrides (hide, recolour) on them.
 */
export function assignKeys(L) {
    const seen = new Map();
    const k = (base) => { const n = seen.get(base) || 0; seen.set(base, n + 1); return n ? `${base}#${n}` : base; };
    for (const p of L.paths) p.key = k(`p|${p.role}|${p.beatId ?? ''}|${p.atrialId ?? ''}|${p.from.tier}${p.from.frac}-${p.to.tier}${p.to.frac}`);
    for (const e of L.events) e.key = k(`e|${e.role}|${e.beatId ?? ''}|${e.atrialId ?? ''}|${e.tier}${e.frac}`);
    return L;
}

// ─── helpers for the page ───────────────────────────────────────────────────

/**
 * Rough mechanism guess to pre-select the dropdown. Deliberately simple and
 * honest about it: the delineator finds "a P" before almost every QRS (often
 * in the previous T wave), so P detection cannot separate a tachycardia's
 * mechanism — rate, width and regularity do most of the work here.
 */
export function suggestMechanism(beats, atrial, rhythm = {}) {
    if (rhythm.afib) return { id: 'afib', reason: 'irregularly irregular RR without organised P — detected automatically' };
    const { rr, med } = rrStats(beats);
    const cv = rr.length > 2 && med ? Math.sqrt(rr.reduce((s, x) => s + (x - med) ** 2, 0) / (rr.length - 1)) / med : 1;
    const wideShare = beats.length ? beats.filter(b => isWide(b, DEFAULT_PARAMS) && !b.conduction).length / beats.length : 0;
    if (med && med < 600 && wideShare >= 0.6) return { id: 'vt', reason: 'wide-QRS tachycardia — VT until proven otherwise (change it if every QRS has its own P)' };
    if (med && med < 430 && cv < 0.08) return { id: 'avnrt', reason: 'regular narrow tachycardia > 140 /min — AVNRT or AVRT: mark a retrograde P or type the VA' };
    if (beats.some(b => b.quality === 'pvc')) return { id: 'pvc', reason: 'ectopic (PVC) beats detected' };
    const { pairs, unpairedA } = pairAtrialToBeats(beats, atrial, DEFAULT_PARAMS);
    const aT = new Map(atrial.map(a => [a.id, a.tMs]));
    const prs = beats.filter(b => pairs.has(b.id)).map(b => b.qrsOnMs - aT.get(pairs.get(b.id)));
    const mPR = median(prs) ?? 0;
    const sdPR = prs.length > 2 ? Math.sqrt(prs.reduce((s, x) => s + (x - mPR) ** 2, 0) / (prs.length - 1)) : 0;
    if (med && med > 1000 && cv < 0.1 && sdPR > 60) return { id: 'avb3', reason: 'slow regular QRS with a wandering PR — complete AV block? Mark the P waves (Repeat every … ms)' };
    if (atrial.length >= 4 && unpairedA.length >= atrial.length * 0.4) return { id: 'avnodal', reason: 'many P waves without a QRS — AV block (try 3rd-degree if PR varies at random)' };
    return { id: 'avnodal', reason: 'P before each QRS' };
}

/**
 * VA suggested by P waves the user marked AFTER a QRS: median of
 * (P onset − onset of the preceding QRS), for P within the first 60 % of the cycle.
 */
export function suggestVA(beats, atrial) {
    const B = beats.slice().sort(byQ);
    const vas = [];
    for (const a of atrial) {
        let k = -1;
        for (let i = 0; i < B.length; i++) if (B[i].qrsOnMs <= a.tMs + 20) k = i;
        if (k < 0) continue;
        const next = B[k + 1];
        const cycle = next ? next.qrsOnMs - B[k].qrsOnMs : null;
        const va = a.tMs - B[k].qrsOnMs;
        if (va >= -20 && (!cycle || va <= 0.7 * cycle)) vas.push(va);   // long-RP P waves reach ~70 % of the cycle
    }
    return vas.length ? { VA: Math.round(median(vas)), n: vas.length } : null;
}

function withEvent(list, tMs, idPrefix) {
    if (list.some(a => Math.abs(a.tMs - tMs) < DEDUP_MS)) return false;
    let id = `${idPrefix}${Math.round(tMs)}`;
    while (list.some(a => a.id === id)) id += '_';
    list.push({ id, tMs: r1(tMs), source: 'user' });
    return true;
}

/**
 * "Repeat on following beats": take the anchor P's offset to its nearest QRS
 * onset and add a P at the same offset on every later beat of the same kind
 * (ectopic vs not). Covers a retrograde P after each QRS, or a P the
 * delineator missed on every beat. Never duplicates within 40 ms.
 */
export function repeatRelative(atrial, beats, anchor, { durationMs = Infinity } = {}) {
    const B = beats.slice().sort(byQ);
    if (!B.length) return atrial.slice();
    const ref = B.reduce((best, b) => Math.abs(b.qrsOnMs - anchor.tMs) < Math.abs(best.qrsOnMs - anchor.tMs) ? b : best);
    const offset = anchor.tMs - ref.qrsOnMs;
    const kind = (b) => b.quality === 'pvc';
    const out = atrial.slice();
    for (const b of B) {
        if (b.qrsOnMs <= ref.qrsOnMs || kind(b) !== kind(ref)) continue;
        const t = b.qrsOnMs + offset;
        if (t < 0 || t > durationMs) continue;
        withEvent(out, t, 'u');
    }
    return out.sort(byT);
}

/** "Repeat every N ms": P at anchor + k·cycle (forward; backward too if asked). */
export function repeatAtInterval(atrial, anchor, cycleMs, untilMs, { backward = false } = {}) {
    const out = atrial.slice();
    if (!(cycleMs >= 100)) return out.sort(byT);
    for (let t = anchor.tMs + cycleMs; t <= untilMs; t += cycleMs) withEvent(out, t, 'u');
    if (backward) for (let t = anchor.tMs - cycleMs; t >= 0; t -= cycleMs) withEvent(out, t, 'u');
    return out.sort(byT);
}

/**
 * ⌘/Ctrl-drag: which markers move together with the grabbed one — every P
 * onset, or every QRS onset of the same class (normal vs ectopic).
 */
export function sameKindIds(kind, id, beats, atrial) {
    if (kind === 'atrial') return atrial.map(a => a.id);
    const ref = beats.find(b => b.id === id);
    if (!ref) return [];
    const cls = (b) => b.quality === 'pvc';
    return beats.filter(b => cls(b) === cls(ref)).map(b => b.id);
}

// ─── builder primitives ─────────────────────────────────────────────────────

/**
 * The pieces the mechanism rules above are built from, for a consumer that authors its own paths
 * instead of choosing a mechanism — the Lewis Ladder editor's "By hand" mode, where the user draws
 * the conduction link by link.
 *
 * They are exported rather than copied so that a hand-drawn ladder and an engine-drawn one obey the
 * same premises (PREMISES.md) and land on the same pixels: a chamber is instantaneous at its onset,
 * the AV band runs from P onset to the His, the pathway crosses the AV line without a dot. A copy in
 * the consumer would drift from this file the first time a premise changed, and the drift would show
 * up as two panels of one figure disagreeing.
 *
 * This is public API: changing a signature here is a breaking change for that consumer.
 *
 * Typical use — one beat conducted from a P through the node:
 *
 *     const T = builders.tierContext(normalizeTiers(['A', 'AV', 'His', 'V']));
 *     const B = builders.makeBuilder('hand', resolveParams({}), T);
 *     builders.sinusEntry(B, atrialMark, { sn: false });
 *     builders.avConduct(B, atrialMark.tMs, builders.junctionTimes(B, beat.qrsOnMs).tAvOut,
 *                        { atrialId: atrialMark.id, beatId: beat.id });
 *     builders.hisAndV(B, beat);
 *     const ladder = B.L;      // { tiers, mechanism, params, events, paths, intervals, notes, claims }
 */
export const builders = Object.freeze({
    // context and the builder itself
    tierContext, makeBuilder, junctionTimes,
    // atrium
    sinusEntry, atrialRetro, snInvade,
    // AV node
    avConduct, avBlock, avRetro, avConcealed,
    // below the node
    hisAndV, branches, blockStub, vTier, vExit,
    // foci and pathways
    junctionalFocus, ventricularFocus, apRetro,
});
