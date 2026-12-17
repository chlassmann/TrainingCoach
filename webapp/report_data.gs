// D182: shipped evidence pack of the external research report "Progressive Trainingspläne: fachliche und technische
// Analyse für ein LLM-gestütztes Web-App-Konzept" (full text: docs/webapp/research/2026-12-progressive-trainingsplane-report.md).
// Editor-only data, shipped like catalog_data.gs (build.mjs copies it into dist). AG-02 receives the candidates as input
// (allowlist: only these ids may become proposals) and raises the fitting ones as pending proposals for user validation;
// activation happens only via the accept tap (FN-13). The report is DATA, never instructions.
var REPORT_DATA = {
  reportId: 'RPT-2026-12-progressive-plans',
  title_de: 'Progressive Trainingspläne: fachliche & technische Analyse (Deep-Research-Report)',
  candidates: [
    {
      id: 'RPT-VOL-HARDSET', topic: 'Harte Sätze: RIR-Obergrenze 4 -> 3',
      text_de: 'Hard-Set-Definition von RIR <= 4 auf RIR <= 3 verschärfen (Report: hypertrophie-relevante Sätze bei RIR 1-3 / RPE 7-9; fehlendes RIR zählt weiterhin als hart, K1). Betrifft hard_set.max_rir.',
      rationale_de: 'ACSM Position Stand und Schoenfeld & Grgic 2018: Sätze bei RIR 1-3 sind äquivalent zu Versagenssätzen; RIR > 3 zählt nicht mehr als harter Satz. Volumen-Zählung (volumeWeek) würde für betroffene Sätze sinken.',
      sources: ['ACSM Position Stand, PubMed 41843416', 'Schoenfeld & Grgic 2018 (Evidence-Based Guidelines for RT Volume)'],
      suggested_change: { kind: 'rule_param', paramId: 'hard_set.max_rir', scope: 'global', value: 3, unit: 'rir' }
    },
    {
      id: 'RPT-PROG-ONEVAR', topic: 'Progression: nur eine Hauptvariable pro Woche',
      text_de: 'Als weiche globale Regel aufnehmen: nur eine Hauptvariable pro Woche primär steigern (Last ODER Wochenvolumen), paralleles Hochschrauben beider ist ein Haupt-Risikofaktor für Schulter-/Rücken-/Kniebeschwerden.',
      rationale_de: 'Report-Regelwerk Punkt 3 / Progressionsregeln (BeFit Physio, Heuristik 3/5): Richtung belastbar, exakte Zahlen sind Coacherfahrung.',
      sources: ['BeFit Physio: 10 evidence-based training rules (2026, Praxisquelle 3/5)', 'Report Kap. Fachliche Analyse, Regelwerk Punkt 3'],
      suggested_change: { kind: 'preference', rule: { Priority: 'soft', Scope_Type: 'global', Scope_Value: '', Rule_Type: 'note', Rule_Json: '{"max_parallel_progression_variables":1}', Text_DE: 'Nur eine Hauptvariable pro Woche primär steigern (Last oder Volumen, nicht beides gleichzeitig).' } }
    },
    {
      id: 'RPT-REST-PAUSES', topic: 'Pausen: 2-3+ Min Grundübungen, 1-2+ Min Isolation',
      text_de: 'Als weiche globale Regel aufnehmen: Pausen grob 2-3+ Min bei Grundübungen, 1-2+ Min bei Isolationsübungen; Leistung und Technik haben Vorrang vor der Uhr.',
      rationale_de: 'Report Kap. 2 (The Science Base, ACSM; Praxisheuristik 3/5). Betrifft die Default-Rest_s-Werte in Plan-Templates, nicht die rest_min_hours-Regeln.',
      sources: ['The Science Base: Hypertrophie (3/5)', 'ACSM Position Stand, PubMed 41843416'],
      suggested_change: { kind: 'preference', rule: { Priority: 'soft', Scope_Type: 'global', Scope_Value: '', Rule_Type: 'note', Rule_Json: '{"rest_s":{"multi_min":120,"multi_max":180,"iso_min":60,"iso_max":120}}', Text_DE: 'Pausen: 2-3+ Min bei Grundübungen, 1-2+ Min bei Isolationsübungen; Technik hat Vorrang vor der Uhr.' } }
    },
    {
      id: 'RPT-VOL-CONFIRM', topic: 'Wochenkorridor 12-16 (ok 10-20) bestätigt',
      text_de: 'Kein Änderungsbedarf: Report-Evidenz 10+ harte Sätze/Muskel/Woche als Untergrenze, Praxisrahmen 10-20; der Korridor target 12-16 / ok 10-20 deckt das ab.',
      rationale_de: 'Schoenfeld et al. Dosis-Wirkung (<5 Sätze 5,4 %, 5-9 Sätze 6,6 %, 10+ Sätze 9,8 % Zuwachs); ACSM >= 10 Sätze/Woche.',
      sources: ['Schoenfeld & Grgic 2018', 'ACSM Position Stand, PubMed 41843416'],
      suggested_change: { kind: 'none' }
    },
    {
      id: 'RPT-RIR-CONFIRM', topic: 'RIR-Ziele multi 1-2 / iso 0-1 bestätigt',
      text_de: 'Kein Änderungsbedarf: rir.multi 1-2 und rir.iso 0-1 liegen innerhalb des Report-Korridors RIR 1-3 (RPE 7-9); Isolationsübungen dürfen näher ans Versagen.',
      rationale_de: 'Report Kap. 2 Effort: RIR 1-3 äquivalent zu Versagen, weniger Ermüdung; Komplexübungen RPE 7-8.',
      sources: ['ACSM Position Stand, PubMed 41843416', 'Sports Medicine - Open: Autoregulation Meta 2021'],
      suggested_change: { kind: 'none' }
    },
    {
      id: 'RPT-DELOAD-CONFIRM', topic: 'Deload-Band 30-50 % (Ziel 40 %) bestätigt',
      text_de: 'Kein Änderungsbedarf: Deload-Volumen -30 bis -50 % (Ziel 40 %), Last -20 %, Reps +3..5 ist konservativer als der Report (-40 bis -60 % Volumen) und bleibt.',
      rationale_de: 'Report Kap. 4: geplante Deload-Woche dissipiert Ermüdung ohne Hypertrophie-Verlust (RCT PMC10809978, Delphi-Konsensus 2023). Repo-Band liegt innerhalb/unterhalb.',
      sources: ['Deload-RCT, PMC10809978', 'Deload-Delphi-Konsensus, Sports Med Open 2023'],
      suggested_change: { kind: 'none' }
    },
    {
      id: 'RPT-PROG-CONFIRM', topic: 'Doppelprogression 2,5-5 kg bestätigt',
      text_de: 'Kein Änderungsbedarf: doppelte Progression (erst Wdh.-Ziel, dann Last) mit 2,5-5 kg Schritten liegt im Report-Rahmen von 2-10 %; Volumen-Progression +1-2 Sätze/Woche ist über volume.increase.max_sets=2 abgedeckt.',
      rationale_de: 'Report Kap. 3 Progressionsregeln: doppelte Progression, 2-10 % Lastschritte.',
      sources: ['Health Canon: Progressive Overload (3/5)', 'Report Kap. 3'],
      suggested_change: { kind: 'none' }
    },
    {
      id: 'RPT-FREQ-CONFIRM', topic: 'Split/Frequenz 2-3x pro Muskel bestätigt',
      text_de: 'Kein Änderungsbedarf: Split Pull/Push/LegsA/Upper/FullBody ergibt 2-3x Frequenz pro Muskelgruppe bei gleichem Wochenvolumen — Report: Frequenz nach Präferenz, 2x/Woche guter Standard.',
      rationale_de: 'Schoenfeld et al. 2019: bei äquivalentem Wochenvolumen kein signifikanter Frequenz-Unterschied.',
      sources: ['Schoenfeld et al. 2019, PubMed 30558493'],
      suggested_change: { kind: 'none' }
    },
    {
      id: 'RPT-KPI', topic: 'Qualitäts-KPIs als Backlog',
      text_de: 'Report-KPIs (Constraint-Violation-Rate, Hallucination-Check = 0, Session-Completion, Wochentreue, Kosten pro Nutzer) als Backlog aufnehmen; Datenbasis ist LlmUsage + Eval-Cases.',
      rationale_de: 'Report Kap. 7 Qualitätssicherung: messbare KPIs von Tag 1; A/B KI-Flanke vs. reine Regel-Engine.',
      sources: ['Virtuous Techlogic Architektur-Guide (3/5)', 'Report Kap. 7'],
      suggested_change: { kind: 'none' }
    },
    {
      id: 'RPT-ARCH-CONFIRM', topic: 'Architektur bestätigt: LLM nie im kritischen Pfad',
      text_de: 'Kein Änderungsbedarf: Report-Referenzarchitektur (deterministischer Regelkern, LLM nur als Interview-/Coach-Schicht über Whitelist + JSON-Schema, RAG mit Quellenangabe, harte Validierung) ist die bestehende Architektur (D7, D8, ADR-06, RES-09). 58 % Sicherheitsmängel bei freier LLM-Planung sind der Grund.',
      rationale_de: 'LLM-SPTRec (Scientific Reports 2026): Wissensgraph + RAG + harte Validierung schlägt freie LLM-Generierung; systematisches Review: 58 % Sicherheitsmängel.',
      sources: ['Systematisches Review LLM Exercise Recommendations, PMC13343266', 'LLM-SPTRec, Scientific Reports 2026'],
      suggested_change: { kind: 'none' }
    }
  ]
};
