# Kontext Ansatz B2 – `implement/SKILL.md` aufteilen: Vorher/Nachher

Stand 2026-12-06. Umgesetzt ist **B2** aus `kontext-phase-b.md` (B1 ist als #43 gemerged). Branch `skill-split-b2`, ausgehend
vom `main` mit B1. `<COR>` = `/home/hemi/development/coreslopper`, nur gelesen (Transkripte, `.claude/` als Kopie für den
Upgrade-Test).

## 1. Ergebnis in vier Sätzen

1. Ein Worker liest 3.835 statt 5.620 Wörter (`<COR>`-Stand) beziehungsweise 5.555 (Stand `main`): **−1.720 bis −1.785 Wörter**.
   Nach der Formel aus Phase A sind das **ca. 11 Mio.** Cache-Read-Tokens (80 Worker-Sessions gemessen).
2. Die manuelle `/implement`-Sitzung spart 2.500–2.900 Wörter (18 Sitzungen, **3,9–4,9 Mio.**), der Marathon-Orchestrator
   höchstens **0,8 Mio.** Zusammen ca. **16 Mio. (1,4 %)** als Obergrenze; B2 hatte 9–20 Mio. angesetzt.
3. **Die in B2 angesetzte Orchestrator-Ersparnis durch `REVIEW.md` (6,5 Mio.) gibt es in `<COR>` nicht:** Von 15 Läufen liest
   nur eine Hauptsession `implement/SKILL.md` überhaupt per Read-Tool, und dann ganz.
4. **In `<COR>` kommt davon nichts an, solange die lokalen Änderungen nicht eingearbeitet sind:** beide `SKILL.md` sind dort
   geändert (Commit-Konventionen), der Upgrade behält sie, ein Worker liest dann die Regeln doppelt. Dafür gibt es jetzt
   einen `doctor`-Hinweis.

## 2. Was gebaut ist (Umfang B2, Punkte 1–4)

| Datei | Wörter | Inhalt |
|---|---|---|
| `implement/SKILL.md` | 5.555 → 2.245 | Einleitung, Tabelle *Cases*, *Two lanes*, Schritte 1, 2, 2a, 3, 4, 6, *When the story is wrong*; Kurzfassung der Schritte 5, 7, 8 mit Verweis |
| `implement/WORKER.md` | 1.590 | *Worker mode* (war 1.953 Wörter) |
| `implement/REVIEW.md` | 369 | Schritt 5 |
| `implement/FINISH.md` | 463 | Schritte 7 und 8 |
| `implement/PROTOTYPE.md`, `SPIKE.md`, `FOUNDATION.md` | 232, 138, 243 | 1b, *Spikes*, *Foundation stories* |
| `marathon/SKILL.md` | 3.038 → 2.305 | Kern; Verweise an den Stellen der Fälle |
| `marathon/RESUME.md`, `END.md`, `HARNESS.md` | 330, 297, 157 | *Resume*, *End of the run*, *Starting and continuing a worker* |
| `.claude/agents/story-worker.md`, `.opencode/agents/story-worker.md`, `.opencode/commands/implement.md` | | nennen `WORKER.md`; beide Agent-Texte bleiben bis auf Zeile 1 gleich |
| `src/cli.mjs` | | `doctor`: *Skill layout of implement/marathon* (Warnung) |
| `test/skill-size.test.mjs` (neu), `worker.test.mjs`, `marathon-state.test.mjs`, `install.test.mjs` | | siehe unten |
| `AGENTS.md`, `CHANGELOG.md` | | Regel *Skill size*; Eintrag mit Upgrade-Hinweis |

Beide Harnesses: Die Skill-Dateien liegen in `.claude/skills/` und werden von OpenCode genauso gelesen; der OpenCode-Worker lädt
den Skill mit dem `skill`-Tool und liest `WORKER.md` mit dem Read-Tool. Der Command `/implement` und `/marathon` in OpenCode laden
weiter nur den Skill.

Tests: `npm test` und Typecheck sind grün. Neu: Größenlimits, jeder in einer `SKILL.md` genannte Dateiname existiert und
jede Datei wird genannt, die Worker-Regeln aus `AGENTS.md` stehen in `SKILL.md` + `WORKER.md` (Entscheidung 6), die Agenten
verweisen auf beide Dateien, Installation und Upgrade bringen die Dateien (mit Manifest), `doctor` meldet das alte Layout. Die
Prüfung „keine Skill-Zeile sagt, `docs/reviews/` oder `docs/stories/metrics/` sei ohne den lokalen Fall zu committen" las nur
Dateien namens `SKILL.md` und liest jetzt alle `.md`-Dateien der Skills; sonst wären die verschobenen Texte ungeprüft.

### Abweichungen von B2

- **Zielgrößen verfehlt, bewusst:** `SKILL.md` 2.245 statt ≤ 2.000, `WORKER.md` 1.590 statt ≤ 1.200. `WORKER.md` ist gegenüber dem
  alten Abschnitt um 363 Wörter (19 %) gestrafft (Wiederholungen der Schritte, Beschreibung der Skript-Prüfungen, die das
  Skript selbst meldet). Weiter wäre es nur durch Streichen von Regeln gegangen; das schließt der Auftrag aus. Die Tests
  begrenzen die Dateien auf diese Werte plus Reserve (`SKILL.md` 2.250, `WORKER.md` 1.650, jede andere 1.200,
  `marathon/SKILL.md` 2.400).
- **`marathon/SKILL.md` bleibt bei 2.305:** Schritte 4 und 5 (ca. 1.400 Wörter) laufen in jeder Runde; sie auszulagern spart nichts.
- **`HARNESS.md` spart nichts:** Der Orchestrator liest die Tabelle in Runde 1, Schritt 2, also praktisch zu Beginn. Gebaut wie
  in B2 beschrieben; wer will, nimmt die 157 Wörter zurück in `SKILL.md`.
- **`REVIEW.md`:** Der Absatz zur Fast Lane steht nur noch in `SKILL.md` (Schritt 5), nicht doppelt.

## 3. Messung gegen `<COR>`

**Wer liest `implement/SKILL.md`?** (Transkripte `~/.claude/projects/-home-hemi-development-coreslopper`, Read-Aufrufe der Datei)

| Leser | Sessions | Lesen | Anteil ganz |
|---|---|---|---|
| Worker (Subagent) | 80 | 82 | 82 von 82 ganz, ohne `offset`/`limit` |
| Hauptsession (Marathon-Orchestrator oder manuell) | 1 | 1 | ganz |

Dazu 18 manuelle `/implement`-Sitzungen (laden den Skill über das Skill-Tool, ganz) und 15 `/marathon`-Läufe. Die Orchestratoren
lesen die Review-Regeln, soweit sich das aus den Transkripten sagen lässt, nicht per Read-Tool aus `implement/SKILL.md`.

**Was gelesen wird, Wörter** (`<COR>` hat 5.620 und 3.038):

| Rolle | Vorher | Nachher | Differenz |
|---|---|---|---|
| Worker | 5.620 | 2.245 + 1.590 = 3.835 | −1.785 |
| Manuelles `/implement`, Domain-Lane (bis Schritt 8) | 5.620 | 2.245 + 369 + 463 = 3.077 | −2.543 |
| Manuelles `/implement`, Fast Lane | 5.620 | 2.245 + 463 = 2.708 | −2.912 |
| Orchestrator, ohne Resume, bis zum letzten Schritt | 3.038 | 2.305 (+ 157 `HARNESS.md`) | −733, davon −627 echt (`RESUME.md`, `END.md` nicht geladen) |

**Hochrechnung** (Formel aus Phase A: Wörter × 1,4 × Folgeturns × Anzahl; Worker 55 Turns, Hauptsession 61; dieselbe Methode, also eine
Obergrenze ohne Kompaktierung):

| Posten | Rechnung | Mio. Cache-Read |
|---|---|---|
| Worker | 1.785 × 1,4 × 55 × 80 | **11,0** |
| Manuell, 18 Sitzungen | 2.543 × 1,4 × 61 × 18 (Untergrenze: `REVIEW.md` und `FINISH.md` von Beginn an gezählt); Obergrenze (3.375 − 194) × 1,4 × 61 × 18 mit `REVIEW.md` ab 60 % und `FINISH.md` ab 90 % der Turns | **3,9–4,9** |
| Orchestrator, 15 Läufe | 627 × 1,4 × 61 × 15 | **≤ 0,8** |
| `REVIEW.md` im Orchestrator (B2: 6,5) | gelesen in 1 von 15 Läufen | ≈ 0 |
| Summe | | **15,7–16,7 (ca. 1,4 % von 1.128 Mio.)** |

B2 nannte 9–20 Mio.; die Summe liegt darin, der Posten für den Orchestrator trägt aber nicht. Der Annahmenanteil „ab dem Schritt
gelesen" (40 % der Turns für `REVIEW.md`, 10 % für `FINISH.md`) ist geschätzt, nicht gemessen.

**Upgrade von `<COR>`** (Kopie von `.claude/`, Version 0.10.1, Upgrade mit diesem Branch): 12 Dateien angelegt, 21 aktualisiert, die
beiden `SKILL.md` und drei Skripte als Konflikt behalten. Lokal geändert ist in beiden `SKILL.md` die **Commit-Konvention**
(Conventional Commits, `chore(ST-NNN): start` statt `ST-NNN: start`) plus ein Abschnitt *Commits and the pull request*. Diese
Messages stehen jetzt auch in `WORKER.md`, `REVIEW.md`, `FINISH.md` und `PROTOTYPE.md`. Folge für `<COR>`: Bis die Änderungen
eingearbeitet sind (von Hand oder `upgrade --force` und neu anbringen), liest ein Worker `SKILL.md` alt (5.620) plus `WORKER.md`
(1.590) = **7.210 Wörter, also 1.590 mehr als vorher**; die neuen Dateien widersprechen dem alten Text nicht inhaltlich,
verwenden aber die plain-Messages. `doctor` auf der Kopie meldet *Skill layout of implement* und *… of marathon*.

## 4. Einschätzung

- Die Aufteilung trägt, wo sie gemessen werden kann: **11 Mio. beim Worker**, das ist mit B1 verglichen (2,5–4,6 Mio.) ein
  Vielfaches, bei kleinerem Risiko, weil nichts am Inhalt geändert wurde.
- Der Orchestrator-Teil von B2 war überschätzt; `HARNESS.md` ist reine Textverschiebung ohne Ersparnis.
- **Voraussetzung in `<COR>`:** die lokalen Commit-Konventionen in die neuen Dateien übernehmen. Das gilt für jedes Projekt, das
  `SKILL.md` angepasst hat; die Konvention wäre als Einstellung (`repo.commitMessages` o. ä.) besser aufgehoben als als Text in
  fünf Dateien. Das ist eine eigene Änderung und nicht gebaut.

## 5. Hinweise aus anderen Ansätzen (nicht gebaut)

- **Commit-Message-Vorlage in `project.json`** (siehe oben) würde Handarbeit beim Upgrade vermeiden und den Text in den Skills
  neutral halten.
- **`code-reviewer`/`acceptance-tester` laden `user-stories` (2.204 Wörter) und `ux-design`** per `skills:`; B2 fasst sie nicht an
  (Phase A, Posten 10; laut B2 „folgt später").
- **`adopt` (3.334), `feature` (2.060), `user-stories` (2.204)** liegen über der Zielgröße von 2.000 Wörtern; sie laufen phasenweise
  oder selten und sind nicht Teil von B2.
- **B3** (Beschreibungen, `AGENTS.md`-Block) bleibt unverändert; die neuen Dateien stehen nicht in der Skill-Liste und kosten
  im Präfix nichts.

## 6. Offene Punkte

1. `<COR>`: die lokalen Änderungen der beiden `SKILL.md` in die neuen Dateien übernehmen, dann die Messung wiederholen.
2. Ob die Orchestratoren die Review-Regeln wirklich aus `REVIEW.md` lesen, zeigt erst ein Marathon-Lauf mit diesem Stand; der
   Text in `marathon/SKILL.md` Schritt 4 nennt die Datei jetzt ausdrücklich.
3. Entscheidung, ob `HARNESS.md` bleibt oder zurück in `marathon/SKILL.md` geht.
