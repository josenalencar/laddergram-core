# Changelog

## 1.40.0 — 2026-12-01 (Tratado conventions)

- **Every dot filled.** The open-circle-measured / filled-dot-inferred distinction (1.33) is gone from the drawing:
  it is not in the ladder-diagram literature and the Tratado de ECG never used it; what is inferred is said by the
  dashed line. `isMeasured` / `MEASURED_SOURCES` stay as data (export `inferred`); a reader can still make one dot
  hollow (restyle `hollow: true`).
- **Paced, atrial tracking:** the AV of a tracked P (preempted by the paced ventricle, `av-preempted`) is drawn
  solid with the block bar, as any P that stopped in the node — not dashed (dashed stays concealed conduction).
- **Segments:** `segmentCuts: false` leaves out the dashed line where the mechanism changes (default unchanged).

## 1.39.0 — 2026-12-01 (dual AV-nodal response)

- A P the reader gives to two QRS (both beats `pairedAtrialId` = that P) went down both pathways: the first QRS is the
  fast-pathway beat (straight AV, as always), every later one a slow-pathway beat — its AV line drawn wavy from the
  same P (`role: 'av-slow'`), its His and V as any conducted beat. One note: "Dual AV-nodal response (1:2): N P
  conducted twice — down the fast pathway (PR …) and the slow pathway (PR …, wavy)". The slow beats carry the
  interval flag `dual-slow` and are left out of the AH, the conduction pattern and the PR / short-PR notes. Never
  read on its own: a P told to only one beat pairs as before, and plausibility (P4) is unchanged. `egm.js` and
  `features.js` read the slow beat as conducted. (Tratado de ECG, Cap36_Fig08.)

## 1.38.1 — 2026-12-01 (where the strip begins)

- `buildLadder` takes `stripStartMs` (default 0): where the tracing begins on the marks' time axis. The beat(s) read as
  conducted from an atrial event before the strip ('offstrip') are counted from there, and that atrial event is clipped
  there. An editor whose time zero is not the strip's left edge (Lewis Ladder: the first grid click) had every beat
  left of zero read as the strip's first, with its atrial event clipped to 0 — after its own QRS. `ladderPeriods`
  passes it on. Without it nothing changes.
- Tests: the Ashman, PVC and flutter reference strips are synthetic (`test/fixtures/make-synthetic.mjs`, seeded, marks
  only), with the timings the suites test; no file in the package comes from a recorded ECG.

## 1.38.0 — 2026-11-30 (block inside the His)

- A P's `blockedAt` takes `'intraHis'`: the P crosses the node and stops inside the His bundle, as the Mobitz II
  reading draws it (`'His'` stays "below the His"). Kept by `export.js`; the editor's "How far" offers it, and pointing
  at the His tier now means inside the His.
- Below the His with the bundle tiers drawn: the P stops in both branches (in a RBBB the left one is the one that failed).
- Notes: a blocked P the reader placed is named where it was placed, not counted as an AV-node guess; the Mobitz II
  note counts only the blocks the engine read, and says the block is drawn in the His (infranodal).

## 1.37.1 — 2026-11-30 (Wenckebach notes)

- The 1st-degree note gives the baseline PR (the shortest, after each pause) and, under a Wenckebach, how far it
  lengthens before the blocked P — not "PR up to" the end of the progression.
- One Wenckebach note for all its blocked P, with the N:(N−1) of each complete cycle; a block whose run starts at the
  strip's start (too short to show the progression) is that same block, its cycle cut by the strip, not an
  unexplained P. `groupRatio` (rhythm.js) skips the first run, which began before the strip.
- `measureIntervals`: a detector P under 20 ms from the strip's start gives no PR (flag `p-at-strip-start`), with a note.

## 1.37.0 — 2026-11-30 (AV dissociation anchor)

- `anchor.js`: mode `'D'` for a ventricular reading (VT, AIVR, ventricular escape, NSVT) — the atria on a regular grid
  of their own, independent of the QRS: cycle `anchor.AA`, else the cycle of the reader's P marks (two suffice), else
  the found P when regular; phase `anchor.phaseMs`, else the reader's first P. Marks `role: 'P'`, `anchor: 'D'`; the
  reader's P near a grid point stay his. No cycle → nothing written and a note asks for it.
- `engine.js` VT builder draws the D-anchored P (as the report-inferred dissociated ones); `export.js` keeps `anchor: 'D'`.

## 1.36.1 — 2026-11-30 (VT reading on supraventricular marks)

- `vt`: the run's dominant beat is ventricular whatever its width in the lead and whatever bundle-branch label a
  supraventricular reading gave it (a report of SVT + RBBB labelled every beat, so a VT candidate drew a junctional
  focus on each). Only a beat set to another focus, a fusion / capture, an atrial-origin beat, or one clearly narrower
  than the run (< 85 % of its median width) is not.

## 1.36.0 — 2026-11-29 (atrial anchoring: a fixed VA or a fixed AV + atrial cycle writes the atrial marks)

- New module `anchor.js` (`laddergram-core/anchor`). `anchorAtrial({ beats, atrial, reading, anchor, params, durationMs })`
  writes the atrial marks of a regular rhythm from the QRS and one relation, so the marks are what the ladder draws:
  - `'V'` fixed VA — one retrograde P per QRS at QRS onset + VA (`role: 'retroP'`, `beatId`): AVNRT, orthodromic AVRT,
    PJRT, junctional tachycardia / escape, antidromic AVRT, atriofascicular; VT / AIVR / ventricular escape only with an
    explicit VA (1:1 retrograde conduction).
  - `'A'` fixed AV + atrial cycle — the conducted wave of each QRS at QRS onset − AV (`conducts`, the QRS paired with it),
    the blocked ones evenly between consecutive conducted ones at the A–A cycle (`blocked`), so 2:1 / 4:1 / variable
    conduction falls out of one grid: flutter (F waves; sets `fWaveMs` / `fPhaseMs`), atrial tachycardia, 2:1 AV block
    (N:1 = 2 by default), Mobitz II, high-grade, 1st-degree, sinus.
  - never anchored (`NOT_ANCHORED`): Wenckebach (the PR grows), AF, complete block, PVC / NSVT, His extrasystoles,
    pre-excitation, BBRT, the pacemaker readings.
  Written marks have `source: 'anchor'` (not measured: drawn as a hollow diamond, basis inferred in the features, never
  confirming a report). Your marks (`source: 'user'`) stay as per-beat exceptions; a found wave (engine / auto /
  imported) within 40 ms of where the anchor puts one stays measured; every other atrial mark is replaced. Missing
  values: your marks (`suggestVA`, new `suggestAV`), then the params, then defaults. Pure and idempotent.
  `anchorModeOf(reading, anchor)`, `anchorInput(input)` (re-anchor a saved file from `params.anchor`), `isAnchorMark`.
- The re-entry builders (AVNRT, AVRT / PJRT, junctional tachycardia) draw a beat at YOUR retrograde P when you moved it
  (a `user` mark named `retroP` for that beat); every other beat at the VA, as before.
- `export.js` keeps `role: 'retroP'`, `anchor`, the retrograde P's `beatId`, `conducts` / `blocked`; `params.anchor`
  travels with the params.
- `extractFeatures` → `relations.counts.fMarks` (F waves found on the tracing) and `counts.anchoredP`; anchored marks are
  `inferred` wherever `source: 'inferred'` was.
- `render.js`: anchored marks drawn with a hollow diamond handle and a long-dash line.

## 1.35.6 — 2026-11-29 (pacing: a stated mode, AS markers for sensed P, the marker channel as features)

- New param `pacingMode` (1 AAI, 2 VVI, 3 DDD; null = read from the paced marks, as before) and exports
  `PACING_MODES` / `PACING_MODE_CODE`. `readPacing` returns the stated mode when set (`forcedMode`, `readMode` alongside),
  so a dual-chamber device fully inhibited (AS–VS: no paced mark) still draws a DDD PM row.
- The PM row marks AS on a sensed P conducted to the own QRS (dual chamber, inhibited), not only on a tracked one;
  `ladder.pacing` gains `modeBasis` / `lriBasis` / `aviBasis` ('stated' | 'measured') and `sensedConducted`.
- `plausibility(beats, atrial, params)`: with a stated `pacingMode` the paced reading is a caution, not excluded, when
  no mark is flagged paced.
- `extractFeatures` → `pacing` on the paced reading: per QRS the device's markers `{ beat, a: 'AP'|'AS'|null,
  v: 'VP'|'VS', p?, pattern }`, `patterns` counts (AS-VP…), mode and its basis, tracking, AVI / LRI with basis,
  PVARP / VRP (assumed), nAP / nAS / nVP / nVS. No malfunction is read.

## 1.35.5 — 2026-11-29 (flutter F grid as marks; the atrial wave hidden halfway; Ashman trusts the report)

- Flutter: the fitted F grid is no longer lost on save. New `materializeFlutter({ beats, atrial, params, durationMs })`
  turns every F wave of the grid into an atrial mark: your F marks (and the detector's) stay, tagged `role: 'F'`; a
  found wave on a slot becomes that F; each empty slot gets an inferred F (`source: 'inferred'`, `role: 'F'`), keeping
  the id of the inferred F that was there before, so a QRS paired with it (`pairedAtrialId`) stays paired. Found "P"
  off the grid are dropped (the engine never drew them). `flutterGrid` (exported) gives each drawn F the id of the
  mark on its slot; a drawn F carries the mark's source (hollow when measured, filled when inferred).
- New param `fFitted`: `fWaveMs`/`fPhaseMs` saved as the fit to the F marks. `buildLadder` re-fits from the marks when
  they define a cycle and uses the saved values when they do not (a server rebuilding from the file, marks lost).
  Without `fFitted`, `fWaveMs` stays an override.
- `fitFlutter` numbers each mark from the gap to the previous one (was: from the first mark), so a cycle estimate a few
  ms off no longer misnumbers marks far along the strip.
- New `inferMidwayAtrial({ beats, atrial, durationMs })`: one atrial wave per QRS on a regular rhythm in a 2:1 reading →
  an inferred mark halfway (`role: 'mid'`), idempotent. `MIDWAY_NOTE` ("onda atrial inferida no meio do ciclo (2:1):
  escondida no QRS/T") is added to the notes of a 2:1 flutter with inferred F and of any ladder with a 'mid' wave.
- New `conductingChoices({ beat, atrial, mechanism })`: the waves a QRS can name as the one that conducted it
  ("F at X ms · FR Y" in flutter, inferred flagged).
- Export keeps an atrial mark's `role` ('F' or 'mid'). The renderer draws an inferred mark on the strip dashed with a
  hollow handle; it is selectable like any mark.
- Relations: in flutter the F a QRS names (`pairedAtrialId`) wins over the ¾-cycle rule; inferred F keep basis
  'inferred'.
- Ashman: new `ashmanConduction(beat)` — the conduction chosen for the beat (RBBB, LBBB, LAFB, LPFB, combinations), RBBB
  by default. Nothing suggests Ashman when the report does not cite it.
- New suite `test/flutter-grid.test.mjs` (synthetic 2:1 flutter with every other F marked; a saved file (now synthetic, `flutter-synthetic`) as a
  marks-only fixture).
## 1.35.4 — 2026-11-29 (QRS bounds on a small, noisy QRS)

- `detectMarks`: the median beat's QRS onset/offset walk no longer runs to the edge of its window on a small QRS over
  a busy baseline (low voltage with fibrillatory waves or digitizer noise), where 6 % of the peak slope sits under the
  noise and no stretch is ever flat — that put every onset 160 ms before its R (onsets 100–120 ms early, widths
  ≈ 240 ms). When the 6 % walk reaches an edge, that side only is redone at max(6 %, the baseline's own slope:
  median + 3 × MAD of |d| over the first 60 ms of the window), walking from the steepest sample within 60 ms of R (the
  R peak's own slope is ~0); if an edge is still reached the level is raised to 10–25 % of the peak, and failing that
  the bound is capped at 50 ms before / 70 ms after R with a note. Strips where 6 % finds its flat stretch (every
  normal-voltage synthetic strip) are unchanged to the sample. New result field `qrsLevel`
  ('slope' | 'noise' | 'raised' | 'capped'; 'edge' with `noiseFloor: false`). Option `noiseFloor: false` keeps the
  1.35.3 bounds for a caller whose rules were tuned on them (the ecg-vcg-viewer rhythm detector).
- Export: an optional per-beat `qrsSource` ('delineator' | 'detector') — where a host took the QRS onset/offset
  from — is written and read back; any other value is dropped.

## 1.35.3 — 2026-11-29 (Ashman: a wide QRS after a long–short cycle)

- New `ashmanCandidates(beats, { mechanism })` (features.js, pure): a QRS is a candidate when it is wide (≥ 120 ms and
  ≥ 1.3 × the strip's own median width — on a baseline bundle-branch block every conducted QRS is that wide and none is
  aberrant), the cycle before it is long (≥ 1.15 × the median RR, or in the longest third and clearly above the median)
  and its coupling is short (≤ 0.75 of that long cycle). Each cycle test allows the ±40 ms a mark is trusted to
  (`RELATION_TOLERANCES.ashmanTolMs`). Only in irregular supraventricular rhythms (`ASHMAN_MECHANISMS`: afib, flutter,
  at, ectopicAtrial, avnodal; never afibPre). Output `[{ beatId, ratioBand: 'marked' (≤ 0.65) | 'moderate',
  longCycleRank }]`, no milliseconds. Morphology is not read; the origin drawn does not matter (a beat drawn as a PVC is
  a candidate too).
- `extractFeatures`: per-beat flag `ashman` (a conducted beat with a branch block in its conduction that is a
  candidate); `relations.aberrancy` `[{ beat, conduction, longShort, ratioBand }]` for conducted beats whose branch
  block the strip's dominant conduction does not have (a baseline RBBB on every beat is not listed);
  `relations.ashmanCandidates` `[{ beat, origin, ratioBand, longCycleRank }]` whatever the beat was drawn as. Both
  measured-basis. Vocabularies: `FEATURE_VOCABULARY.flags` + 'ashman', `RELATION_VOCABULARY.ratioBand`, `.longShort`.
- New suite `test/ashman.test.mjs` on two reference strips (fixtures, marks only; now synthetic): `ashman-synthetic` (AF, the
  15th QRS 212 ms after RR ≈ 670 → 398 ms, conducted with the RBB blocked) and its contrast `pvc-synthetic` (AF with a
  baseline RBBB, a ventricular extrasystole after a short cycle: no candidate). Jitter ±20 / ±40 ms (50 seeds): the
  candidate set and the flag hold on every seed.

## 1.35.2 — 2026-11-29 (a beat conducted from the atria; 'offstrip' only at the strip start)

- Fix: `'offstrip'` is for the first beat(s) only — QRS onset before the strip's AV conduction time (median PR, or FR in
  flutter, else PA + 80 + HV; always the typical PR in AF) + 40 ms, and no atrial mark before it. In AF and flutter (no P
  marks) the old editor rule offered it on every beat, and choosing it mid-strip drew a dashed A-tier line in the middle
  of the strip. New `stripConductionMs`, `offstripCandidates`, `OFFSTRIP_MARGIN_MS`. A saved mid-strip `'offstrip'` is
  read as `'atrial'` (`resolveBeatOrigins`, also applied by the editor on load); no dashed A line is drawn mid-strip.
- New beat origin `'atrial'` (`isAtrialOrigin`, `ATRIAL_ORIGIN_READINGS` = avnodal, pvc, at, hisExtra, wpw, afib,
  afibPre, flutter): conducted from the atria whatever the detector called it — no focus, a PVC label overruled, a wide
  QRS drawn conducted (its conduction as chosen; with none, a note says the aberrancy is not drawn). It takes the P that
  fits (sinus-type) or the latest f / F wave that can cross the node; with none on the tracing an atrial event is
  inferred at the strip's PR (`p-inferred`, solid, filled). Ignored in avb3, vt, paced and the circuits.
- Export / import keep `'atrial'` (ORIGINS, cleanBeats). `extractFeatures`: such a beat is sinus / atrial_fibrillation /
  atrial_flutter / atrial_focus, conducted, `pBasis: 'inferred'` when its P was inferred, `aberrant` when wide;
  `relations.sources` gains `P_inferred` (basis 'inferred').
- `beatOriginChoices` (pure): the editor's Origin options per beat and mechanism, with `atrialOriginLabel` —
  "atrial (conduzido da FA / do flutter / da P)". New suite `test/atrial-origin.test.mjs`.

## 1.35.1 — 2026-11-29 (the first beat's atrial event before the strip)

- New beat origin `'offstrip'`: a conducted beat whose atrial event (P, f or F wave) happened before the tracing began. Drawn as a dashed A-tier line at the strip edge with an inferred event, then AV → His → V; no junctional asterisk. Default for the leading unconducted beat(s) of conducted mechanisms (avnodal, pvc, at, hisExtra, wpw, afib, afibPre, flutter) when the atrial event would fall at or before the strip start; jt, vt, avb3, paced and circuits unchanged; an explicit focus wins.
- `extractFeatures`: `p_before_strip` comes from the engine's offstrip mark; `relations.sources` gains `P_offstrip` (basis 'inferred').
- Editor (ecgdante laddergram): Origem → "atrial, antes do traçado (não visível)".

## 1.35.0 — 2026-11-29 (relations: the ladder as topology)

Plausibility unchanged (P4).

- **`extractFeatures(…).relations`** (additive): the ladder as relations, not milliseconds — `pSequence` (P fates
  C / B / H / R / D / O / ?), `links` (per P: the QRS it conducted or came back from, its fate, basis measured /
  inferred, premature, concealed), `sources` (per QRS: `P<n>`, a focus, re-entry, paced, fusion, capture, flutter,
  fibrillation), `avRatio`, `groups` and `periodicity` ("4:3, 4:3, 5:4"), `prTrend` per group,
  `prIncreasesBeforeBlock`, `prFixedAroundBlocks`, `ppRegular`, `rrRegular`, `rpVsPr`, `premature`, `pauses`,
  `dissociation`, `counts`, `bands` (PR, QRS), `blockLevel`, a `basis` per relation (measured / includes_inferred /
  assumed) and a `confidence`. `RELATION_TOLERANCES`, `RELATION_VOCABULARY`; `extractFeatures` takes `{ competing }`.
- **Jitter-robust by definition.** New suite `test/relations-robustness.test.mjs`: every synthetic example with marks
  (36, with a flutter of variable block), marks jittered by seeded ±20 / ±40 ms (50 seeds), keeps the same relations on
  100 % / ≥ 95 % of seeds (all reach 100 % / ≥ 96 %). What made that hold: which QRS a P precedes or follows is read
  as order, not distance (a P after the last QRS is open; a P in the cycle of a QRS the ladder sends back is its
  retrograde P; a conducted rhythm's QRS left without a P by the PRmin window takes the P right before it); the PR
  trend is pooled over the groups (a single group leaves the strip's verdict only by ≥ 120 ms against it), since a
  ΔPR is a difference of four marks; regularity is "≥ 80 % within max(15 %, 80 ms) of the median", not CV ≤ 10 %;
  prematurity also needs ≥ 100 ms; flutter's conducted F is the last F ≥ ¾ cycle before the QRS; VT with 1:1 VA is
  read from one P per cycle at a steady RP.
- **Engine (paced):** `readPacing` also calls the device tracking when ≥ 3 AV delays, before ≥ 80 % of the paced QRS,
  sit ≥ 80 % within 80 ms of their median (the 50 ms spread alone failed DDD on marks moved by 20 ms). Drawings of the
  existing fixtures unchanged.

## 1.34.2 — 2026-11-29

- `extractFeatures`: the first beat of a conducted rhythm whose P fell before the strip began is `sinus` (or `atrial_focus` in AT) with the new flag `p_before_strip`, no longer `junctional`.

## 1.34.1 — 2026-11-29 (forced ladder)

- `buildRhythmLadder(leads, fs, report, { force })` draws plain sinus and 1st-degree block when an importer asks for the case's ladder; `readingForReport` maps them to `avnodal` / `avb1` (`reportHasLadder` still keeps them out by default). Pacing and the rhythms with no model stay out.

## 1.34.0 — 2026-11-29 (the competing readings, and the ladder as data)

Plausibility unchanged (P4).

- **`candidates.js` — `candidateReadings(primary, beats, atrial)`.** The article's differential panels (LLD review,
  Figures 1, 2, 3, 5) on any marks: short-RP SVT, long-RP SVT, wide-QRS tachycardia and 2:1 AV block, the answer
  key's reading first. Each candidate takes its tiers and preset from the figure, the plausible timings and the
  measured VA from the marks, the verdict from `plausibility` (never a second rule set) and a short discriminator in
  Portuguese and English quoting the article's clues (RP ≤ 70 ms in V1, the 90 ms cut-off, pseudo-S / r′, "only the
  His electrogram proves the level"). The surface ECG favours a reading; no text says it proves a circuit.
  `candidateFamily`, `CANDIDATE_FAMILIES`.
- **`features.js` — `extractFeatures(ladder, beats, atrial, { readingId })`.** Per beat: n, tS, origin (sinus, atrial
  focus, flutter, fibrillation, re-entry, junctional, ventricular, paced, fusion, capture), conducted, blockLevel of
  the drop before it, retrograde, prMs / rrMs / vaMs / rpMs, pattern (Wenckebach, 2:1, Mobitz II,
  compensatory / non-compensatory pause, interpolated, premature, escape) and flags. Per P wave: its fate (conducted,
  blocked_av, blocked_his, retrograde, dissociated, open, not_drawn), inferred, premature, afterEctopic. Read off the
  drawn ladder, JSON and stable; the ladder's `intervals[].flags` (empty until now) get the same flags.
- **VT keeps inferred P waves.** A P mark with `source: 'inferred'` (placed by a caller from the diagnosis, e.g. the
  dissociated P a report of VT implies) is drawn in VT like a reader's mark; the delineator's P waves are still
  ignored there. It is drawn filled (not measured on the tracing).

## 1.33.0 — 2026-11-24 (an onset on the tracing is an open circle, whoever placed it)

Plausibility unchanged (P4).

- **Open = measured, filled = inferred, as stated.** A ladder dot was drawn open only when the reader had placed its
  mark (`source === 'user'`); an onset the delineator (`auto`) or the rhythm detector (`engine`) found on the same
  tracing was drawn filled, as if the ladder had inferred it. On a strip with both, one kind of activation read as two
  (one tracing: 4 of 12 P and 3 of 9 QRS filled). The dot now says what the renderer and the Lewis Ladder footer
  say it does: open when it stands on an onset found on the tracing (`isMeasured`, `MEASURED_SOURCES`: user, auto,
  engine, imported), filled when the engine worked it out (`derived`) or the onset is only estimated. Who placed a
  mark stays on its handle on the strip (hollow / filled / hatched). `render.js` and `layoutLadder` (`inferred`) use
  the same rule; a reader's own `hollow` restyle still wins.
- Figures 0–5 and the EP figures (goldens) are unchanged: their marks are the reader's.

## 1.32.0 — 2026-11-24 (where a beat that nothing conducted arose)

Plausibility unchanged (P4).

- **`focus: 'junctional' | 'ventricular'`** — a new per-beat answer (`FOCI`, labels in `FOCUS_LABELS`, read with
  `focusOf`): the beat arose at a junctional focus (the His, or low in the AV junction when the His is not drawn) or
  a ventricular one. Until now the engine read it off the QRS alone — a PVC or a wide QRS no bundle-branch block
  explains was ventricular, anything else junctional — so a narrow ventricular beat (or a wide junctional one) could
  not be drawn as such. Giving a focus also says no P conducted the beat (pairing treats it as `noConductedP`). It
  wins over the width and over `quality: 'pvc'`; a junctional beat keeps its bundle-branch block, and a beat at a
  focus is never over the accessory pathway.
- Honoured by every reading that draws a beat on its own from a focus (`FOCUS_READINGS`: `avnodal`, `pvc`, `at`,
  `hisExtra`, `wpw`, `afib`, `afibPre`, `vt`, `avb3`, `flutter`, `paced`). The circuits and junctional tachycardia
  draw every beat from the circuit or the focus and ignore it.
- `afib` / `afibPre`: a beat given a focus is drawn from it, not conducted from an f wave.
- `avb3`: the plausible block level follows the escape's given focus (ventricular → below the His, junctional → the
  AV node) before its width; the escape notes stop calling a beat narrow or wide when the width did not decide it.
- The file keeps `focus` (`toLaddergramJson` / `fromLaddergramJson`; an unknown value is dropped).
- Figures 0–5 (goldens) are unchanged.

## 1.31.1 — 2026-11-24 (Wenckebach drawn with straight lines)

Plausibility unchanged (P4).

- **No bow on AV lines.** A P inside a Wenckebach run used to bow its AV line by 0.15 × (its AH − the shortest AH
  on the strip) px. On a long AH this grew into a half-circle (54 px on a PR 522 ms) that read as
  a wave waiting at the bottom of the node, and 1.31.0 made the yardstick worse by letting a beat over the
  pathway (assumed AH, not measured) be the shortest. Every AV line is now straight: the slope across the AV
  tier is the AH, so a Wenckebach run shows as lines growing longer and shallower — the textbook figure.
- The AH a blocked P is drawn crossing the node with (block below the His) is the median of the measured AHs
  only; a beat over the pathway is not part of it.
- Figures 0–5 (goldens) are unchanged; the synthetic Wenckebach examples lose their bows.

## 1.31.0 — 2026-11-23 (a beat conducted over the accessory pathway)

Plausibility unchanged (P4).

- **`conduction: 'AP'`** — a new per-beat conduction (`CONDUCTIONS`, label in `CONDUCTION_LABELS`): the beat reached
  the ventricle over an accessory pathway. Drawn as the sinus-with-pre-excitation reading draws a pre-excited beat —
  the orange AP from its P onset to the delta wave, and the nodal wave (P + PA + `preAH` = His) fusing with it when
  it arrives after the delta wave (`preExcitedBeat`, now shared by `wpw`). Honoured by every reading in which a marked
  P conducts (`avnodal`, `at`, `pvc`, `hisExtra`), by `wpw` (drawn pre-excited even when the assumed AH says the node
  would win: a caution says what to change) and by `afib` / `afibPre` (over the pathway; in `afibPre` a wide beat
  given a bundle-branch block now goes over the node). `AP_BEAT_READINGS` lists them; any other reading leaves the
  beat as it was and says why (`ap-not-drawn`). Needs no bundle-branch tiers.
- Pairing: a beat set over the pathway pairs with a P down to `PR_FLOOR_MS`, the short PR of pre-excitation.
- Its PR is the P-to-delta interval: `intervals[].AHms` is null for it, it does not count as a short PR or as an
  unexplained wide QRS, and the Wenckebach / Mobitz II classifier reads its nodal AH as `preAH`.
- The EP view's static figure draws its ventricle pre-excited (from the `ap-ante` path, as before); the live heart
  does not model per-beat antegrade pathway conduction.
- `CHAINED_READINGS` exported (the readings where which P conducted a beat is the reader's to say), so the two
  editors stop keeping their own copy.

## 1.30.0 — 2026-10-21 (sinus node disease, Tratado Cap. 40)

The sinus node as the book draws it; plausibility unchanged (P4).

- **Explicit sinus node** — `buildLadder({ …, sn: [{ tMs, exit, sact? }] })` (and `SN: [{ t, exit, sact }]` in a
  synthetic timeline, carried by `figureMarkers`) draws every discharge exactly as given: one that exits to the P at
  t + sact, one that does not as a blocked discharge on the SN tier. `explicitSinusNode` is the matcher.
- **`snCycleMs`** — a node faster than the P waves: the discharges of that clock between two P are blocked. Persistent
  2:1 SA block, the same ECG as a sinus bradycardia at half the rate, a different ladder (no pause to detect).
- **SA Wenckebach on one clock** — `sinoatrialPattern` type I no longer recomputes the sinus cycle per group nor falls
  back to the plain SA time: one regular clock fitted through the group starts, the SA conduction growing in each group,
  one dropped discharge per pause (`clock: { cycleMs, phaseMs, fits, sactMs }`).
- **Exit sites** — a P may carry `exitSite` (`superior`, `mid`, `inferior`, `cs`): its dot sits high or low on the SN
  tier, a `cs` P is an atrial focus low in A; synth.js draws the matching P (inferior and CS negative in II, III, aVF);
  the EP view starts an inferior exit low on the crista (`lowCrista`), a CS one at the ostium (wandering pacemaker).
- **synth.js** — `af: { fromMs, toMs, amp? }` (fibrillation over one stretch: tachy-brady), `snClock` (a sinus clock
  with an SA-time pattern, `null` = no exit) written out by `expandTimeline`.
- **EP view** — the **SNE** catheter (sinus node electrogram, opt-in like RB/LB, a new channel appended last so every
  earlier figure's jitter is unchanged): the node's slow upstroke at each discharge, blocked ones included, with the
  atrial electrogram after it only when the impulse left. The schedule always holds the SN tier; the live recorder's
  sinus node writes its discharges too.
- **File** — `toLaddergramJson({ sn })` / `fromLaddergramJson().sn` (`cleanSn`), and each P's `exitSite`, travel in the
  ecgdante-laddergram JSON: an edited ladder reopens with its sinus node and its exit sites.

## 1.29.0 — 2026-10-16 (plausibility P4)

Four readings for the Tratado de ECG (Caps. 37 and 39), with the EP view's bundle-branch catheters:

- **`wpw`** — sinus rhythm with ventricular pre-excitation: each P reaches the ventricle over the pathway (orange
  AP, P onset → delta wave) and over the node and His (P + PA + `preAH` = His); the nodal wave arrives after the
  delta wave (fusion; H-delta short or negative, Castellanos 1975). Intermittent: `preExcited: false` on a beat.
- **`afibPre`** — pre-excited AF: wide QRS over the pathway, narrow over the node; the shortest pre-excited RR is
  reported, a warning at ≤ 250 ms (Klein 1979).
- **`atriofascicular`** — Mahaim tachycardia: antidromic down a decremental (wavy) pathway into the right bundle
  (Tchou 1988), back up the RB to the His `afVhMs` 16 ms after the QRS (Ozcan 2021), the node, the atrium.
- **`bbrt`** — bundle-branch re-entry: down the RBB, across the septum (`septMs`), up the LBB to the bifurcation
  (`bbrtType` 1: the reverse); a His before every QRS at the HV of the tachycardia (typical 80 ms); P waves
  dissociated (Caceres 1989; Mazur 2005).
- **EP view**: catheters **RB** and **LB** (bundle-branch potentials, own rows), off by default — every EP figure
  drawn before is unchanged; placing one adds the RBB / LBB tiers to the schedule. HV may be negative (pre-excitation).
- `rhythm.js`: rules for the four readings (P4); `suggestReading` never suggests them; the viewer's rhythm detector
  skips them; every other verdict is P3's. `READINGS`, `REFERENCES` (klein1979, castellanos1975, tchou1988,
  ozcan2021, caceres1989, mazur2005), live heart: not supported for these four.

## 1.28.0 — 2026-10-16 (plausibility P3)

**The RP rule reads a surface RP.** An audit of the literature for the Tratado de ECG (Cap. 31) found that the
rule applied an intracardiac number to the surface ECG and used it to exclude: 70 ms is the VA to the earliest or
septal atrial electrogram (Benditt 1979; Knight 2000; ESC 2019); the surface cut-off is 90 ms (ESC 2019, after
Letsas 2010; Shi 2025, 200 EP-proven SVT: RP ≤ 90 ms in V1, sensitivity 97.2 %, specificity 96.6 % for typical
AVNRT); and a VA under 70 ms is recorded in orthodromic AVRT (13 % of 495 children, the shortest 50 ms, Ceresnak
2015; 8 of 46 adults with a left-sided pathway, Nagashima 2016).

| surface RP (1:1, RP < PR) | 1.27 | 1.28 |
|---|---|---|
| < 50 ms | AVRT excluded; AVNRT suggested | unchanged |
| 50–70 ms | AVRT excluded | AVRT a caution (unlikely, not excluded); AVNRT suggested |
| 70–90 ms | AVNRT a caution; **AVRT suggested** | AVRT a caution; **AVNRT suggested** |
| > 90 ms | AVNRT a caution; AVRT suggested | unchanged (cut-off 90, was 70) |

Suggestions say "favoured", name the surface RP and that the EP study decides. The drawing's notes follow:
an AVRT drawn with VA < 50 ms keeps the warning `va-too-short-for-ap`, 50–70 ms gets the caution
`va-short-for-ap`; an AVNRT drawn with VA ≤ 90 ms is typical (the caution `va-ambiguous` starts above 90). No
drawing changes; the golden fixture differs only in Figure 1A's claim (VA 80 AVNRT: typical, no longer a caution).
`REFERENCES` gains esc2019, shi2025, ceresnak2015.

## 1.27.1 — 2026-10-04 (plausibility P2.1)

`rankReadings` names a 1st-degree AV block at a measured PR > 200 ms (the definition: PR > 200 ms), with or
without a detector's evidence; P2 required > 210 ms when evidence was passed. The PR must still be measured
(the caller's `evidence.prMs`, else the marks' own), never one the ladder filled in at an averaged PR.

## 1.27.0 — 2026-10-01 (plausibility P2)

The plausibility rules become a versioned component of their own (`PLAUSIBILITY_VERSION`, P1 → P2), stamped
into every ladder (`ladder.engine.plausibility`) and every exported file beside `ENGINE_VERSION`.

**Named readings.** `rhythm.js` `READINGS`: every reading the ladder can be asked to draw, by name. A reading is
a mechanism and, for the subtypes, the parameters and tiers that make the drawing say it:

- AV block: 1st degree, Mobitz I (Wenckebach), Mobitz II (blocked below the His), 2:1, high-grade, complete;
- sinoatrial exit block type I (SA Wenckebach) and type II, drawn on the SN tier;
- atrial flutter with its conduction ratio, ectopic atrial rhythm;
- junctional escape, accelerated idioventricular rhythm, ventricular escape (the junctional and ventricular foci,
  named by their rate), non-sustained VT (a run of ectopic beats among sinus ones);
- AAI, VVI, DDD / VDD pacing, with the new PM tier.

The id of a mechanism's plain reading is the mechanism's own id, so files and menus that only know mechanisms
keep working.

**Ranking.** `rankReadings(beats, atrial, { params, evidence })` ranks every reading: the marks' verdict on its
mechanism first (an excluded mechanism ranks last whatever else is said), P1's suggestion, then what P1 does not
name — `avConduction` (the engine's own Wenckebach / Mobitz II / 2:1 classification, plus runs of blocked P,
dissociation, a long PR; P waves an ectopic beat hides are not AV block), `saConduction` (`sinoatrialPattern`: a
pause of exactly two or three P–P, or one shorter than two P–P after shortening cycles; never on a pause with a
QRS inside it, nor a single pause on a strip with PACs), `flutterConduction` (the F–F fit and the ratio),
`readPacing` (the device's mode, lower rate, AV delay), the rate that names a focus. Optionally a rhythm
detector's `evidence` — the reading it called, alternatives, secondary findings, atrial activity, pacing mode,
segments — adds to the ranking; evidence never excludes, and counts for less on a reading the marks caution
against.

**P1 unchanged without evidence.** `plausibility(beats, atrial, params)` gives exactly the 1.26.1 verdicts
(`test/fixtures/p1-verdicts.json`, every scenario, true and detected marks); with a fourth argument, `evidence`,
it adds the detector's reasons and cautions. `suggestReading` additionally names a slow regular rhythm with no P
marked as a junctional (narrow) or ventricular (wide) focus.

**Engine.**
- `TIER_CATALOG.PM`: the pacemaker's timing row (under V). In the paced reading it draws the device's events
  (AP / AS above, VP / VS below) and the intervals it timed: AV delay, V–A, and in VVI the lower rate interval,
  each labelled once. Other readings leave it empty.
- `readPacing(beats, atrial, params)`: the device read from the marks (the paced reading's own logic, now shared).
- `saBlock` parameter (sinus / AV conduction, needs the SN tier): 1 = SA exit block type I, 2 = type II — the
  sinus node is drawn on its own cycle and the discharge that did not exit stops inside the SN tier.
- `sinoatrialPattern(atrial)`: the SA exit block arithmetic (pauses, basic cycle, sinus discharges).
- Segments: `buildLadder({ …, segments: [{ fromMs, toMs, mechanism, params?, label? }] })` draws a strip read as
  more than one rhythm, each stretch with its own mechanism, a dashed line where it changes; `cleanSegments`.
- `ladder.conduction` exposes the AV conduction pattern the drawing used.
- Flutter fits the F marks a detector placed (`source: 'engine'`) as well as the user's.
- The VT and junctional drawings name themselves by their rate (accelerated idioventricular / ventricular
  escape; accelerated junctional / junctional escape).

**Export.** The generator's JSON keeps a mark's `origin` (paced, capture, fusion — the paced flag was dropped
before), the `segments`, the named `reading`, and the engine stamp.

**Render.** A mark a detector placed (`source: 'engine'`) is drawn with a dashed, half-filled handle.

## 1.26.1 — 2026-09-22

Last release before the changelog; see the Zenodo record for its archive.
