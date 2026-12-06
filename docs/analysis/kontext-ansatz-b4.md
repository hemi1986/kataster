# Kontext Ansatz B4 – Abfrage-CLI `q` mit Feature Pack: Vorher/Nachher

Stand 2026-12-06. Umgesetzt ist **B4** aus `kontext-phase-b.md`. Branch `b4-query-cli`, ausgehend von `origin/main` (d0bbaad).
`<COR>` = `/home/hemi/development/coreslopper`, nur gelesen; gemessen wurde auf einer Kopie von `docs/`, `CONTEXT.md` und
`.claude/project.json` mit der installierten Variante dieses Branches (Messskript: `docs/analysis/measure-q.mjs`).

## 1. Ergebnis in vier Sätzen

1. Jede Einzelabfrage ist **94–100 % kleiner** als die Datei, die sie ersetzt (Aggregat samt Datenmodell 1.564 statt 69.772 Wörter,
   Kontext 491 statt 64.922, ADR-Liste 734 statt 38.726, ein Konventionen-Abschnitt 187 statt 3.940). Gemessen, nicht geschätzt.
2. Der Feature Pack für `/feature` und `/shape` Schritt 1 hat in `<COR>` **4.000–11.300 Wörter** (5,6–15,8 Tsd. Tokens, Wörter × 1,4)
   statt der 136.000 Wörter (190 Tsd. Tokens), die der Skill-Text bisher zu lesen verlangte: **91–96 % weniger** nach dem Wortlaut der Anweisung.
3. Das ist die **Obergrenze der Anweisung**, nicht die gemessene Ersparnis je Lauf. Wie viel von den 73 Mio. Lese-Tokens (R4) tatsächlich
   entfällt, hängt davon ab, wie oft die Skills bisher ganze Dateien lasen statt zu suchen – das zeigen erst Läufe mit 0.12. Die Schätzung
   „30–60 % des Volumens, 20–45 Mio." aus Phase B bleibt **unbelegt**.
4. Gekostet wird einmalig: die geänderten Skill- und Agent-Texte sind zusammen ca. 300 Wörter länger (ca. 420 Tokens, nur dort, wo sie geladen werden);
   der `AGENTS.md`-Block bleibt bei 350 Wörtern, weil dafür ein Satz zu Paket-`AGENTS.md` entfiel.

## 2. Was gebaut ist

| Datei | Änderung |
|---|---|
| `.claude/lib/query.ts` (neu) | reine Funktionen über ein `QueryData`; Antwort = Text + dieselben Daten (`--json`); `QueryError` → Exit 2 mit den drei nächsten IDs |
| `.claude/skills/domain-model/scripts/q.ts` (neu) | CLI und einziger Leser der Dateien; Unterbefehle wie in B4 geplant |
| `.claude/lib/pack.ts` | `parseAdr`; `story-context.ts` nutzt es und `yamlBlock` aus `query.ts` (ein Renderer je Elementart) |
| `src/cli.mjs` | `kataster q …` delegiert an das installierte Skript |
| `src/install.mjs`, `.claude/settings.json`, `.opencode/opencode.jsonc` | `ALLOW` für `node .claude/skills/domain-model/scripts/*` in beiden Harnesses; `AGENTS.md`-Block: eine Zeile *Query* |
| Skill-Texte | `feature`, `shape`, `event-storming`, `adopt`, `groom-backlog`, `implement`, `architect`, `domain-model`, `user-stories` |
| Agent-Texte (beide Harnesses) | `code-reviewer` (ADRs, Konventionen nach Abschnitt), `acceptance-tester` (DoD) |
| `test/query.test.mjs` (neu) | 21 Tests: jeder Unterbefehl, Exit 2, `--json`, Leerprojekt, schreibt nichts, `ALLOW`, Kontext-Limit |
| `README.md`, `guide/concepts.md`, `templates/docs/workflow.md`, `AGENTS.md`, `CHANGELOG.md` | Befehle, Regel *Query*, Upgrade-Hinweis |

`npm test` (382 Tests) und `npm run typecheck --prefix .claude` sind grün.

**Abweichungen von B4:**

- `researcher` und `domain-architect` bleiben unverändert: Beide haben kein Bash (`tools`-Liste), `q` ist ein Shell-Aufruf. Ein Shell-Recht
  nur dafür würde sie lockern (Regel: nie Rechte lockern). Der aufrufende Skill kann ihnen `q`-Auszüge in die Aufgabe geben.
- Der Feature Pack öffnet **höchstens die drei besten Kontexte** der Treffer (Rang: Treffer der Elemente, plus Bonus, wenn ein Suchwort im Namen
  des Kontexts oder Aggregats steht); die übrigen stehen als Einzeiler (`q context BC-x`), höchstens zehn, dann „n more". Mit `--context`
  werden alle genannten geöffnet. Grund: In `<COR>` trafen Suchwörter wie *timing* 11–14 Kontexte, der Pack hatte 20.000–26.000 Wörter.
- `groom-backlog` liest `BACKLOG.md` nicht mehr, sondern `q stories`. Die Reihenfolge und die Gruppen des Backlogs liefert `q stories` nicht;
  Abhängigkeiten und Prioritätsfehler meldet weiter `backlog-health.ts`. Wer die Reihenfolge braucht, liest die Datei.

## 3. Messung in `<COR>` (Kopie, Stand HEAD)

Wörter = Leerzeichen-getrennte Token; Tokens = Wörter × 1,4 (Konvention aus Phase A), in Klammern Zeichen / 4.

**Schritt 1 von `/feature` und `/shape`.** *Vorher* = jede Datei, die der Text nannte, ganz: `events.yaml` 57.816 Wörter, ADRs (66 Dateien) 38.726,
Gap-Register 15.425, Datenmodell 11.956, as-is-Map 5.402, `BACKLOG.md` 3.911, Ziel-Map 1.704, Vision 765, Glossar 352 = **136.057 Wörter,
190 Tsd. Tokens (237 Tsd.)**. *Nachher* = Vision + `CONTEXT.md` ganz + `q feature-pack --find "<Idee>"`:

| Idee (Suchwörter) | Kontexte im Pack | Pack allein | Vision + Glossar + Pack | Tokens (w×1,4) | weniger als vorher |
|---|---|---|---|---|---|
| storyboard shot timing | Storyboard, ScriptedAudio, Bibles | 4.905 | 6.022 | 8,4 Tsd. | 96 % |
| publish release platform | Release, Publish, Board | 11.271 | 12.388 | 17,3 Tsd. | 91 % |
| sound library music | Library, SoundLibrary, ScriptedAudio | 4.034 | 5.151 | 7,2 Tsd. | 96 % |
| series bible character | Bibles, Library, Series | 5.838 | 6.955 | 9,7 Tsd. | 95 % |
| review approval generation queue | GenerationQueue, Release, Generation | 7.831 | 8.948 | 12,5 Tsd. | 93 % |

Die Größe schwankt mit dem Kontext: Release bringt 4.000 Wörter mit, weil seine offenen Hotspots ganz stehen (Regel aus B1: eine offene Frage
wird nie gekürzt). Ein Aufruf dauert 0,3–0,6 s (Parse aller Dateien, wie in B-M6 gemessen); es gibt keinen Index.

**Einzelabfragen** (Wörter der Antwort gegen die Datei, die sie ersetzt):

| Aufruf | `q` | Datei(en) | weniger |
|---|---|---|---|
| `q aggregate AGG-Storyboard` | 1.564 | `events.yaml` + Datenmodell: 69.772 | 98 % |
| `q context BC-Storyboard` | 491 | `events.yaml` + beide Maps: 64.922 | 99 % |
| `q adr list` | 734 | alle ADRs: 38.726 | 98 % |
| `q adr 0001` | 24 | 129 | 81 % |
| `q conventions "Module layout"` | 187 | 3.940 | 95 % |
| `q stories` | 235 | `BACKLOG.md`: 3.911 | 94 % |
| `q gaps BC-Storyboard` | 515 | Gap-Register: 15.425 | 97 % |
| `q gaps` (alle) | 11.930 | 15.425 | **23 %** |
| `q hotspots` | 9 | `events.yaml`: 57.816 | 100 % |

`q gaps` ohne Kontext spart wenig, weil das Register fast nur aus den erzeugten Zeilen besteht; der Nutzen liegt bei `q gaps BC-x` (und in B5).

## 4. Was nicht gemessen ist

- **Die Wirkung je Lauf.** „Vorher" ist, was der Text zu lesen verlangte. Phase A zeigt Lesevolumen aus echten Läufen (`events.yaml` 2,5 %, ADRs 2,4 %,
  Glossar 2,0 % …), aber nicht, welcher Teil davon ein ganzes Lesen war. Ein Lauf mit 0.12 in `<COR>` (z. B. drei `/feature`-Läufe) gibt die Zahl.
- **Ob ein Skill mit weniger Text etwas übersieht.** Gegenmittel sind gebaut: `q find`, der Hinweis „a whole file only to edit it", die Einzeiler der
  nicht geöffneten Kontexte und `Other contexts with matches`. Belegt ist es erst durch Läufe. Ein Anzeichen im Test: Für „storyboard shot timing"
  steht `BC-Timing` nicht unter den drei geöffneten Kontexten, wohl aber in der Liste der übrigen – das Suchwort *timing* trifft viele Kontexte.
- **Das Verhalten in OpenCode.** Skripte und Texte sind gemeinsam, die Berechtigung ist in beiden Konfigurationen (Test), ein echter OpenCode-Lauf fehlt.

## 5. Migration

Geprüft mit einer Installation vom Stand `origin/main` und dem Upgrade durch diese Version: neu sind `lib/query.ts` und `q.ts`, aktualisiert werden
die verwalteten Skill- und Agent-Dateien, `AGENTS.md` (Block), `settings.json` und `opencode.jsonc` (je eine `ALLOW`-Zeile); ein zweiter Lauf tut nichts.
Projektinhalte bleiben unberührt, es gibt keine Datenmigration. Ein `deny`/`ask` des Projekts gewinnt wie bisher (`src/permissions.mjs`).

## 6. Einschätzung

Die Messung belegt, was sie belegen kann: Antworten sind um eine bis zwei Größenordnungen kleiner als die Dateien, und der Pack bleibt auch bei
einer Idee, die mehrere Kontexte berührt, unter 12.000 Wörtern. Offen ist der Anteil an den 620 Mio. Tokens. Weil der Schritt-1-Text bisher ausdrücklich
alles zu lesen verlangte und das Ergebnis ohne Index auskommt (nichts wird veraltet), ist das Risiko gering; die Entscheidung über das Mergen liegt bei dir.
Danach: B5 (Gap-Register-Teil hängt an `q gaps`).
