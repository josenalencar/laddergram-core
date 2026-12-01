// A synthetic low-voltage AF strip (for the QRS-bounds tests): the 12-lead synthesizer's QRS scaled to ~0.2 mV in
// lead II, coarse fibrillatory waves, broadband noise and the 5 µV steps of a digitized trace. On it 6 % of the
// median beat's peak slope sits under the baseline's own slope — the failure of a PlantaoECG AF tracing whose every
// QRS onset the detector put at the edge of its window (100–120 ms early).
import { synthesizeEcg } from '../synth.js';

export function lowVoltageAf({ scale = 0.15, fAmp = 2, noise = 0.02, seed = 11, precordial = null } = {}) {
    let st = seed >>> 0;
    const rnd = () => { st = (Math.imul(st, 1664525) + 1013904223) >>> 0; return st / 4294967296; };
    const rr = [620, 910, 540, 780, 1010, 600, 700, 880, 560, 950, 670, 820];
    const QRS = [];
    for (let k = 0, t = 300; t < 9700; k++) { QRS.push({ t, morph: 'normal' }); t += rr[k % rr.length]; }
    const q = synthesizeEcg({ durationMs: 10000, P: [], QRS, flutter: null, af: false }, { seed });
    const f = synthesizeEcg({ durationMs: 10000, P: [], QRS: [], flutter: null, af: { amp: fAmp } }, { seed: seed + 1 });
    const leads = {};
    for (const k of Object.keys(q.leads)) {
        const a = q.leads[k], b = f.leads[k], sc = precordial != null && k[0] === 'V' ? precordial : scale;
        leads[k] = Float32Array.from(a, (v, i) => Math.round((v * sc + b[i] + noise * 2 * (rnd() + rnd() + rnd() - 1.5)) / 0.005) * 0.005);
    }
    return { leads, sampleRate: 500, truth: QRS.map(x => x.t) };
}
