# Progressive Trainingspläne: fachliche und technische Analyse für ein LLM-gestütztes Web-App-Konzept

**Adressat:** Coach mit Spezialisierung auf ganzheitliches Fitnessstudio-Training (Ziel: gezielter Muskelaufbau), der zugleich Softwareentwickler von Webanwendungen ist.
**Ziel des Dokuments:** (1) fachlich fundiert erklären, was progressive Trainingspläne sind und welche Evidenz hinter den Steuerungsvariablen steckt; (2) diese Erkenntnisse in ein Softwarekonzept übersetzen, das LLMs sowohl als Entwicklungswerkzeug als auch im Produkt (Planerstellung und Trainingsbegleitung) einsetzt; (3) die Ergebnisse reflektieren und auf Belastbarkeit prüfen.

---

## Fragestellung

* Was sind progressive Trainingspläne im Kontext von Muskelaufbau (Hypertrophie), und welche Variablen steuern den Fortschritt evidenzbasiert?
* Wie lassen sich diese Regeln in eine Webanwendung übersetzen, wobei ein LLM die Planerstellung, die Trainingsbegleitung und die Kommunikation übernimmt?
* Welche Architektur-, Sicherheits- und Qualitätsanforderungen ergeben sich, wenn LLMs Gesundheitsbezug haben (Verletzungs- und Übertrainingsrisiko)?
* Wo ist die Evidenz solide, wo dünn oder umstritten?

---

## Executive Summary (rangierte Kernaussagen)

1. **Progressiver overload ist der Mechanismus, Periodisierung ist die Verpackung.** Die biologische Anpassung entsteht durch eine über die Zeit ansteigende, nahe ans Muskelversagen heranreichende Belastung; das konkrete Periodisierungsmodell (linear vs. undulierend vs. Block) ist für Hypertrophie nach aktueller Meta-Analyse-Lage zweitrangig ([Grgic et al. 2017](https://pmc.ncbi.nlm.nih.gov/articles/PMC5571788/), [ACSM Position Stand](https://pubmed.ncbi.nlm.nih.gov/41843416/)).
2. **Vier fachliche Kernregeln tragen fast die ganze Planung:** 10+ harte Sätze pro Muskel und Woche (Dosis-Wirkung, individuell bis ~20+ skalierbar), Nähe zum Versagen von RIR 1-3 (RPE 7-9), Lasten grob 5-30 Wdh. bei sauberer Technik, Verteilung der Frequenz nach Präferenz bei gleichem Wochenvolumen. Diese Regeln sind deterministisch und damit **in Software als Regelkern abbildbar** ([Schoenfeld & Grgic 2018](https://www.researchgate.net/profile/Brad-Schoenfeld/publication/322023636_Evidence-Based_Guidelines_for_Resistance_Training_Volume_to_Maximize_Muscle_Hypertrophy/links/5a425e5c0f7e9ba868a46e58/Evidence-Based-Guidelines-for-Resistance-Training-Volume-to-Maximize-Muscle-Hypertrophy.pdf), [Schoenfeld et al. 2019](https://pubmed.ncbi.nlm.nih.gov/30558493/)).
3. **LLMs dürfen nicht frei Pläne generieren.** Ein systematisches Review zu LLM-Trainingsempfehlungen fand in 58% der 24 Studien Sicherheitsmängel (kontraindizierte Übungen, unsichere Anfangslasten, übersehene Kontraindikationen) ([PMC-Review](https://pmc.ncbi.nlm.nih.gov/articles/PMC13343266/)). Die belastbare Architektur ist daher ein **Hybrid**: deterministische Regel-Engine erzeugt und validiert den Plan, das LLM interviewt, erklärt, motiviert und begleitet, aber agiert nur über eine Whitelist und ein striktes Ausgabeschema.
4. **Der wissenschaftliche Referenzpfad für LLM-Planung existiert und ist kopierbar:** LLM-SPTRec kombiniert Nutzerprofil (statisch + dynamische wearable-Daten), einen kuratierten Wissensgraphen der Sportwissenschaft, strukturierende Prompts, eine harte Regelvalidierung mit Re-Prompting und ein Feedback-Loop-Training; es schlug klassische Recommender und ein ungedecktes Baseline-LLM in Kohärenz, Zielkonformität und von zertifizierten Trainern bewerteter Sicherheit ([Scientific Reports 2026](https://www.clearskyscience.com/en/10.1038/s41598-026-37075-z/)).
5. **Der Markt zeigt zwei Klassen von "KI"-Apps:** Expertensysteme mit deterministischer Logik (JuggernautAI, Dr. Muscle: automatisierte Progression, DUP, gezielte Deloads) und LLM-First-Apps, die Individualisierung und Gesprächsführung verkaufen ([JuggernautAI](https://www.juggernautai.app/blog/how-juggernautai-works), [Dr. Muscle](https://dr-muscle.com/what-makes-dr-muscle-different/)). Die Differentiation "echte Trainingslogik + conversationales Coaching" ist noch nicht saturiert; genau dort liegt die Nische.
6. **Auch die Entwicklung selbst sollte LLM-first, aber review-first sein:** Agentic-Coding-Workflows (Plan, Generieren, Tests, Review-Gates) beschleunigen Bau und Pflege der App deutlich; kritisch sind deterministische Test-Suiten, Schema-First-Verträge (z. B. Mistral Structured Output mit JSON-Schema) und menschliche Review-Gates genau an den Stellen, wo Trainingslogik Gesundheit berührt ([Springer-Survey](https://link.springer.com/article/10.1007/s41019-026-00371-9), [Mistral Docs: Function Calling](https://docs.mistral.ai/inference/conversations/function-calling)).
7. **Reflexionsbefund:** Die Variablen-Regeln (Punkt 2) sind hoch belastbar; die Überlegenheit bestimmter Periodisierungsmodelle, der MV/MAV/MRV-Landmarks und der Wearable-gesteuerten Tagessteuerung sind eher heuristisch. Ein ehrliches Produkt kommuniziert Konfidenzniveaus mit, statt Pseudo-Präzision zu verkaufen.

---

## Methodik

**Suchwinkel:**

1. Trainingswissenschaft: ACSM Position Stand (Übersicht von 137 systematischen Reviews, >30.000 Teilnehmende), Meta-Analysen zu Volumen, Frequenz, Periodisierung, Autoregulation, Training-to-failure, Deloads, Protein.
2. Angewandte Quellen: anerkannte Praxis-Frameworks (Volume Landmarks, RPE/RIR-Systematik), um von Studieneffekten zu Programmierregeln zu gelangen.
3. Technik/Produkt: wissenschaftliche Arbeiten zu LLM-basierten Trainingsplan-Generatoren (LLM-SPTRec, ORAM.AI), Architektur-Fachartikel zu Regel-Engine vs. KI-Coaching, Sicherheitsliteratur zu LLM-Gesundheitsrat, Anbieterdokumentationen (Mistral API), Marktbeispiele (JuggernautAI, Dr. Muscle, BodBot, FitAI, Planfit, Arvo).

**Quellentypen:** primär Meta-Analysen und Position Stands, ergänzend Fachartikel, Anbieterdokumentation (als Produktdokumentation, nicht als Wissenschaft) und Praxisguides.

**Limitierungen:**

* Mehrere publizierte Webquellen sind Hersteller- oder Affiliate-Inhalte; ihr Trainingsinhalt wurde nur dann übernommen, wenn er mit Primärquellen konsistent ist.
* Ein PMC-Volltext und ein ScienceDirect-Volltext waren nicht direkt lesbar; dort wurden Abstracts und eine redaktionelle Zusammenfassung der jeweiligen Arbeit herangezogen.
* Die Studienlage zu Hypertrophie ist überwiegend an untrainierten bzw. mäßig trainierten Erwachsenen erhoben; Übertragbarkeit auf Fortgeschrittene ist begrenzt. Ergebnisse für "ganheitliches Training" (Ernährung, Schlaf) stammen aus Sekundärliteratur.
* Prompt-Engineering- und Agenten-Empfehlungen auf der Technique-Seite sind überwiegend Praxis- und Survey-Wissen, nicht RCT-Evidenz.

---

## Fachliche Analyse: Was progressive Trainingspläne sind

### 1. Begriffsklärung: Progression, Overload, Periodisierung

**Progressiver Overload** ist das Grundprinzip: Der Trainingsreiz muss über die Zeit ansteigen (Last, Wdh., Sätze, Dichte, Bewegungsumfang, Technikqualität), sonst adaptiert der Körper an den Status quo und das Wachstum stagniert ([The Science Base](https://thesciencebase.org/hypertrophy)). Wachstum selbst entsteht in der Regeneration: Muskelproteinsynthese muss den Abbau übersteigen; Training ist der Auslöser, nicht das Wachstum selbst ([NASM](https://www.nasm.org/resource-center/blog/training/muscular-hypertrophy-programming-for-growth-a-trainers-guide)).

**Ein progressiver Trainingsplan** operationalisiert dieses Prinzip: Er legt fest, welche Variable wann um wie viel steigt, wann sie wieder sinkt (Deload), und wie auf Tagesform und Leistung reagiert wird (Autoregulation). Wichtig: Progression ist ein Metrik-Problem. Ohne protokollierte Leistung kein Nachweis, dass der Reiz tatsächlich stieg; ungeplante Übungs-Abwechslung ist Novität, kein Overload ([Health Canon](https://www.healthcanon.com/fitness/progressive-overload-weekly-volume)).

**Periodisierung** ist die übergeordnete Struktur, die diese Progression in Zyklen organisiert:

* **Makrozyklus:** Gesamtes Trainingsjahr bzw. mehrmonatiger Horizont.
* **Mesozyklus:** 3-6-Wochen-Blöcke mit spezifischem Ziel und progressiver Volumen-/Intensitätskurve.
* **Mikrozyklus:** Wochenstruktur mit Sitzungsfolge und Erholungstagen ([PoinT GO Research](https://research.poin-t-go.com/en/guides/periodization-for-athletes)).

Die drei verbreiteten Modelle:

| Modell | Funktionsweise | Evidenz für Hypertrophie |
| --- | --- | --- |
| Linear (LP) | Über 12-16 Wochen von hoher Volumen/niedriger Intensität zu niedrigem Volumen hoher Intensität | Etwa gleichwertig zu DUP |
| Undulierend (DUP/WUP) | Lastzonen variieren täglich oder wöchentlich | Etwa gleichwertig zu LP; Meta-Analyse: SMD -0.02, p = 0.848 |
| Block (BP) | Aufeinanderfolgende Spezialisierungsblöcke (z. B. Akkumulation, Intensivierung, Peak) | Vorrangig im Leistungs-/Kraftsport belegt |

Die Meta-Analyse von Grgic et al. (13 Studien) fand praktisch keinen Unterschied zwischen linearer und täglich undulierender Periodisierung für Muskelhypertrophie (Cohen's d = -0.02, 95%-KI [-0.25, 0.21]) ([PeerJ/PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC5571788/)). Auch die volume-äquivalierte Meta-Analyse in Sports Medicine fand Effekte der Periodisierung auf Kraft und Hypertrophie nur in spezifischen Konstellationen ([Springer](https://link.springer.com/article/10.1007/s40279-021-01636-1)). Das ACSM Position Stand fasst es pointiert: Periodisierung hatte **keinen konsistenten Einfluss** auf die primären Adaptationen ([PubMed](https://pubmed.ncbi.nlm.nih.gov/41843416/)).

**Coach-Schlussfolgerung:** Für Freizeitsportler mit Muskelaufbau-Ziel ist die Wahl des Periodisierungsmodells eher eine Adhärenz- und Planbarkeitsentscheidung als ein physiologischer Hebel. Ein einfaches Modell (z. B. undulierende Wiederholungszonen innerhalb eines Mesozyklus mit Anstieg des Wochenvolumens und geplantem Deload) ist vollwertig.

### 2. Die steuernden Variablen und ihre Evidenz

**Volumen (Sätze pro Muskel pro Woche):** stärkster belegter Hypertrophie-Hebel. Dosis-Wirkung: <5 Sätze/Woche 5.4%, 5-9 Sätze 6.6%, 10+ Sätze 9.8% Muskelzuwachs (Meta-Analyse, Schoenfeld et al.) ([PDF](https://www.researchgate.net/profile/Brad-Schoenfeld/publication/322023636_Evidence-Based_Guidelines_for_Resistance_Training_Volume_to_Maximize_Muscle_Hypertrophy/links/5a425e5c0f7e9ba868a46e58/Evidence-Based-Guidelines-for-Resistance-Training-Volume-to-Maximize-Muscle-Hypertrophy.pdf)). Das ACSM Position Stand bestätigt: >=10 Sätze/Woche verbesserten die Hypertrophie ([PubMed](https://pubmed.ncbi.nlm.nih.gov/41843416/)). Praxisrahmen: 10-20 harte Sätze/Muskel/Woche für die meisten Trainierten, mit abnehmendem Grenznutzen und individuell sehr variabler Ansprechbarkeit ([Nutrient Metrics](https://nutrient-metrics.com/en/hypertrophy/training-volume-for-hypertrophy/)). Die Renaissance-Periodization-Heuristik arbeitet mit drei Landmarks: MV (Minimum Volumen, ~4-8 Sätze), MAV (Maximum adaptives Volumen, ~8-22 Sätze), MRV (Maximal regenerierbares Volumen, ~18-30 Sätze), mit dem Ziel, in jedem Mesozyklus von MV Richtung MRV zu progressieren ([PoinT GO Research](https://research.poin-t-go.com/en/research/training-volume-landmarks-hypertrophy)). **Prüfhinweis:** die Landmark-Zahlen sind Heuristik aus Coacherfahrung, belastbar ist nur die Richtung (Dosis-Wirkung + individuelle Obergrenze).

**Nähe zum Muskelversagen (Effort):** Für Hypertrophie sind Sätze bei RIR 1-3 (RPE 7-9) äquivalent zu Versagenssätzen, aber mit deutlich weniger Ermüdung; Training bis zum momentanen Muskelversagen ist laut ACSM-Übersicht kein notwendiger Treiber ([PubMed](https://pubmed.ncbi.nlm.nih.gov/41843416/), [CalcFit RPE/RIR-Review](https://fit.thicket.sh/blog/rpe-vs-rir-explained)). RIR = 10 - RPE; für Komplexübungen RPE 7-8, Isolationsübungen dürfen näher ans Versagen ([Arvo](https://arvo.guru/de/resources/rpe-rir-guide)).

**Intensität (Last):** Bei annähernd gleichem Effort ist der Hypertrophie-Effekt über weite Lastbereiche (etwa 5-30 Wdh.) ähnlich; die Wiederholungszahl ist sekundär, sofern die Nähe zum Versagen stimmt ([ACSM](https://pubmed.ncbi.nlm.nih.gov/41843416/)). Für Maximalkraft braucht es dagegen Lasten >=80% 1RM. Belastbare Doppelnutzen-Empfehlung für einen Muskelaufbau-Plan: 6-12 Wdh. in Grundübungen, 8-15+ in Isolationsübungen.

**Frequenz:** Bei äquivalentem Wochenvolumen kein signifikanter Hypertrophie-Unterschied zwischen Frequenzen; die Frequenz ist ein Verteilungswerkzeug (Präferenz, Zeitplan, Qualität pro Einheit) ([Schoenfeld et al. 2019](https://pubmed.ncbi.nlm.nih.gov/30558493/)). Praxisimplikation: 2x pro Muskel pro Woche ist ein guter Standard, weil pro Einheit weniger Ermüdung pro Satz anfällt.

**Übungsauswahl und ROM:** Vollständiger Bewegungsumfang fördert Kraft (und mechanische Spannung); Exzentrik-Betonung ("eccentric overload") war einer der wenigen Volumen-unabhängigen Hypertrophie-Booster im ACSM-Review ([PubMed](https://pubmed.ncbi.nlm.nih.gov/41843416/)). Auswahlkriterien: Zielmuskel effizient trainieren, belastbar über volle ROM, konsistent ausführbar, progressiv steigerbar, an Gerät/Struktur des Athleten angepasst ([The Science Base](https://thesciencebase.org/hypertrophy)).

**Pausen:** Grob 2-3+ Min. bei Grundübungen, 1-2+ Min. bei Isolationsübungen; Leistung/Technik hat Vorrang vor der Uhr ([The Science Base](https://thesciencebase.org/hypertrophy)).

### 3. Autoregulation: der Kitt zwischen Plan und Realität

Ein "progressiver Plan" auf Papier ignoriert Tagesform, Schlaf und kumulative Ermüdung. **Autoregulation** passt Last und Volumen täglich an die tatsächliche Leistungsbereitschaft an: RIR-/RPE-basierte Lastvorgaben erzeugen chronisch ähnliche Kraft- und Hypertrophie-Adaptationen wie fixe Prozent-Vorgaben, mit Vorteilen im Ermüdungsmanagement ([Sports Medicine - Open Meta](https://link.springer.com/article/10.1186/s40798-021-00404-9), [FitnessGrid](https://fitnessgrid.app/research/rpe-vs-percentage-based-resistance-training)). Wichtig für die Software: RIR-Schätzungen sind bei Anfängern und in Sätzen weit vom Versagen ungenau; daher Prozent-Start (erste 3-6 Monate), dann RIR ([Arvo](https://arvo.guru/de/resources/rpe-rir-guide), [Zelos](https://zelosfitness.com/journal/rpe-rir-accuracy-perceived-effort)).

**Progressionsregeln konkret (direkt in Software übersetzbar):**

* Doppelte Progression: erst Wdh.-Ziel im Satz erreichen, dann Last um ca. 2-10% erhöhen ([Health Canon](https://www.healthcanon.com/fitness/progressive-overload-weekly-volume)).
* EAP: wenn das RIR-Ziel um >1 verfehlt wird, Last für den Folgesatz senken; wenn überschritten, erhöhen.
* Volumenprogression: Wochenvolumen pro Muskel im Mesozyklus um 1-2 Sätze steigern, bis Performance-Signale (Wdh.-Rückgang über mehrere Einheiten, Sleep, Schmerzen) das MRV überschreiten.
* Nur eine Variable pro Woche primär progressiv steigern; paralleles Hochschrauben von Last und Volumen ist ein Haupt-Risikofaktor für Schulter-, Rücken- und Kniebeschwerden ([BeFit Physio](https://befittrainingphysio.com/blog/befit-training-commandments-evidence-based-rules/)).

### 4. Fatigue-Management und Deloads

Ermüdung akkumuliert über Wochen und maskiert Adaptation. Eine geplante Deload-Woche (Volumen grob -40-60%, Intensität leicht reduziert) dissipiert Ermüdung ohne messbaren Verlust von Hypertrophie oder Kraft ([Hypertrophy Tower](https://hypertrophy.towerofrecords.com/hypertrophy/deload-science)). Eine RCT fand keine wesentlichen Unterschiede in Muskelgröße und Ausdauer zwischen Gruppen mit und ohne einwöchige Deload-Phase; die Deload-Gruppe verlor auch keine Kraft ([PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC10809978/)). Ein internationales Delphi-Konsensus-Panel empfiehlt die Integration geplanter Deloads in Kraft- und Physique-Programme ([Springer](https://link.springer.com/article/10.1186/s40798-023-00633-0)). Praktisch interessant ist die "targeted deload" genannte Verfeinerung: nur die stagnierenden Übungen zurücksetzen, statt das ganze Programm zu entlasten, so macht es Dr. Muscle ([dr-muscle.com](https://dr-muscle.com/what-makes-dr-muscle-different/)). Ein 2026er Narrative-Review fasst das Ganze als "Stimulus-to-Fatigue-Ratio"-Framework: mechanische Spannung systematisch akkumulieren und dabei die neuromuskuläre und systemische Belastung managen ([MDPI](https://www.mdpi.com/2411-5142/11/4/454)).

### 5. Ganzheitliche Faktoren: was der Plan drumherum braucht

* **Protein:** ca. 1,6-2,2 g/kg Körpergewicht/Tag sind der evidenzbasierte Korridor für Muskelaufbau (ISSN Position Stand, Morton et al.-Meta) ([The Workout Mag](https://theworkoutmag.com/training-guide/issn-protein-position-stand-hypertrophy-guide), [CalcFit](https://fit.thicket.sh/blog/how-much-protein-to-build-muscle)).
* **Energie:** eine leichte Hyperkalorie (ca. +200-500 kcal) begünstigt das Aufbauen; Protein wirkt nicht ohne adäquaten Trainingsreiz ([Nutrient Metrics](https://nutrient-metrics.com/en/protein/protein-intake-for-muscle-growth/)).
* **Schlaf und Regeneration:** Voraussetzung dafür, dass Muskelproteinsynthese den Abbau übersteigt ([NASM](https://www.nasm.org/resource-center/blog/training/muscular-hypertrophy-programming-for-growth-a-trainers-guide)).
* **Adhärenz:** die eigentliche Erfolgsvariable. Die häufigste Misserfolgsursache ist nicht fehlende Optimierung, sondern unzureichende, zu kurze Umsetzung der Grundlagen ([Brusov-Referenz, PDF](https://hypertrophy.brusovcoach.org/hypertrophy-training-principles-that-work-2026.pdf)). Konsequenz für Software: das Produkt muss Konsistenz belohnen und Frictions (Loggen, Planverständnis) minimieren, bevor es Feinoptimierung verkauft.

### 6. Konsolidiert: fachliches Regelwerk für die Software

Aus der Analyse ergibt sich ein kompaktes, implementierbares Regelset:

1. Setze pro Muskel ein Wochenvolumen-Ziel (Start 10-12 Sätze, Anfänger darunter), progressiv über Mesozyklen bis an die individuelle Grenze.
2. Vorgabe pro Satz: Wiederholungsziel + RIR-Ziel (7-9) statt fixem Gewicht; Schätzung nur nahe am Versagen verwenden.
3. Progression: doppelt (erst Wdh., dann Last), 2-10% Lastschritte, eine Hauptvariable gleichzeitig.
4. Mesozykluslogik: 3-5 Wochen Volumen-/Leistungsanstieg, dann geplante Deload (Volumen -40-60%) oder gezielte Üben-Deloads bei Stagnation.
5. Sicherheits-Flags: Schmerzen, mehrwöchige Leistungsregression, Schlafverschlechterung als Deload-/Abbruch-Signale; Kontraindikationen blocken Übungen.
6. Ganzheitlich: Protein- und Kalorienziel, Schlaf, einfache Messwerte (Gewicht, optional Umfänge) begleitend tracken.

---

## Technische Analyse: vom Trainingsprinzip zum LLM-gestützten Produkt

### 1. Marktscan: zwei Klassen von "KI-Trainingsplanern"

* **Regel-/Expertensystem-Klasse:** JuggernautAI individualisiert über einen umfangreichen Onboarding-Fragebogen (Ziele, Levels, Terminstress, Experience, Equipment) und passt den Plan progressionsgetrieben an ([JuggernautAI](https://www.juggernautai.app/blog/how-juggernautai-works), [Help Center](https://help.jtsstrength.com/en/articles/3-how-juggernautai-is-individualized-to-you)). Dr. Muscle automatisiert progressive overload (Last-, Wdh.- und satzbasiert), DUP, automatische Pausen, gezielte Deloads, leichte Wiedereinstiegssessions nach Trainingspause und RPE/RIR-Kalibrierung ([dr-muscle.com](https://dr-muscle.com/what-makes-dr-muscle-different/)).
* **LLM-First-Klasse:** Apps wie Arvo positionieren Multi-Agent-Systeme ("20 spezialisierte Agenten") und setweisen Adaptation ([Arvo](https://arvo.guru/de/ai-muscle-coach)); FitAI und Planfit verkaufen "die KI erstellt deinen Plan" mit Übungsbibliotheken und Trackern ([FitAI](https://fitaiapp.com/de), [Planfit](https://planfit.ai/de/ai-workout-planner)). BodBot passt Workouts in Echtzeit an Geräte, Level und Zeitplan an ([Google Play](https://play.google.com/store/apps/details?id=com.bodbot.trainer&hl=de)).

**Analyse:** Der Markt zeigt, dass Nutzer für zwei Dinge zahlen: (a) die Last der Progressionsentscheidung abgenommen zu bekommen ("die App denkt für mich"), und (b) Gespräch, Erklärung, Motivation. Regel-Systeme liefern (a) zuverlässig, LLMs liefern (b). Die nahe liegende Konvergenz ist das Hybrid-Produkt, und genau dafür liefert die aktuelle Forschung Blaupausen.

### 2. Forschungsstand: LLM-basierte Planerstellung

* **LLM-SPTRec** (Scientific Reports, 2026): Nutzerzustand wird aus statischen Merkmalen, dynamischen Wearable-Zeitreihen (HR, HRV, Schlaf, letzte Workouts) und Freitext-Zielen fusioniert; ein kuratierter Sportwissenschafts-Wissensgraph (Übungen, Muskeln, Bewegungstypen, Verletzungen, Prinzipien wie Overload und Spezifität) wird per RAG dem LLM beigegeben; das LLM erzeugt einen strukturierten Mehrtagesplan; ein Validierungsmodul prüft harte Regeln (keine aufeinanderfolgende Belastung derselben Hauptmuskelgruppe, Kontraindikationen) und repromptet bei Verletzungen; ein zweistufiges Training lernt zunächst aus Expertenplänen und wird dann über Feedback (Kohärenz, Zielkonformität, harte Bestrafung unsicherer Vorschläge) verfeinert. Evaluiert auf SportFit-1M (Millionen von Logs, Zehntausende Nutzer) gegen Collaborative Filtering, Sequenzmodelle, KG-Recommender und ein generisches LLM-Framework; Ergebnis: bessere Übungs-/Plangüte, von zertifizierten Trainern signifikant sicherer bewertet als das ungedeckte Baseline-LLM ([Scientific Reports](https://www.clearskyscience.com/en/10.1038/s41598-026-37075-z/)).
* **ORAM.AI:** Multi-Agenten-Chatbot mit RAG-basiertem Reasoning und MCP-Integration für adaptive Fitnessempfehlungen, adressiert Schwächen bestehender Implementierungen in Wissensabruf, Multimodalität und adaptivem Reasoning ([ScienceDirect](https://www.sciencedirect.com/science/article/pii/S2590005626002560)).
* **RAG-Chatbots fürs Sporttraining** (Springer-Konferenzband): LLM + kuratierte Trainingswissensbasis erhöhen Engagement und binden die Antworten an den Quellcorpus ([Springer PDF](https://link.springer.com/content/pdf/10.1007/978-3-032-16635-7_1.pdf)).

### 3. Risikoanalyse: warum LLMs im Produkt flankiert werden müssen

Ein systematisches Review zu LLMs in Trainings-Recommendation identifizierte bei 14 von 24 Studien (58%) systemische Sicherheitsmängel: direkt schädliche oder kontraindizierte Übungsempfehlungen, unsichere Anfangsparameter und nicht erkannte Kontraindikationen; zusätzlich übertrieben konservative Pattern wie die generelle Forderung nach medizinischer Freigabe ([PMC-Review](https://pmc.ncbi.nlm.nih.gov/articles/PMC13343266/)). Zum übergeordneten Bild passen Befunde, dass LLMs auf patienten-ähnliche Gesundheitsfragen unsichere Antworten geben ([npj Digital Medicine, PDF](https://www.nature.com/articles/s41746-026-02428-5.pdf)) und dass Fachgesellschaften vor Chatbot-Medizinberatung warnen ([University of Oxford](https://www.phc.ox.ac.uk/news/new-study-warns-of-risks-in-ai-chatbots-giving-medical-advice)). Konkrete Risiken im Fitnesskontext (Virtuous Techlogic): halluzinierte Übungen, für den Einzelnen ungeeignete Lastprogressionen, Kontraindikations-Blindheit, Equipment-Mismatch und ungeklärte Haftung ([Architektur-Guide](https://virtuoustechlogic.com/blog/ai-coaching-vs-rule-based-workout-personalization-safety-cost-architecture)).

**Daraus folgt die Nicht-verhandelbare Grundregel:** Das LLM erzeugt **niemals** direkt ausführbaren Trainingscode bzw. -pläne. Es wählt aus einer kuratierten Übungsweltbank, füllt ein validiertes JSON-Schema und jede Ausgabe durchläuft eine deterministische Constraint-Schicht; bei Fehlschlag greift die Regel-Empfehlung als Fallback ([Virtuous Techlogic](https://virtuoustechlogic.com/blog/ai-coaching-vs-rule-based-workout-personalization-safety-cost-architecture)).

### 4. Referenzarchitektur: deterministischer Kern, LLM als Interface und Coach

```mermaid
flowchart TD
  subgraph Client["Web-Client (PWA / Next.js)"]
    UI1["Onboarding-Interview (Chat)"]
    UI2["Trainings-Session-View"]
    UI3["Log & Feedback (Sätze, RIR, Schmerzen)"]
  end

  subgraph LLM["LLM-Schicht (z. B. Mistral)"]
    L1["Interview- & Coaching-Agent"]
    L2["Erklärungs-/Motivations-Agent (RAG)"]
    L3["Structured Output: Plan-Vorschlag als JSON"]
  end

  subgraph Core["Deterministische Domänen-Engine"]
    C1["Progressionsregeln (Doppelte Progression, RIR-EAP)"]
    C2["Periodisierungs-/Mesocyklus-Logik inkl. Deload"]
    C3["Volumen-Limits (MV/MAV/MRV-Heuristik)"]
    C4["Constraint-Validator (Whitelist, Kontraindikationen, Volumen-Grenzen)"]
  end

  subgraph Data["Daten- & Wissensschicht"]
    D1["Postgres: User, Pläne, Logs, PRs"]
    D2["Übungs-Datenbank (kuratiert, mit Kontraindikationen)"]
    D3["Vektor-Index: Position Stands, Meta-Analysen (RAG)"]
  end

  UI1 --> L1
  L1 --> L3
  L3 --> C4
  D2 --> C4
  C4 -->|validiert| C1
  C1 --> C2
  C2 --> C3
  C2 --> D1
  D1 --> UI2
  UI3 --> D1
  D1 --> C1
  D3 --> L2
  L2 --> UI3
  C4 -->|Fallback| C1
```

**Bausteine im Detail:**

1. **Deterministischer Regelkern (nicht das LLM):** implementiert das Regelwerk aus der fachlichen Analyse als getesteten Code: Progressionsregeln, RIR-Ziel-Vorgaben, Mesozyklus-/Deload-Zustandsmaschine, Volumen-Grenzen. Alles traceable und unit-testbar.
2. **LLM als Interview- und Sprachschicht:** führt das Onboarding als geführtes Gespräch (Ziele, Erfahrung, Equipment, Einschränkungen, Zeitbudget), extrahiert daraus strukturierte Profildaten via Function Calling / Structured Output (Pydantic- bzw. JSON-Schema, garantiertes Format) ([Mistral: Function Calling](https://docs.mistral.ai/inference/conversations/function-calling), [Mistral: Custom Structured Outputs](https://docs.mistral.ai/inference/conversations/structured-output/custom)).
3. **LLM als Trainingsbegleiter:** erklärt während der Session ("warum heute 12 kg?"), gibt Technik- und Motivationscues, reflektiert danach die Session im Chat; alle fachlichen Aussagen werden per RAG an die kuratierte Wissensbasis (Position Stands, Meta-Analysen) gebunden, mit sichtbarer Quellenangabe.
4. **Guardrail-Schicht (vor jeder Nutzer-Ausgabe):** Übungs-Whitelist (keine generierten Übungsnamen), Load-/Volumen-Grenzen pro Profil, Kontraindikations-Filter, Progressions-Bounds, Fallback auf Regel-Output bei Validierungsfehler ([Virtuous Techlogic](https://virtuoustechlogic.com/blog/ai-coaching-vs-rule-based-workout-personalization-safety-cost-architecture)).
5. **Feedback-Loop:** Session-Logs (Sätze, Wdh., RIR, Schmerz-Flags, subjektives Befinden) speisen die Regel-Engine (Autoregulation) und die periodische Re-Planung des nächsten Mesozyklus. Das LLM fasst Trends in natürlicher Sprache zusammen, die Zahlen entscheidet die Engine.
6. **Betrieb & Kosten:** Regel-Engine ist fast gratis pro Nutzer; LLM-Kosten skalieren linear mit Interaktionen. Cost-Gates: Caching, Modell-Tiering (kleines Modell für Standard-Cues, großes für Plan-Reviews), Budget pro Nutzer monitoren ([Virtuous Techlogic](https://virtuoustechlogic.com/blog/ai-coaching-vs-rule-based-workout-personalization-safety-cost-architecture)).
7. **Compliance:** Trainings- und Gesundheitsdaten (Schmerzprotokolle, ggf. Wearable-Daten) sind sensible Daten im Sinne der DSGVO Art. 9; Hosting in der EU, Datenminimierung, explizite Einwilligung und klare Abgrenzung ("kein Medizinprodukt, kein medizinischer Rat") sind Pflicht.

### 5. LLM als Entwicklungswerkzeug: wie du die App baust

Der Stand 2026 hat sich von Code-Completion zu **agentic Development** verschoben: Agenten planen, implementieren, testen und korrigieren über mehrtägige Aufgaben hinweg; die Praxis hat sich professionalisiert (Plan-Phase, kleine Reviewbare Schritte, Sicherheits-Guardrails) ([Springer-Survey](https://link.springer.com/article/10.1007/s41019-026-00371-9), [Agentic-Coding-Guide](https://www.teamday.ai/blog/complete-guide-agentic-coding-2026)). Für dieses Projekt konkret:

* **Schema-First:** Trainingsplan, Übungsreferenz, Profil und Session-Log werden zuerst als JSON-Schemas/Typen definiert (Zod/Pydantic); LLM-Ausgaben im Produkt und im Build-Prozess werden gegen dieselben Schemas validiert. Ein Fehler im Plan-Schema ist damit ein Typfehler, kein Laufzeit-Urteil an der Hantelbank.
* **Domänen-Engine klassisch entwickelt, agentisch beschleunigt:** Progressionsregeln sind reine Funktionen mit deterministischen Tests; hier maximiert LLM-Assisted-Development die Testabdeckung (Eigenschaftstests: "Last steigt nie >10% pro Schritt", "Volumen übersteigt MRV nie ohne Deload-Signal").
* **Review-Gates:** menschlicher Review exakt an den Stellen mit Gesundheitsbezug: Regeländerungen an der Engine, Übungsweltbank-Erweiterungen, Guardrail-Logik. Generierter Boilerplate (CRUD, UI, Migrations) kann aggressiver automatisiert werden.
* **Evaluations-Harness als Feature, nicht als Nachtrag:** Goldene Set von Nutzerprofilen, automatische Plangenerierung im CI, Constraint-Violation-Rate und "Halluzinations-Checks" (jede Übung im Output existiert in der DB) als Build-Metriken; zusätzlich periodisches Stichproben-Review durch zertifizierte Trainer (vorbildhaft bei Virtuous Techlogic und LLM-SPTRec beschrieben).
* **Starkokonzept (Vorschlag):** Next.js/TypeScript-Frontend als PWA (Offline-fähige Session-View fürs Studio), Postgres + Vektor-Index (RAG), Mistral-API mit Function Calling und Structured Outputs für alle LLM-Berührungspunkte, Jobsystem für die Mesozyklus-Re-Planung. Die Kombination ist bewusst konventionell: Der Differentiator ist die Domänenlogik und die Coaching-Qualität, nicht das Framework.

### 6. Produktkonzept "Adaptive Progression" (Kurzform)

**Persona:** Studio-Trainierender mit Muskelaufbau-Ziel, der keine Lust auf Spreadsheet-Programmierung hat, aber Fortschritt will.

**Kernloop:**

1. **Onboarding-Interview** (Chat, 10 Min): Ziele, Erfahrung, Equipment, Einschränkungen, Termine. LLM extrahiert das Profil; Engine erzeugt Mesozyklus 1.
2. **Session-Begleitung:** Plan auf dem Screen; pro Satz Ziel-Wdh. + RIR; nach dem Satz Schnellfeedback (erreichte Wdh., gefühltes RIR, Schmerz-Flag). Das LLM coacht in Sprache, die Engine passt die Folgesätze an (EAP-Regel).
3. **Auto-Progression:** Engine führt die doppelte Progression Buch, plant Deloads gezielt pro Übung bei Stagnation; das LLM erklärt jede Anpassung in 2 Sätzen mit Quellenbezug.
4. **Wochenreflexion:** LLM fasst Leistung, Volumen-Trends und Recovery-Signale zusammen und nennt, was der nächste Mesozyklus ändert und warum; die Entscheidung trifft die Engine, der Nutzer kann im Chat verhandeln (jede Änderung läuft durch den Validator).
5. **Ganzheitlich:** Protein-/Kalorienziel und einfache Recovery-Checkfragen als Nebenmodul, konsequent den Trainingsloop speisend statt als Diät-App ausgewachsen.

**Explizite Nicht-Ziele (v1):** Medizinische Beratung, Diagnosen, Rehabilitation, Wearable-Pflicht (optionaler Booster später), Social Features.

**Roadmap:**

* **Phase 1 (6-8 Wochen):** Übungsweltbank + Schemas, Regel-Engine (Progression, Mesocyklus, Deload, Guardrails), Logging-UI, manuelles Profil. Null LLM im Produkt; dafür 100% deterministische Qualität und ein Testharness.
* **Phase 2 (+4-6 Wochen):** LLM-Onboarding-Interview, Session-Cues, Wochenreflexion; RAG-Wissensbasis mit Quellenangaben; alles über Structured Output + Validator.
* **Phase 3 (kontinuierlich):** Mesozyklus-Re-Planung mit LLM-Vorschlag + Engine-Validierung, optionale Wearable-Signale (Schlaf, HRV), A/B-Tests KI vs. Regelgruppe auf Adhärenz und Retention, Experten-Stichprobenreviews.

### 7. Qualitätssicherung und Erfolgsmetriken

Aus der Sicherheitsliteratur und der Architektur-Guide lassen sich messbare KPIs direkt ableiten ([Virtuous Techlogic](https://virtuoustechlogic.com/blog/ai-coaching-vs-rule-based-workout-personalization-safety-cost-architecture)):

* **Constraint-Violation-Rate** der LLM-Ausgaben vor dem Guardrail (Drift-Alarm bei Anstieg).
* **Hallucination-Check:** Anteil genannter Übungen außerhalb der Weltbank (Ziel: 0).
* **Plan-Güte:** Experten-Score (zertifizierte Trainer bewerten Stichproben monatlich).
* **Produkt:** Session-Completion-Rate, Wochentreue (Adhärenz), Progressionsgeschwindigkeit (Medianzeit bis zur Laststeigerung), Deload-Trefferquote, Kosten pro aktivem Nutzer (LLM-Budget).
* **A/B:** KI-Flanke vs. reine Regel-Engine. Nicht annehmen, dass das LLM mehr Nutzen stiftet; messen.

---

## Quellenvermerke

| Quelle | Glaubwürdigkeit | Zuletzt aktualisiert |
| --- | --- | --- |
| [ACSM Position Stand, Resistance Training Prescription (Übersicht von 137 Reviews), PubMed](https://pubmed.ncbi.nlm.nih.gov/41843416/) | 5/5 | 2025 (Literatur bis Okt. 2024) |
| [Schoenfeld & Grgic: Evidence-Based Guidelines for RT Volume (PDF)](https://www.researchgate.net/profile/Brad-Schoenfeld/publication/322023636_Evidence-Based_Guidelines_for_Resistance_Training_Volume_to_Maximize_Muscle_Hypertrophy/links/5a425e5c0f7e9ba868a46e58/Evidence-Based-Guidelines-for-Resistance-Training-Volume-to-Maximize-Muscle-Hypertrophy.pdf) | 5/5 | 2018 |
| [Schoenfeld et al.: Training Frequency Meta-Analyse, PubMed](https://pubmed.ncbi.nlm.nih.gov/30558493/) | 5/5 | 2019 |
| [Grgic et al.: LP vs. DUP Meta-Analyse, PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC5571788/) | 5/5 | 2017 |
| [Sports Medicine: Periodisierung bei Volume-Äquivalenz, Springer](https://link.springer.com/article/10.1007/s40279-021-01636-1) | 5/5 | 2023 |
| [Sports Medicine - Open: Autoregulation Meta-Analyse, Springer](https://link.springer.com/article/10.1186/s40798-021-00404-9) | 5/5 | 2021 |
| [Deload-RCT (1 Woche, supervidiertes RT), PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC10809978/) | 4/5 | 2023 |
| [Deload-Delphi-Konsensus, Sports Medicine - Open](https://link.springer.com/article/10.1186/s40798-023-00633-0) | 4/5 | 2023 |
| [Fatigue-Management-Framework (Narrative Review), MDPI](https://www.mdpi.com/2411-5142/11/4/454) | 4/5 | 2026 |
| [The Science Base: Hypertrophie-Übersicht](https://thesciencebase.org/hypertrophy) | 3/5 | - |
| [PoinT GO Research: Volume Landmarks (MV/MAV/MRV)](https://research.poin-t-go.com/en/research/training-volume-landmarks-hypertrophy) | 3/5 | 2026 |
| [Arvo: RPE/RIR-Guide (deutsch)](https://arvo.guru/de/resources/rpe-rir-guide) | 3/5 | 2026 |
| [CalcFit: RPE vs. RIR Evidence Review](https://fit.thicket.sh/blog/rpe-vs-rir-explained) | 3/5 | - |
| [The Workout Mag: ISSN-Protein-Position-Stand-Umsetzung](https://theworkoutmag.com/training-guide/issn-protein-position-stand-hypertrophy-guide) | 3/5 | 2026 |
| [LLM-SPTRec (Scientific Reports 2026), Zusammenfassung Clear Sky Science](https://www.clearskyscience.com/en/10.1038/s41598-026-37075-z/) | 4/5 | 2026 |
| [Systematisches Review: LLMs in Exercise Recommendation, PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC13343266/) | 4/5 | 2026 |
| [npj Digital Medicine: Unsafe answers to patient-posed questions (PDF)](https://www.nature.com/articles/s41746-026-02428-5.pdf) | 4/5 | 2026 |
| [University of Oxford: Studie zu Chatbot-Medizinberatung](https://www.phc.ox.ac.uk/news/new-study-warns-of-risks-in-ai-chatbots-giving-medical-advice) | 4/5 | 2026 |
| [Virtuous Techlogic: AI Coaching vs. Rule-Based (Architektur-Guide)](https://virtuoustechlogic.com/blog/ai-coaching-vs-rule-based-workout-personalization-safety-cost-architecture) | 3/5 | 2026 |
| [ORAM.AI: Multi-Agent RAG + MCP, ScienceDirect](https://www.sciencedirect.com/science/article/pii/S2590005626002560) | 4/5 | 2026 |
| [Springer: AI-Powered Chatbot for Sports Training (LLM + RAG), PDF](https://link.springer.com/content/pdf/10.1007/978-3-032-16635-7_1.pdf) | 3/5 | 2025 |
| [Mistral Docs: Function Calling](https://docs.mistral.ai/inference/conversations/function-calling) | 4/5 | - |
| [Mistral Docs: Custom Structured Outputs](https://docs.mistral.ai/inference/conversations/structured-output/custom) | 4/5 | - |
| [Springer-Data Science and Engineering: Survey From Code Completion to Agentic Development](https://link.springer.com/article/10.1007/s41019-026-00371-9) | 4/5 | 2026 |
| [JuggernautAI: How it works](https://www.juggernautai.app/blog/how-juggernautai-works) | 3/5 (Anbieterseite) | - |
| [Dr. Muscle: Feature-Übersicht](https://dr-muscle.com/what-makes-dr-muscle-different/) | 3/5 (Anbieterseite) | 2026 |
| [BeFit Physio: 10 evidenzbasierte Trainingsregeln](https://befittrainingphysio.com/blog/befit-training-commandments-evidence-based-rules/) | 3/5 | 2026 |
| [Brusov: Hypertrophy Training Principles (Referenz-PDF)](https://hypertrophy.brusovcoach.org/hypertrophy-training-principles-that-work-2026.pdf) | 3/5 | 2026 |
| [Health Canon: Progressive Overload & Weekly Volume](https://www.healthcanon.com/fitness/progressive-overload-weekly-volume) | 3/5 | - |

**Konflikte und Vorbehalte:**

* Periodisierung: ACSM (kein konsistenter Effekt) vs. verbreitete Coaching-Praxis (DUP gilt vielen als überlegen, oft auf Rhea 2002 zurückgehend). Für Hypertrophie ist ein solcher Unterschied nicht belastbar; für Maximalkraft sieht die Balance leicht anders aus.
* Volumen: Dosis-Wirkung ist robust, aber der Kurvenverlauf oberhalb ~20 Sätze/Woche ist umstritten (abnehmender bis negativer Grenznutzen); die MV/MAV/MRV-Zahlen sind Heuristik, keine Messgröße.
* RIR-Genauigkeit: subjektive Schätzung verschlechtert sich bei Anfängern und in Sätzen fern vom Versagen; Anfänger besser prozentbasiert starten.
* LLM-SPTRec: Autoren-evaluert auf eigenem Datensatz (SportFit-1M); Herstellerangaben zu kommerziellen Apps sind Marketing und wurden nur als Produktbeobachtung, nicht als Evidenz gewertet.

---

## Offene Fragen

* Wie gut übertragen sich die Trainingsregeln von un-/moderat trainierten Studienpopulationen auf langjährig Trainierte, für die Progression viel langsamer verläuft?
* Ist wearable-basierte Tagessteuerung (HRV, Schlaf) für Freizeitsportler ein echter Mehrwert oder kann ein einfaches RIR-/Befindlichkeits-Feedback das auch leisten (Studienlage dünn)?
* Wie differenziert müssen Progressionsregeln pro Muskelgruppe sein (z. B. Adduktoren vs. Rückenstrecker), bevor der Mehraufwand sich in Ergebnissen zeigt?
* Wirtschaftlich: Ab welchem Monatspreis trägt das LLM-Budget pro Nutzer die eigene Marge, und ab welcher Nutzerzahl amortisiert sich der Evaluations-/Expert-Review-Aufwand?
* Rechtlich: Ab welchem Funktionsumfang nähert sich eine solche App in Deutschland der Grenze zwischen Lebensstil-Produkt und Medizinprodukt/DiGA? (Klar mit juristischer Beratung prüfen.)

---

## Empfehlungen und nächste Schritte

1. **Domänen-Engine zuerst bauen** (Phase 1), ohne LLM im kritischen Pfad. Sie ist dein Alleinstellungsmerkmal und dein Sicherheitsanker; alle lateren KI-Features liegen nur oben drauf.
2. **Schemas vor Features definieren** (Profil, Übungsweltbank, Plan, Session-Log) und LLM-Ausgaben ausschließlich über Structured Output + Validator laufen lassen.
3. **Wissensbasis kuratieren statt Modell hoffen:** die 6-8 Primärquellen dieses Berichts als erste RAG-Basis, jede Coaching-Erklärung mit Quellenangabe.
4. **Sicherheits-KPIs von Tag 1 im CI messen** (Violation-Rate, Hallucinations-Check), A/B-Tests gegen die reine Regel-Engine fahren.
5. **Als Coach deinen eigenen Plan als Pilotcase nutzen:** du bist Nutzer und Domain-Experte in einer Person; das ist der kürzeste Feedback-Loop, den dieses Konzept haben kann.
6. **Rechtlich abgrenzen:** Disclaimer, DSGVO-Art-9-Prozess und Klärung der Medizinprodukt-Frage vor Public Launch.

---

## Reflexion: wie belastbar ist dieser Bericht?

**Solide (Primärvorlage):** die Rolle von progressive Overload, die Volumen-Dosis-Wirkung, die Äquivalenz von Periodisierungsmodellen für Hypertrophie, die RIR/RPE-Fenster für Effort, die Deload-Sicherheit, die Nische des Hybrid-Architekturmusters und das Risikoprofil von ungeschützten LLMs in Trainingskontexten. Diese Aussagen stammen aus Meta-Analysen, Position Stands und einem systematischen Review und wurden quer über mehrere unabhängige Quellen konsistent gefunden.

**Mittel (Praxisheuristiken):** konkrete Set-Zahlen pro Muskelgruppe (MV/MAV/MRV), Progressionsschrittweiten (2-10%), Pausenfenster, die "targeted deload"-Verfeinerung. Hier sind Richtung und Plausibilität gut, die Zahlenwerte sind Coaches-Erfahrungswissen und sollten im Produkt als konfigurierbare Defaults, nicht als Naturgesetze behandelt werden.

**Spekulativ / vorläufig:** die Überlegenheit von Multi-Agent-Coaching-Architekturen (Arvo), die Behauptung "die KI passt jedes Workout in Echtzeit optimal an" (Marktmarketing), und das Ausmaß, in dem LLM-SPTRec-Ergebnisse sich auf ein Ein-Personen-Startup reproduzieren lassen (der Aufwand für Wissensgraph und Feedback-Training ist erheblich; die Botschaft "Grounding + Validierung schlagen nacktes LLM" bleibt aber auch ohne eigene Modell-Feinabstimmung umsetzbar).

**Eigenes Voreingenommenheits-Risiko:** Quellen, die die eigene Schlussarchitektur (Hybrid) schön bestätigen, stammen teilweise von Dienstleistern, die genau diese Architektur verkaufen. Gegenmaßnahme war, die Kernthese zusätzlich an wissenschaftlichen Arbeiten (LLM-SPTRec, Sicherheits-Review) zu verankern; beide stützen das Muster unabhängig voneinander.

**Grobe Prüfung vor jeder Umsetzung:** jede im Produkt wirksame Trainingsregel sollte man einerseits in einem Unit-Test festhalten und andererseits benennen können, welche Quelle sie trägt und wie belastbar diese ist. Dieses Dokument liefert dafür die Startmatrix.