# Kontext Phase A – Messbericht

Nur gemessen, nichts geändert, keine Lösungsvorschläge. Stand 2026-12-06. `<COR>` = `/home/hemi/development/coreslopper`
(Kataster **0.10.1** installiert, nicht 0.7.1). Quellen: `docs/stories/metrics/*.json` (88 Dateien, 1.087 Einträge,
1.128 Mio. Cache-Read-Tokens), 96 Haupt-Transkripte in `~/.claude/projects/`, Marker in `.claude/state/metrics/`.
Die Metriken decken 99 % der Transkripte ab (1.128 von 1.138 Mio.). Token-Schätzung: Markdown 1,4 Tokens/Wort.
„Obergrenze" = Wörter × 1,4 × Folgeturns (Median Worker 55, Hauptsession 61) × Anzahl; sie sind Schätzungen, keine Messwerte.

## 1. Die zehn teuersten Stellen (nach Obergrenze der Ersparnis, Mio. Cache-Read-Tokens)

| # | Stelle | Messwert | Fundstelle | Begründung |
|---|---|---|---|---|
| 1 | Fixes Präfix jeder Session | ca. 300 Mio. (27 %); erster API-Call 48–60k Tokens (14 jüngste Sessions) | Transkripte; Anteil des Präfixes an Cache-Read: Haupt 32 %, Worker 25 %, Reviewer 28 % | Das Präfix wird in jedem Turn neu gelesen. Davon gehört Kataster nur ca. 4k Tokens (Nr. 8); der Rest ist Harness und Nutzer-Umgebung (siehe 2). |
| 2 | Kontext der Orchestrator-Hauptsession | Haupt-Stream 411 Mio. (36 %), mittlerer Kontext 156k je Nachricht; davon „unassigned" 288 Mio. | `marathon/SKILL.md` (eine Session über viele Stories) | Wächst über alle Stories des Laufs; überschneidet sich mit 1 und 3. |
| 3 | Phase `implementierung` | 247 Mio. (22 %), 75 Passes, 3,3 Mio. je Story; Worker-Kontext 35k am Start → 189k am Ende | `lib/metrics.ts` Phasen; `implement/SKILL.md` Schritt 3 | Kontextwachstum durch Tool-Ausgaben, nicht durch Dokumente. Das statische Präfix macht im Worker nur 25 % aus. |
| 4 | `review-code-reviewer` | 90 Mio. (8 %), 143 Passes, mittlerer Kontext 54k, Start 15,6k → Ende 71k | `agents/code-reviewer.md:24-25` | Liest Context Pack, ADRs, Conventions und Diff; 18 Nachrichten je Pass. |
| 5 | Worker liest `implement/SKILL.md` ganz | 5.511 Wörter ≈ 7,7k Tokens; 77 von 77 Workern; Obergrenze ca. 33 Mio. | `agents/story-worker.md:19`; Worker-Schritte laut `implement/SKILL.md:324` | Worker-Modus allein sind 1.953 Wörter (35 %). Die Schritte 1b, 5, 7, 8 (1.085 Wörter) führt der Worker nicht aus. |
| 6 | Conventions bei jedem Pass | `docs/engineering/conventions.md` 3.940 Wörter; Obergrenze bis ca. 33 Mio., Nutzung nicht belegt | `implement/SKILL.md:35`, `code-reviewer.md:25`, `acceptance-tester.md:29` | In 26 Transkripten 99 Zugriffe (32 `cat`, 67 `grep`/`sed`); wie oft ganz, ist nicht belegt. |
| 7 | Context Pack, dreifach gelesen (Worker, Code-Reviewer, Acceptance-Tester) | Domain-Pack 4.629–5.715 Wörter, Task-Pack 1.659–1.713; Obergrenze ca. 29 Mio. | `implement/scripts/story-context.ts`, `implement/SKILL.md:55` | Aufbau siehe Abschnitt 4. |
| 8 | Kataster-Grundlast (immer geladen) | ca. 14,8k Zeichen ≈ 3,7k Tokens; Obergrenze ca. 37 Mio. | `AGENTS.md` 1.239 Wörter, `CLAUDE.md` 34, Skill-Liste (13 Projekt-Skills) 3,4k Zeichen, Agent-Beschreibungen 1,8k, SessionStart-Hook 295 Zeichen | Nicht belegt, ob Subagents `AGENTS.md` mitladen; ohne sie ca. 22 Mio. |
| 9 | Einlesen in `/feature`, `/shape`, `/adopt` | Vor der ersten Frage 3.447–34.481 Wörter (Median ca. 9.000, 10 `/feature`-Läufe); Obergrenze ca. 22 Mio. | `feature/SKILL.md:70`, `shape/SKILL.md:50`, `adopt/SKILL.md:22` | Die Anweisung nennt rund 97k Wörter (139k mit ADRs). Gelesen wird tatsächlich mit `grep`/`sed`, nicht ganz. |
| 10 | `marathon/SKILL.md` im Orchestrator plus Skill-Preloads der Agents | 3.038 Wörter × 15 Läufe; Preloads `user-stories` 2.204, `ux-design` 1.481; Obergrenze ca. 8 Mio. | `marathon/SKILL.md`, `skills:` im Frontmatter der Agents | „Loop"-Abschnitt allein 1.668 Wörter. |

Regeln: Die Posten 1–3 überschneiden sich. Die statischen Dokumente (4–10) liegen jeweils unter 5 % der Gesamtmenge; den Großteil
bilden Kontextwachstum und Präfix.

## 2. Erklärung für „unassigned"

**Umfang:** 194 Einträge, 458 Mio. Cache-Read (41 % von 1.128 Mio.), 2.134 Min. Agentenzeit (56 % von 3.834 Min.) plus 1.676 Min.
Wartezeit. Auf Stories (ST) entfallen 426 Mio. und 1.963 Min., auf Features 31 Mio. und 172 Min. Verteilt auf 87 Ziele.
Nach Stream: Hauptsession 288 Mio. (63 %), `story-worker` 154 Mio. (34 %), Rest 16 Mio.

**Mechanismus** (`lib/metrics.ts:741-826`, `unassignedEntries`): Jede Nachricht und jede Zeitspanne außerhalb eines Passes
(`mark start` … `end`) kommt in den Topf des Ziels des **zuletzt gesetzten Markers** der Session. Das Fenster beginnt bei 1970 (`since`
= 0 der ersten Finalisierung), das ist kein Fehler. Es ist weder ein Messfehler noch eine Lücke (99 % abgedeckt) – es ist die
Zuordnungsregel, die Arbeit der Session auf ein beliebiges Ziel legt.

**Nachrekonstruktion** (Transkripte gegen Marker, 507 Mio., ±10 % zu den Dateien): nach dem letzten Marker der Session 201 Mio. (40 %),
zwischen zwei Passes 295 Mio. (58 %), vor dem ersten Marker 11 Mio. (2 %).

**Inhalt:**
- Hauptsession (Orchestrator): `marathon-state.ts`, `gh pr`, `git`-Befehle, Gespräche mit dem Nutzer, eigene Code-Edits ohne Phase.
- Worker: das vollständige Lesen von `implement/SKILL.md` vor `kontext start` (77 von 77), `worker.ts report`, Hand-back.
- Subagents ohne eigenen Marker zwischen ihren Passes: 174 Mio.

**Beispiele:**
- Session `054d0258` (`/marathon`, 2026-11-29): ein Eintrag „ST-094 / main", 241 Nachrichten, 16:58–18:08, 50 Min. Agent, 20 Min. Wartezeit, **87,7 Mio.** (19 % des
  Topfs). Inhalt: der Orchestrator schreibt ADR 0060/0061 auf Nutzerwunsch, editiert Code mit Python, fährt `tsc`/`vitest`, startet Worker für ST-095. ST-094 ist nur die zuletzt markierte Story.
- Session `88fa83bf` (2026-12-05, ST-107…124): derselbe Lauf arbeitet auch in `/home/hemi/development/domAIn` (Release) – das zählt in coreslopper-Stories.
- ST-090: 61 Min. Hauptsession plus 66 Min. `general-purpose` im Topf, 17 Min. Worker vor dem ersten Marker.

**Folge:** Die Story-Summen enthalten Arbeit anderer Stories und Arbeit außerhalb des Repos; die Zahl pro Story ist nicht belastbar.

## 3. Wer liest was (nur Einträge über 1.000 Wörter)

Größen in `<COR>`, Wörter. „Nur Teil nötig" = belegt durch tatsächliche Teil-Zugriffe oder durch die Anweisung selbst.

| Leser (Fundstelle) | Datei | Wörter | Nur Teil nötig? |
|---|---|---|---|
| `/feature` Schritt 1 (`feature/SKILL.md:70`), `/shape` (`:50`), `event-storming` (`:15`), `/adopt` (`:22`) | `docs/domain/events.yaml` | 57.797 | Ja: Transkripte zeigen nur `grep`/`sed`-Ausschnitte; `domain-architect` 12 Teil-Reads, 0 ganze |
| dieselben | `docs/domain/gap-register.md` | 15.425 | Ja (nur Treffer-Zugriffe, 148 Bash-Zugriffe in 29 Transkripten) |
| dieselben | `docs/architecture/data-model.md` | 11.956 | Ja (109 Bash-Zugriffe, 5 Teil-Reads des `domain-architect`) |
| `/feature`, `/shape`, `/adopt`, `architect` | `docs/adr/` (67 Dateien) | 41.797 | Ja (die Pack-Logik nimmt nur genannte ADRs ganz) |
| `/feature`, `/shape`, `/adopt` | `docs/domain/context-map.as-is.md` | 5.402 | Ja (der Pack nimmt nur `BC-`-Blöcke: 360–497 Wörter) |
| `/feature`, `/shape`, `groom-backlog` (`:33`) | `docs/stories/BACKLOG.md` | 3.911 | Für Grooming nein, für `/feature` ja |
| `/implement` (`:35`), `code-reviewer` (`:25`), `acceptance-tester` (`:29`), `/shape` | `docs/engineering/conventions.md` | 3.940 | Nicht belegt |
| Glossar (über `CONTEXT.md` importiert; kein Skill nennt es) | `docs/glossary.md` | 11.253 | Ja (224 `grep`/`sed`, 2 Teil-Reads, 58 `cat`) |
| nur geschrieben, nie als Lesen genannt (`adopt/SKILL.md:91,261,288`) | `docs/domain/adoption-report.md` | 29.380 | – (13 Transkripte greifen trotzdem darauf zu) |
| `story-worker` (`story-worker.md:19`), manuelles `/implement` | `implement/SKILL.md` | 5.511 | Ja: Worker braucht ca. 4.400 (ohne 1b, 5, 7, 8); manuell ohne Worker-Modus ca. 3.560 |
| Context Pack (Worker, Reviewer, Tester) | `story-context.ts`-Ausgabe | 1.659–5.715 | Teilweise (Abschnitt 4) |
| `/marathon` | `marathon/SKILL.md` | 3.038 | Nicht belegt |
| `/adopt` | `adopt/SKILL.md` | 3.334 | Nicht belegt (Phasen nacheinander) |
| `acceptance-tester` (Preload) | `user-stories/SKILL.md` | 2.204 | Nicht belegt |
| `ux-designer` (Preload) | `ux-design/SKILL.md` | 1.481 | Nicht belegt |
| `domain-architect` (Preload) | `domain-model/SKILL.md` | 1.004 | Nicht belegt |
| `code-reviewer` | `agents/code-reviewer.md` selbst | 1.044 | – |

Die 14 Dateien in `<COR>/.claude/rules/` tragen alle `paths:` und werden nicht dauerhaft geladen.

## 4. Context Pack, fünf Stories

| Story (Typ) | Wörter | Events-Auszug | ADR-Abschnitt | Context Maps | Glossar | Datenmodell |
|---|---|---|---|---|---|---|
| ST-125 (domain) | 4.629 | 1.327 (29 %) | 1.825 (39 %) | 497 (11 %) | 0 | 0 |
| ST-110 (domain) | 4.669 | 2.118 (45 %) | ca. 1.690 (36 %) | 360 (8 %) | 0 | 0 |
| ST-100 (domain) | 5.715 | 3.526 (62 %) | 1.289 (23 %) | 444 (8 %) | 0 | 0 |
| ST-090 (task) | 1.713 | 8 | 966 (56 %) | 0 | 28 (2 %) | 0 |
| ST-060 (task) | 1.659 | 168 (10 %) | 966 (58 %) | 0 | 0 | 0 |

- **ADR:** 966 Wörter sind eine feste Liste aller 66 ADRs (eine Zeile je ADR) in jedem Pack; die genannten ADRs kommen ganz dazu (330–860 Wörter).
- **Glossar:** höchstens 28 Wörter. Der Pack liest nur `CONTEXT.md` (352 Wörter, importiert `docs/glossary.md`).
- **Datenmodell:** in keinem der fünf Packs. Der Filter (`story-context.ts`, Abschnitt „Data model") sucht `##`-Überschriften mit dem Aggregate-Namen; `data-model.md` hat die Aggregate unter `## Aggregates` → `###`.
- Den Hauptanteil trägt der Events-Auszug (Domain-Stories 29–62 %), danach die ADR-Liste.

## 5. Belege: bestätigt oder korrigiert

| Beleg | Ergebnis |
|---|---|
| Kataster 0.7.1 | **Korrigiert:** 0.10.1 (`.claude/install.json`) |
| 64 Stories mit Metriken | **Korrigiert:** 77 Story-Dateien + 11 Feature-Dateien (64 ist die Zahl der `type: domain`-Stories) |
| `events.yaml` ca. 53.000 Wörter | **Korrigiert:** 57.797 |
| `gap-register` ca. 15.000 | Bestätigt: 15.425 |
| `data-model` ca. 10.000 | **Korrigiert:** 11.956 |
| `glossary` ca. 10.000 | Bestätigt (ca.): 11.253 |
| `adoption-report` ca. 29.000 | Bestätigt: 29.380 |
| 66 ADRs | **Korrigiert:** 67 Dateien, 41.797 Wörter |
| `/feature` rund 100.000 Wörter vor der ersten Frage | **Anweisung bestätigt** (ca. 97k, mit ADRs 139k); **tatsächliches Lesen korrigiert:** Median ca. 9.000, 3.447–34.481 Wörter |
| `implement` ca. 5.200 Wörter | **Korrigiert:** 5.511 (installiert 5.620) |
| `adopt` 3.300 / `user-stories` 2.200 | Bestätigt: 3.334 / 2.204 |
| `marathon` ca. 2.500 | **Korrigiert:** 3.038 |
| `implementierung` ca. 215 Mio. über 62 Stories | **Korrigiert:** 247 Mio. über 75 Stories |
| „unassigned" ca. 1.540 Min. und 380 Mio. über 64 Stories | **Korrigiert:** 1.963 Min. und 426 Mio. über 77 Stories (2.134 Min., 458 Mio. mit Features) |
| „Niemand weiß, was das ist" | Geklärt (Abschnitt 2) |
| `story-context.ts` stellt den Ausschnitt deterministisch zusammen | Bestätigt, mit Lücken: Datenmodell und Glossar leer (Abschnitt 4) |
| `implement/SKILL.md` enthält mehrere Modi in einer Datei | Bestätigt: Worker-Modus 1.953 Wörter (35 %) |

Nicht gemessen: Kosten in Dollar (Preise nicht in `project.json` geprüft), OpenCode-Sessions, ob Subagents `AGENTS.md` laden,
die Verteilung der Tool-Ausgaben im Kontextwachstum (Posten 2–4).
