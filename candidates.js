/**
 * The readings that compete with a known diagnosis, on THESE marks: the article's differential panels
 * ("Using Lewis Ladder Diagrams in the Differential Diagnosis of Arrhythmias", Figures 1, 2, 3 and 5) applied to
 * any tracing, with the verdict the marks give each one and the clue that tells them apart.
 *
 *   short-RP narrow-QRS tachycardia — typical AVNRT / orthodromic AVRT / AT with 1st-degree block / JT   (Fig. 1)
 *   long-RP narrow-QRS tachycardia  — PJRT / atypical AVNRT / AT                                          (Fig. 2)
 *   wide-QRS tachycardia            — VT / SVT with aberrancy / antidromic AVRT                           (Fig. 3)
 *   2:1 AV block                    — in the AV node / below the His / concealed His extrasystoles        (Fig. 5)
 *
 * The verdict is the engine's own (rhythm.js plausibility, P4), never a second rule set: the surface ECG favours a
 * reading, it does not prove a circuit, and the discriminator texts say so. Pure: no DOM.
 */
import { MECHANISMS, normalizeTiers } from './engine.js';
import { measureRhythm, plausibility, plausibleParams, readingOf } from './rhythm.js';
import { FIGURES, measuredTimings } from './figures.js';

const panel = (fig, i) => FIGURES.find(f => f.id === fig).panels[i];

// Article clues (LLD review). Short, and never "the ECG proves": only the EP study (or the His electrogram) does.
const D = {
    avnrtTypical: {
        pt: 'RP ≤ 70 ms em V1 favorece TRN típica (esp. 98 %, sens. 82 %); no corte de 90 ms, sens. 97 % e esp. 97 %. Pseudo-S / pseudo-r′: específicos (91–100 %), pouco sensíveis (14–58 %). Só o estudo eletrofisiológico confirma o circuito.',
        en: 'RP ≤ 70 ms in V1 favours typical AVNRT (spec 98 %, sens 82 %); at 90 ms, sens 97 % and spec 97 %. Pseudo-S / pseudo-r′: specific (91–100 %), insensitive (14–58 %). Only the EP study confirms the circuit.',
    },
    avrt: {
        pt: 'P retrógrada no ST (RP > 70–90 ms, RP < PR) favorece TRAV ortodrômica; RP ≤ 70 ms ou RP ≥ PR falam contra. O ECG não localiza a via: o estudo eletrofisiológico decide.',
        en: 'A retrograde P in the ST segment (RP > 70–90 ms, RP < PR) favours orthodromic AVRT; RP ≤ 70 ms or RP ≥ PR argue against it. The ECG does not locate the pathway: the EP study decides.',
    },
    atShort: {
        pt: 'Cada P nasce no foco atrial e conduz com PR longo (BAV de 1º grau); a P cai perto do QRS seguinte e imita RP curto. Bloqueio AV sem interromper a taquicardia favorece TA.',
        en: 'Each P arises at the atrial focus and conducts with a long PR (1st-degree block), landing near the next QRS so the RP looks short. AV block without the tachycardia stopping favours AT.',
    },
    jt: {
        pt: 'Foco juncional: P retrógrada junto do QRS (RP curto, como na TRN), às vezes dissociação AV. A superfície não separa de TRN típica.',
        en: 'A junctional focus: retrograde P close to the QRS (short RP, as in AVNRT), sometimes AV dissociation. The surface ECG does not separate it from typical AVNRT.',
    },
    pjrt: {
        pt: 'RP ≥ PR com via acessória lenta e decremental, em geral incessante; excluída se VA ≤ 70 ms ou RP < PR. Só o estudo eletrofisiológico separa de TRN atípica e TA.',
        en: 'RP ≥ PR over a slow, decremental pathway, usually incessant; excluded by VA ≤ 70 ms or RP < PR. Only the EP study separates it from atypical AVNRT and AT.',
    },
    avnrtAtypical: {
        pt: 'RP longo pela via lenta retrógrada (rápida–lenta); a superfície não separa de PJRT nem de TA — o estudo eletrofisiológico decide.',
        en: 'A long RP over the slow pathway retrogradely (fast–slow); the surface ECG cannot separate it from PJRT or AT — the EP study decides.',
    },
    atLong: {
        pt: 'P de foco atrial com PR normal; P diferente da sinusal e bloqueio AV sem interromper a taquicardia favorecem TA.',
        en: 'An atrial-focus P with a normal PR; a P unlike the sinus P and AV block without the tachycardia stopping favour AT.',
    },
    vt: {
        pt: 'Dissociação AV, captura e fusão são quase diagnósticas de TV; a morfologia do QRS favorece, não prova. Com VA 1:1, só o estudo eletrofisiológico separa.',
        en: 'AV dissociation, capture and fusion beats all but prove VT; QRS morphology favours, it does not prove. With 1:1 VA, only the EP study separates them.',
    },
    aberrant: {
        pt: 'QRS com morfologia típica de bloqueio de ramo e HV normal no estudo eletrofisiológico favorecem aberrância; pela superfície, não se prova.',
        en: 'A QRS with typical bundle-branch-block morphology, and a normal HV in the EP study, favour aberrancy; the surface ECG cannot prove it.',
    },
    antidromic: {
        pt: 'QRS pré-excitado ao máximo, descendo pela via acessória; excluída com QRS estreito ou dissociação AV. Pré-excitação em ritmo sinusal apoia.',
        en: 'A maximally pre-excited QRS, down the accessory pathway; excluded by a narrow QRS or AV dissociation. Pre-excitation in sinus rhythm supports it.',
    },
    nodal21: {
        pt: 'QRS estreito e PR longo nos conduzidos favorecem bloqueio no nó AV; só o eletrograma do His prova o nível.',
        en: 'A narrow QRS and a long PR in the conducted beats favour block in the AV node; only the His electrogram proves the level.',
    },
    infra21: {
        pt: 'QRS largo (bloqueio de ramo) e PR normal nos conduzidos favorecem bloqueio abaixo do His; só o eletrograma do His (HV longo) prova.',
        en: 'A wide QRS (bundle-branch block) and a normal PR in the conducted beats favour block below the His; only the His electrogram (long HV) proves it.',
    },
    hisExtra: {
        pt: 'Despolarizações do His invisíveis no ECG deixam a junção refratária e imitam BAV; suspeitar com extrassístoles juncionais manifestas. Só o eletrograma do His mostra o H′.',
        en: 'His depolarisations invisible on the ECG leave the junction refractory and mimic AV block; suspect it when manifest junctional extrasystoles are present. Only the His electrogram shows the H′.',
    },
};

/** id → { reading, label_pt, label_en, fig panel, discriminator } for every candidate the families use. */
const C = {
    avnrt_typical: { readingId: 'avnrt', pt: 'TRN típica (lenta–rápida)', en: 'Typical (slow–fast) AVNRT', from: ['fig1', 0], d: D.avnrtTypical },
    avrt: { readingId: 'avrt', pt: 'TRAV ortodrômica', en: 'Orthodromic AVRT', from: ['fig1', 1], d: D.avrt },
    at_short: { readingId: 'at', pt: 'Taquicardia atrial com BAV de 1º grau', en: 'Atrial tachycardia with 1st-degree AV block', from: ['fig1', 2], d: D.atShort },
    jt: { readingId: 'jt', pt: 'Taquicardia juncional', en: 'Junctional tachycardia', from: ['fig1', 3], d: D.jt },
    pjrt: { readingId: 'pjrt', pt: 'Taquicardia juncional reciprocante permanente (PJRT)', en: 'Permanent junctional reciprocating tachycardia (PJRT)', from: ['fig2', 0], d: D.pjrt },
    avnrt_atypical: { readingId: 'avnrt', pt: 'TRN atípica (rápida–lenta)', en: 'Atypical (fast–slow) AVNRT', from: ['fig2', 1], d: D.avnrtAtypical },
    at_long: { readingId: 'at', pt: 'Taquicardia atrial', en: 'Atrial tachycardia', from: ['fig2', 2], d: D.atLong },
    vt: { readingId: 'vt', pt: 'Taquicardia ventricular', en: 'Ventricular tachycardia', from: ['fig3', 0], d: D.vt },
    svt_aberrant: { readingId: 'avnrt', pt: 'TSV com aberrância (TRN com bloqueio de ramo)', en: 'SVT with aberrancy (AVNRT with bundle-branch block)', from: ['fig3', 1], d: D.aberrant },
    avrtAnti: { readingId: 'avrtAnti', pt: 'TRAV antidrômica', en: 'Antidromic AVRT', from: ['fig3', 2], d: D.antidromic },
    avb2_1_nodal: { readingId: 'avb2_1', pt: 'BAV 2:1 no nó AV', en: '2:1 AV block in the AV node', from: ['fig5', 0], d: D.nodal21 },
    avb2_1_infra: { readingId: 'avb2_1', pt: 'BAV 2:1 abaixo do His', en: '2:1 AV block below the His bundle', from: ['fig5', 1], d: D.infra21 },
    hisExtra: { readingId: 'hisExtra', pt: 'Extrassístoles hissianas ocultas (pseudo-BAV 2:1)', en: 'Concealed His extrasystoles (pseudo 2:1 AV block)', from: ['fig5', 2], d: D.hisExtra },
};

/** The candidate ids of each family, in the article's order. */
export const CANDIDATE_FAMILIES = Object.freeze({
    shortRP: Object.freeze(['avnrt_typical', 'avrt', 'at_short', 'jt']),
    longRP: Object.freeze(['pjrt', 'avnrt_atypical', 'at_long']),
    wideQRS: Object.freeze(['vt', 'svt_aberrant', 'avrtAnti']),
    twoToOne: Object.freeze(['avb2_1_nodal', 'avb2_1_infra', 'hisExtra']),
});

const SVT_IDS = new Set(['svt', 'avnrt', 'avrt', 'pjrt', 'at', 'jt', 'ectopicAtrial']);
const WIDE_IDS = new Set(['vt', 'nsvt', 'avrtAnti', 'bbrt', 'atriofascicular', 'svt_aberrant']);
const AV21_IDS = new Set(['avb2_1', 'hisExtra']);

/** The primary reading as { id, mechanism, params, beatConduction } — from a reading id, a mechanism or readingForReport's output. */
function primaryOf(primary) {
    if (!primary) return null;
    if (typeof primary === 'string') return { id: primary, mechanism: readingOf(primary)?.mechanism ?? primary, params: { ...(readingOf(primary)?.params || {}) } };
    const id = primary.readingId ?? primary.id ?? primary.mechanism;
    return { id, mechanism: primary.mechanism ?? readingOf(id)?.mechanism ?? id, params: { ...(primary.params || {}) },
             beatConduction: primary.beatConduction || null };
}

/** Which family a primary reading belongs to on these marks, or null. */
export function candidateFamily(primary, beats = [], atrial = []) {
    const p = primaryOf(primary);
    if (!p) return null;
    const m = measureRhythm(beats, atrial);
    const bc = p.beatConduction?.type ?? p.beatConduction;
    if (AV21_IDS.has(p.id)) return 'twoToOne';
    if (WIDE_IDS.has(p.id)) return 'wideQRS';
    if (SVT_IDS.has(p.id)) {
        // an SVT conducted with a bundle-branch block (the report says so) is a wide-QRS tachycardia
        if (bc && /BBB/.test(bc) && p.id !== 'at' && p.id !== 'ectopicAtrial') return 'wideQRS';
        if (m.RR != null && !m.tachy) return null;                          // ectopic atrial rhythm, junctional escape: no tachycardia
        if (m.relation === '1:1' && m.rpClass === 'long') return 'longRP';
        if (m.relation === '1:1') return 'shortRP';
        // no RP on the marks: the reading's own VA says (a P hidden in the QRS is the shortest RP)
        if (p.id === 'pjrt') return 'longRP';
        if (p.params.VA != null && m.RR && p.params.VA > m.RR / 2) return 'longRP';
        return 'shortRP';
    }
    return null;
}

/** Which candidate of the family the primary is. */
function primaryCandidate(p, family) {
    const bc = p.beatConduction?.type ?? p.beatConduction;
    switch (family) {
        case 'shortRP': return { avnrt: 'avnrt_typical', svt: 'avnrt_typical', avrt: 'avrt', at: 'at_short', ectopicAtrial: 'at_short', jt: 'jt' }[p.id] ?? null;
        case 'longRP': return { avnrt: 'avnrt_atypical', svt: 'avnrt_atypical', pjrt: 'pjrt', at: 'at_long', ectopicAtrial: 'at_long' }[p.id] ?? null;
        case 'wideQRS': return p.id === 'avrtAnti' ? 'avrtAnti' : (SVT_IDS.has(p.id) && bc) || p.id === 'svt_aberrant' ? 'svt_aberrant' : 'vt';
        case 'twoToOne': return p.id === 'hisExtra' ? 'hisExtra' : p.params.blockBelowHis >= 0.5 ? 'avb2_1_infra' : 'avb2_1_nodal';
        default: return null;
    }
}

/**
 * The competing readings of a known diagnosis on these marks, the primary (the answer key's) first.
 * @param primary  a reading id ('avnrt', 'vt', 'avb2_1'…), a mechanism, or readingForReport's output
 *                 ({ readingId, mechanism, params, beatConduction })
 * @param beats    QRS marks [{ id, qrsOnMs, qrsOffMs?, qrsWidthMs?, quality? }]
 * @param atrial   P marks [{ id, tMs }]
 * @param o.conduction  the bundle-branch block of the aberrant reading ('LBBB' by default, as in Figure 3)
 * @returns [{ id, readingId, label_pt, label_en, mechanism, params, tiers, beatConduction, verdict, reasons,
 *             discriminator_pt, discriminator_en, primary }] — [] for a diagnosis with no such differential
 */
export function candidateReadings(primary, beats = [], atrial = [], { conduction = null } = {}) {
    const p = primaryOf(primary);
    const family = candidateFamily(p, beats, atrial);
    if (!family) return [];
    const ids = CANDIDATE_FAMILIES[family].slice();
    const first = primaryCandidate(p, family);
    if (first && ids.includes(first)) { ids.splice(ids.indexOf(first), 1); ids.unshift(first); }
    const pv = plausibility(beats, atrial).verdicts;
    const t = measuredTimings(beats, atrial);
    const bcKey = p.beatConduction?.type ?? p.beatConduction;
    const aberrancy = conduction || (bcKey && /BBB/.test(bcKey) ? bcKey : null) || 'LBBB';
    return ids.map(id => {
        const c = C[id], fp = panel(...c.from);
        const mechanism = fp.mechanism;
        // the panel's preset, the marks' plausible timings, and the measured VA on top (as figurePanels does)
        const measured = plausibleParams(mechanism, beats, atrial).params;
        const params = { ...fp.params, ...measured };
        if (t.VA != null && 'VA' in fp.params) params.VA = t.VA;
        if (t.VA != null && 'ectopicVA' in fp.params) params.ectopicVA = t.VA;
        if (id === 'vt' && t.VA == null) delete params.ectopicVA;       // no 1:1: dissociation, not the figure's 1:1 VA
        const v = pv[mechanism] || { status: 'ok', reasons: [] };
        const known = MECHANISMS.some(x => x.id === mechanism);
        return {
            id, readingId: c.readingId, label_pt: c.pt, label_en: c.en, mechanism, params,
            tiers: id === 'svt_aberrant' && /LAFB|LPFB/.test(aberrancy) ? normalizeTiers([...fp.tiers, 'LAF', 'LPF']) : fp.tiers.slice(),
            beatConduction: id === 'svt_aberrant' ? { type: aberrancy, scope: 'all' } : null,
            verdict: known ? v.status : 'excluded', reasons: v.reasons.slice(),
            discriminator_pt: c.d.pt, discriminator_en: c.d.en, primary: id === first,
        };
    });
}
