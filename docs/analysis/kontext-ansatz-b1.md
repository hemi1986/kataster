# Kontext Ansatz B1 – Context Pack schlank und vollständig: Vorher/Nachher

Stand 2026-12-06. Umgesetzt ist **B1** aus `kontext-phase-b.md` (der Auftrag nennt keinen Ansatz; B1 ist dort der erste
ohne Abhängigkeit). Branch `context-pack-b1`, ausgehend von `origin/main` (cb00e4a), **nicht committet**. `<COR>` =
`/home/hemi/development/coreslopper`, nur gelesen (Kopie von `docs/`, `CONTEXT.md` und `.claude/project.json`, Stand
HEAD 38a25d4 mit Working Tree; `<COR>` ist inzwischen weitergelaufen).

## 1. Ergebnis in drei Sätzen

1. Der Pack wird kürzer, aber deutlich weniger als in B1 geschätzt: **−2,5 bis −4,6 Mio. Cache-Read-Tokens** statt
   5–10 Mio. (0,2–0,4 % von 1.128 Mio.).
2. Die Ersparnis tragen erledigte Hotspots und die ADR-Liste (−786 Wörter je Domain-Story). Der Datenmodell-Block
   nimmt davon fast die Hälfte zurück, weil er im Mittel 381 Wörter hat (geschätzt: 315 je Aggregat über alle 38
   Aggregate; bei den übrigen Stories sind es 54).
3. **Mit dem Schlüssel `glossary` in `<COR>` ist der Pack nicht mehr kürzer** (+1,5 Mio. nach Wörtern, −0,1 Mio. nach
   Zeichen). Die Glossar-Einträge der von einer Story genutzten Begriffe sind im Mittel 628 Wörter groß (475–1.102 in den fünf
   Stichproben), nicht 100–300.

Nach der Vorgabe („zeigt die Messung keine Ersparnis, wird der Ansatz nicht gemergt") ist das ein Grenzfall: Die
Ersparnis ist da, aber klein, und sie verschwindet, sobald das Glossar eingebunden ist. Die Entscheidung liegt bei dir;
meine Einschätzung steht in Abschnitt 6.

## 2. Was gebaut ist (Umfang B1, Punkte 1–5)

| Datei | Änderung |
|---|---|
| `.claude/lib/pack.ts` (neu) | reine Funktionen: `firstSentence`, `splitHotspots`, `adrListLines`, `headingBlocks`, `setHeadingLevel`, `dataModelBlocks`, `glossaryEntries`, `usedGlossaryEntries` |
| `.claude/skills/implement/scripts/story-context.ts` | Hotspots, ADR-Liste, Datenmodell, Glossar, Context Maps über `pack.ts` |
| `.claude/lib/config.ts` | `glossaryPaths`, `invalidGlossaryPaths`, Schlüssel `glossary` (Default `["CONTEXT.md"]`) |
| `.claude/lib/engineering.ts` | `glossaryFiles`; `loadGlossary` (für `check-language.ts`) liest alle gelisteten Dateien |
| `.claude/skills/domain-model/templates/data-model.md` | Format angeglichen: `## Aggregates` → `### AGG-… – <name>` |
| `.claude/skills/domain-model/SKILL.md` | ein Satz zu `glossary`, Format des Datenmodell-Blocks |
| `.claude/skills/implement/SKILL.md` | ein Satz in Schritt 3: was der Pack als Einzeiler führt und wo der Volltext liegt |
| `src/cli.mjs` | `doctor`: „Glossary files" (ungültiger Eintrag = Fehler), „Glossary files exist", „Glossary imports are listed" (Warnung) |
| `test/context-pack.test.mjs` (neu) | 18 Tests |
| `README.md`, `AGENTS.md`, `CHANGELOG.md` | Schlüssel `glossary`, Regel *Context pack*, Eintrag mit Upgrade-Hinweis |
| `docs/analysis/measure-context-pack.mjs` | das Messskript dieses Dokuments |

Beide Harnesses: nichts in `.opencode/` – Pack und `check-language.ts` sind gemeinsame Skripte. `npm test` (346 Tests)
und `npm run typecheck --prefix .claude` sind grün.

Abweichungen von B1: Die ADR-Zeile sagt zusätzlich, **wie viele** abgelöste, abgelehnte oder veraltete ADRs fehlen
(`Not listed: 4 …`), damit nichts ohne Hinweis verschwindet. Ein Hotspot ohne `resolution` erscheint mit seiner Frage
und dem Vermerk `(no resolution recorded)`. `glossary` mit leerer Liste oder ohne gültigen Pfad gilt als nicht gesetzt.

## 3. Migration

Geprüft mit einer Installation vom Stand `origin/main` und dem Upgrade durch diese Version:

- `upgrade` legt `.claude/lib/pack.ts` an und aktualisiert sechs verwaltete Dateien (`config.ts`, `engineering.ts`,
  `story-context.ts`, `domain-model/SKILL.md`, dessen Datenmodell-Vorlage, `implement/SKILL.md`); ein zweiter Lauf tut nichts.
- `.claude/project.json` und alle Projektdokumente bleiben unberührt (`cmp` identisch). Der Default von `glossary`
  ist das, was bisher gelesen wurde; es gibt keine Datenmigration.
- Der Migrationsschritt ist der `doctor`-Hinweis: Nennt `CONTEXT.md` eine Zeile `Imports: <Pfad>`, die `glossary`
  nicht auflistet, warnt `doctor` und nennt den Wert, den man setzen kann. Der Upgrade setzt den Schlüssel bewusst
  nicht selbst, weil er den Pack vergrößert (Abschnitt 5).
- Eine lokal geänderte verwaltete Datei bleibt ein Konflikt wie bisher. Der CHANGELOG-Eintrag steht unter *Unreleased*.

## 4. Vorher/Nachher

Methode: `docs/analysis/measure-context-pack.mjs` baut den Pack mit dem jeweiligen `.claude/` in einer Kopie von
`<COR>` (`docs/`, `CONTEXT.md`, `.claude/project.json`) und zählt Wörter (durch Leerraum getrennt) und Zeichen je
Abschnitt. Vorher = `.claude/` von `origin/main`, nachher = dieser Branch. „Mit Glossar" = dieselbe Kopie mit
`"glossary": ["CONTEXT.md", "docs/glossary.md"]`. Die Vorher-Werte stimmen mit Phase A, Abschnitt 4 überein
(4.629 / 4.669 / 5.715 / 1.713 / 1.659 Wörter).

### Die fünf Stories aus Phase A, Wörter je Pack

| Story | Vorher | Nachher | Nachher mit Glossar | Event-Storming-Teil | ADR-Teil | Datenmodell | Glossar |
|---|---|---|---|---|---|---|---|
| ST-125 (domain) | 4.629 | 4.635 | 5.746 | 1.327 → 942 | 1.825 → 1.591 | 0 → 625 | 0 → 1.111 |
| ST-110 (domain) | 4.669 | 4.362 | 4.846 | 2.118 → 1.395 | 1.688 → 1.454 | 0 → 650 | 0 → 484 |
| ST-100 (domain) | 5.715 | 4.889 | 5.606 | 3.526 → 2.383 | 1.289 → 1.055 | 0 → 551 | 0 → 717 |
| ST-090 (task) | 1.713 | 1.480 | 2.224 | 8 → 5 | 966 → 736 | 0 → 0 | 28 → 772 |
| ST-060 (task) | 1.659 | 1.429 | 1.939 | 168 → 168 | 966 → 736 | 0 → 0 | 0 → 510 |

ST-125 wird mit Datenmodell nicht kürzer (+6 Wörter): Die Hotspots sparen 385, der Datenmodell-Block kostet 625.

### Alle 145 Stories der Kopie, Mittel je Pack

| Gruppe | Stories | Vorher (Wörter) | Nachher | Nachher mit Glossar | Zeichen vorher → nachher → mit Glossar |
|---|---|---|---|---|---|
| domain | 64 | 4.049 | 3.644 (−10 %) | 4.270 (+5 %) | 27.863 → 23.774 → 27.673 |
| übrige (task, chore, spike, tech-task) | 81 | 2.032 | 1.762 (−13 %) | 2.315 (+14 %) | 14.180 → 11.061 → 14.525 |
| gewichtet wie Phase A (64 domain, 13 task) | 77 | 3.708 | 3.326 (−10 %) | 3.940 (+6 %) | 25.553 → 21.628 → 25.454 |

Nach Abschnitt, Domain-Stories, Wörter: Event-Storming-Teil 1.704 → 1.150 (−554), ADR-Teil 1.359 → 1.127 (−232),
Datenmodell 0 → 381, Glossar 2 → 2 (mit Schlüssel 628). Die übrigen Abschnitte (Story, Test-Titel, Context Maps,
offene Fragen) sind unverändert.

### Hochrechnung

Rechenbasis R2 aus Phase B: ein Token weniger in jedem Pack spart über den Messzeitraum rund 4.650 Tokens
Cache-Read. Gewichtet nach Phase A (64 Domain-, 13 Task-Stories):

| | Tokens je Pack | Cache-Read über den Messzeitraum |
|---|---|---|
| Nachher, nach Wörtern × 1,4 (Konvention von Phase A) | −535 | **−2,5 Mio.** |
| Nachher, nach Zeichen / 4 | −981 | **−4,6 Mio.** |
| Nachher mit Glossar, nach Wörtern × 1,4 | +325 | +1,5 Mio. |
| Nachher mit Glossar, nach Zeichen / 4 | −25 | −0,1 Mio. |

Die beiden Schätzungen liegen auseinander, weil Dateinamen und IDs (die ADR-Liste verliert die Dateinamen) mehr Tokens
kosten, als sie Wörter zählen. Ein echter Tokenizer wurde nicht eingesetzt: Das Zählen über die API hieße, Inhalte des
Projekts an einen externen Dienst zu schicken. B1 hatte 5–10 Mio. netto angesetzt; gemessen ist das die Hälfte bis ein
Zehntel.

Nicht gemessen und deshalb nicht angerechnet: der Rückgang der Greps nach Datenmodell und Glossar, den B1 als
Gegenposten ansetzt (B-M1: 0,4 % und 2,0 % der Tool-Ausgaben). Das lässt sich nur mit echten Läufen vor und nach dem
Ansatz belegen; B6 („unassigned" richtig zuordnen) wäre dafür die Voraussetzung. Die Rechenzeit des Packs wurde nicht
bewertet (die Werte der Läufe schwanken mit dem Dateicache).

## 5. Warum die Schätzung nicht hält

- **Hotspots:** B1 rechnete mit −749 Wörtern (Mittel der drei Domain-Stories aus Phase B). Über alle 64 Domain-Stories
  sind es −554; viele Stories haben weniger Hotspots als ST-100.
- **ADR-Liste:** B-M3 schätzte −730 Tokens nach Zeichen. Nach Wörtern sind es −232 (Dateinamen sind je ein Wort).
- **Datenmodell:** B1 schätzte 315 Wörter je Block (11.956 Wörter durch 38 Aggregate); die Aggregate, an denen
  Domain-Stories hängen, sind größer (381 im Mittel, 551–650 bei den drei Stichproben).
- **Glossar:** B1 schätzte +100–300 Wörter. Der Pack nimmt jeden Eintrag, dessen Begriff am Wortanfang im Story-Text
  vorkommt. Bei 232 Begriffen sind das 10–20 Einträge je Pack, darunter allgemeine Wörter wie *Line*, *Word*,
  *Section*; ein Eintrag hat mit `_Avoid_`- und `_UI_`-Zeilen 44–55 Wörter.

## 6. Einschätzung

- Der **Pack-Teil ohne Glossar** (Hotspots, ADR-Liste, Datenmodell-Fehler) spart 10–15 %. Das sind 2,5–4,6 Mio. und
  damit eine echte, aber kleine Ersparnis; die Qualität steigt, weil der Pack das Datenmodell endlich enthält.
- Der **Schlüssel `glossary`** ist ein Qualitäts-, kein Spar-Merkmal. Wer ihn in `<COR>` setzt, bekommt wieder einen
  so großen Pack wie vorher. Der Upgrade setzt ihn deshalb nicht.
- Ich würde B1 **nicht als Spar-Maßnahme** mergen. Als Fehlerbehebung (Datenmodell, Glossar-Import, ADR-Liste ohne
  abgelöste) ist er vertretbar. Wenn nur die Ersparnis zählt, wären die Hotspot- und ADR-Teile allein (ohne Datenmodell
  und Glossar) der kleinere Schritt mit dem besseren Verhältnis; das habe ich nicht gebaut, weil der Auftrag nichts
  umbaut.

## 7. Hinweise aus anderen Ansätzen (nicht gebaut)

- **Glossar-Treffer:** Die Begriffssuche (`\bTerm` am Wortanfang) trifft bei großen Glossaren allgemeine Wörter. Eine
  Grenze (nur Begriffe, die der Story-Text exakt oder mit Plural nennt, oder eine Obergrenze je Pack) würde das Glossar
  im Pack auf einen Bruchteil bringen. Das ist eine inhaltliche Änderung der Auswahlregel und gehört zu B4.
- **Datenmodell-Block:** Er enthält Tabelle, Lebenszyklus und Fremdschlüssel; der Pack könnte nur Invarianten und
  Attribute nehmen. Auch das ist eine Auswahlregel (B4, `q aggregate`).
- **`q hotspot HS-n`** (B4) ersetzt den Verweis „Full text: `docs/domain/events.yaml`" im Pack.
- **`check-language.ts`** liest mit gesetztem `glossary` auch die `_Avoid_`-Wörter des Produktglossars und kann in
  `<COR>` neue Warnungen melden. Das habe ich nicht gemessen, weil die Kopie keinen Code enthält.
- **ADR-Status:** Ein ADR ohne `status:` im Frontmatter steht als `(no status)` in der Liste; `doctor` meldet solche
  ADRs schon.
- **Satzgrenze:** Der erste Satz einer Resolution endet bei `. ` oder `; `; Abkürzungen wie `e.g.`, `i.e.` und `vs.`
  sind ausgenommen, andere (`approx. `) schneiden zu früh. Der Volltext bleibt über die ID erreichbar.

## 8. Offene Punkte

1. **Entscheidung:** mergen (als Fehlerbehebung), auf den Spar-Teil verkleinern oder verwerfen (Abschnitt 6).
2. Ob Worker und Reviewer mit dem Datenmodell im Pack wirklich weniger greppen, zeigt erst ein Lauf mit echten
   Stories. Dafür braucht es B6 oder einen Vergleich der Transkripte wie in Phase A.
3. Ob `glossary` in `<COR>` gesetzt wird, ist deine Entscheidung (`doctor` empfiehlt es für den Import
   `docs/glossary.md`).
4. Nichts committet und nichts gepusht; die drei Dateien in `docs/analysis/` aus Phase A und B sind weiterhin
   unversioniert.
