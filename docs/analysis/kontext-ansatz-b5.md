# Kontext Ansatz B5 – Abgeschlossenes aus dem Lesepfad: Vorher/Nachher

Stand 2026-12-06. Umgesetzt ist **B5** aus `kontext-phase-b.md`. Branch `b5-closed-out-of-read-path`, ausgehend von `origin/main` (2445996, nach B4).
`<COR>` = `/home/hemi/development/coreslopper`, nur gelesen; gemessen auf einer Kopie von `docs/`, `CONTEXT.md` und `project.json` mit der
installierten Variante dieses Branches.

## 1. Ergebnis in vier Sätzen

1. `BACKLOG.md` in `<COR>` (145 Stories, 130 `done`) hat **530 statt 3.911 Wörter** (−86 %); die 3.419 Wörter der erledigten Stories stehen in `DONE.md`.
2. Der Adoption-Report ist ab jetzt eine Datei je Slice; die Datei in `<COR>` hat 29.380 Wörter und wäre mit jedem Slice weitergewachsen.
3. **Die Ersparnis, die B5 in Phase B zugeschrieben wurde (ca. 5–7 Mio. Tokens), ist nach B4 zum größten Teil schon eingetragen:** `/feature`, `/shape` und
   `/groom-backlog` lesen `BACKLOG.md` nicht mehr, sondern fragen `q stories`; kein Skript liest die Datei (nur `render-backlog.ts` schreibt sie). Was bleibt, sind Lesezugriffe
   per Gewohnheit (`ls docs/stories`, `cat BACKLOG.md`) und Menschen – nicht gemessen.
4. Beim Adoption-Report fällt der Lesezugriff weg, weil `/adopt` ihn nicht mehr als „existing docs" liest; frühere Slices erkennt es über `ls docs/domain/adoption/`.

## 2. Was gebaut ist

| Datei | Änderung |
|---|---|
| `.claude/lib/discovery.ts` | `renderBacklog` nur offene Status + *Invalid Status*; neu `renderDone`, `FINISHED_STATUSES`; `writeBacklogMd` schreibt beide; `DONE.md` ist keine Story-Datei |
| `.claude/hooks/protect-files.ts`, `src/tool-ignores.mjs` | `DONE.md` geschützt wie `BACKLOG.md`; Formatter-Hinweis von `doctor` |
| `adopt/SKILL.md`, `guide/brownfield.md` | Report je Slice nach `docs/domain/adoption/<YYYY-MM-DD>-<slice>.md`, frühere Slices über `ls` und Repo-Map, alter `adoption-report.md` bleibt |
| `backlog`, `user-stories`, beide `ux-designer`, `templates/docs/stories/README.md`, `workflow.md`, `README.md`, `guide/concepts.md` | `DONE.md` genannt |
| `test/backlog-done.test.mjs` (neu) | offene vs. erledigte Stories, leere Fälle, Schutz, Linter ignoriert beide Dateien |

`npm test` (385 Tests) und der Typecheck sind grün. Beide Harnesses: nichts in `.opencode/` außer dem `ux-designer`-Satz; Hook und Skripte sind gemeinsam.

**Abweichungen von B5:** Die Zeile *Done and superseded* steht nur, wenn es solche Stories gibt. `gap-register.md` steht noch in der Eingabeliste von
`domain-architect` (kein Bash, also kein `q`; Änderung hieße ein Shell-Recht, siehe B4). Der Gap-Register-Teil ist sonst durch B4 erledigt (`q gaps`).

## 3. Messung in `<COR>`

| Datei | Wörter vorher | Wörter nachher |
|---|---|---|
| `docs/stories/BACKLOG.md` (145 Stories) | 3.911 | 530 (15 Zeilen) |
| `docs/stories/DONE.md` (130 Stories) | – | 3.419 |
| `docs/domain/adoption-report.md` | 29.380 | unverändert als Altbestand; neue Reports je Slice |

Ein Lesen der offenen Liste kostet 0,7 Tsd. statt 5,5 Tsd. Tokens (Wörter × 1,4). Die Differenz wächst mit jeder erledigten Story.

## 4. Nicht gemessen

- **Wie oft `BACKLOG.md` nach B4 noch gelesen wird.** Phase B rechnete 61 × 10 `/feature`-Läufe; diese Läufe lesen die Datei nicht mehr. Der Rest braucht Läufe mit der neuen Version.
- **Das Verhalten des Hooks bei einem Fehler in einer Story:** unverändert (rendert nur bei grünem Report).

## 5. Migration

Der PostToolUse-Hook, `story-status.ts`, die Backlog-Syncs und `render-backlog.ts` rufen `writeBacklogMd` auf und schreiben damit beide Dateien beim nächsten Story-Schreiben.
Bis dahin gilt die alte `BACKLOG.md`. Projektinhalte bleiben unberührt; ein bestehender Adoption-Report bleibt.

## 6. Einschätzung

Klein, risikoarm, mit echter Wirkung auf die Größe der Datei, aber die Einsparung an Tokens ist nach B4 nahezu eingerechnet – ehrlich nicht die 5–7 Mio. aus Phase B.
Der eigentliche Nutzen ist, dass die Datei nicht mehr mit der Projektlaufzeit wächst. Entscheidung über das Mergen bei dir.
