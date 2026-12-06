# Kontext Phase B – Vorschlag

Stand 2026-12-06. Grundlage: `docs/analysis/kontext-phase-a.md` (im Folgenden „A"). In dieser Session wurde nichts
gebaut. `<COR>` = `/home/hemi/development/coreslopper` (Kataster 0.10.1). Ziel: weniger Kontext pro Session bei
gleicher Ergebnisqualität. Der Hebel ist, Ausschnitte abzufragen statt ganze Dateien zu lesen; ein Formatwechsel ist
kein Ziel.

## 0. Kernaussage

Die Dokumente sind der kleinere Hebel. Nach A sind 27 % Präfix (davon Kataster nur ca. 4k Tokens) und der Großteil
Kontextwachstum durch Tool-Ausgaben. Die Zusatzmessung unten (B-M1) zeigt: **58 % der gewichteten Tool-Ausgaben sind
Code und Tests**, Kataster-Dokumente (Domänenmodell, ADRs, Glossar, Konventionen, Gap-Register, Stories) zusammen ca.
13 %, Skill-Texte ca. 7 %, der Context Pack 3,5 %. Alle empfohlenen Kataster-Maßnahmen zusammen sparen nach der
Rechnung unten **ca. 45–85 Mio. von 1.128 Mio. Cache-Read-Tokens (4–8 %)**. Das lohnt sich, weil die ersten drei
Schritte billig sind. Es ist aber keine Halbierung. Größere Hebel liegen außerhalb des Payloads: die Nutzer-Umgebung im
Präfix (B7) und das Lesen von Code (Abschnitt 4, nicht bewertet).

| Rang | Ansatz | Ersparnis (Mio.) | Aufwand | Risiko |
|---|---|---|---|---|
| B1 | Context Pack schlank und vollständig (Ansätze 7 + 9) | 5–10 netto | klein | gering |
| B2 | `implement/SKILL.md` aufteilen, Worker liest nur seinen Teil (Ansatz 4) | 9–20 | klein–mittel | gering |
| B3 | Kataster-Grundlast kürzen (eigener Ansatz) | 4–7 | klein | mittel (Skill-Auslösung) |
| B4 | Abfrage-CLI `q` mit Feature Pack, ohne Index (Ansätze 1 + 2) | 20–45 | mittel–hoch | mittel |
| B5 | Abgeschlossenes aus dem Lesepfad (Ansatz 5) | 5–7 | klein | gering |
| B6 | „unassigned" richtig zuordnen (Ansatz 9) | 0 (Messqualität) | mittel | gering |
| B7 | Nutzer-Umgebung im Präfix (eigener Ansatz, kein Payload) | geschätzt 10–25 | Einstellung | gering |

Verworfen: SQLite-Index, `events.yaml` aufteilen, strukturierte Review-/Gap-Artefakte, Ansatz 7 im genannten
Wortlaut, MCP-Server (Abschnitt 3).

## 1. Rechenbasis

**R1 – Formel aus A:** Obergrenze = Wörter × 1,4 × Folgeturns (Worker 55, Hauptsession 61) × Anzahl.

**R2 – Pack-Faktor:** A nennt für den Context Pack eine Obergrenze von 29 Mio. Mittlere Pack-Größe, gewichtet nach
64 Domain- und 13 Task-Stories: (64 × 5.000 + 13 × 1.700) / 77 ≈ 4.450 Wörter ≈ 6.230 Tokens. Also gilt: **Jedes Token,
das aus jedem Pack verschwindet, spart über den Messzeitraum ca. 4.650 Tokens** (29 Mio. / 6.230).

**R3 – Präfix-Faktor:** Präfix ca. 300 Mio. bei 48–60k Tokens pro Präfix (Mitte 54k). Also spart **jedes Token, das
dauerhaft aus dem Präfix verschwindet, ca. 5.600 Tokens** (5,6 Mio. pro 1k Tokens). Das ist konservativer als die
A-Obergrenze für die Grundlast (37 Mio. / 3,7k = 10 Mio. pro 1k) und wird unten verwendet.

**R4 – Basis Tool-Ausgaben:** Cache-Read ohne Präfix sind ca. 828 Mio. Angenommen werden 75 % davon als Tool-Ausgaben,
also ca. 620 Mio. Die Anteile aus B-M1 beziehen sich darauf. Das ist eine Annahme, kein Messwert.

### Zusatzmessungen dieser Session (B-M)

- **B-M1 Tool-Ausgaben nach Ziel** (371 Transkripte in `~/.claude/projects/-home-hemi-development-coreslopper`, inkl.
  Subagents). Gemessen wurde die Länge jedes Tool-Ergebnisses × Zahl der folgenden Assistant-Nachrichten in derselben
  Datei, also wie oft es erneut gelesen wird. Kompaktierung ist nicht berücksichtigt, daher gelten nur die Anteile:

  | Ziel | Anteil |
  |---|---|
  | Code/Tests lesen (`cat`/`sed`/`grep`/Read außerhalb `docs/` und `.claude/`) | 58,4 % |
  | `implement/SKILL.md` lesen | 6,4 % |
  | `git diff`/`git show` | 4,9 % |
  | Ausgaben von Kataster-Skripten (ohne Pack) | 4,7 % |
  | Context Pack (`story-context.ts`) | 3,5 % |
  | `events.yaml` 2,5 · ADRs 2,4 · Glossar/`CONTEXT.md` 2,0 · Konventionen 1,6 · Gap-Register 1,4 · Stories 1,1 · Adoption-Report 0,6 · Datenmodell 0,4 · Context Maps 0,2 · BACKLOG/OPEN_QUESTIONS 0,2 · Reviews 0,2 | 12,6 % |
  | `verify.ts` | 0,4 % (im Schnitt 719 Zeichen – kein Hebel) |

- **B-M2 Erledigte Hotspots:** `<COR>/docs/domain/events.yaml` hat 279 Hotspots, **alle `resolved`**. Sie umfassen
  23.342 von 60.004 Wörtern (39 %); Commands 21 %, Aggregate 15 %, Events 11 %. Der Pack übernimmt jeden Hotspot,
  dessen `refs` ein gewähltes ID treffen, ohne nach Status zu filtern (`story-context.ts:115`). In den Domain-Packs
  sind das 546 / 943 / 1.465 Wörter (ST-125 / ST-110 / ST-100 = 12 / 20 / 26 % des Packs). ID plus erster Satz der
  `resolution` behalten 24 % davon.
- **B-M3 ADR-Liste im Pack:** 7.277 Zeichen (≈ 1.820 Tokens). Ohne Dateinamen, ohne Status bei `accepted` und ohne
  die 4 abgelösten ADRs sind es 4.347 Zeichen (≈ 1.090 Tokens). Nur 6 von 66 ADRs nennen überhaupt ein Domänen-ID
  (`AGG-`/`BC-`/`CMD-`/`EVT-`); für ST-100/110/125 nennt keine ADR deren Aggregat oder Kontext. Eine
  Relevanzfilterung über IDs ist deshalb nicht möglich. Der erste Satz von `## Decision` hat im Mittel 22 Wörter.
- **B-M4 Datenmodell im Pack ist ein Payload-Fehler:** `templates/docs/architecture/data-model.md` (vom Installer
  kopiert) schreibt `## Aggregates` → `### AGG-Example – <name>`. `.claude/skills/domain-model/templates/data-model.md`
  schreibt `## <Aggregate name> (\`AGG-…\`, …)`. Der Pack-Filter verlangt `##` und das ID in Backticks und passt nur
  zur zweiten Vorlage. `<COR>` folgt der ersten.
- **B-M5 Glossar im Pack:** `<COR>/CONTEXT.md` verweist mit der Zeile `Imports: docs/glossary.md` (232 Einträge im
  Format `**Term**:`) auf das Produkt-Glossar. Kataster kennt keinen Import, deshalb liest der Pack nur `CONTEXT.md`.
- **B-M6 Parse-Kosten:** `events.yaml` (423 KB) parsen dauert 132 ms, den ganzen Pack für ST-100 bauen 0,48 s.
- **B-M7 Konflikte:** 54 von 1.360 Commits ändern `events.yaml`, überwiegend `docs: adopt …` und Feature-Commits.
  Eine einzige Commit-Nachricht in allen Refs nennt „conflict". Der Marathon läuft seriell (`marathon-plan.ts` lehnt
  `--n` > 1 ab), und der Worker schreibt `events.yaml` nicht.
- **B-M8 BACKLOG:** 145 Stories, davon 119 `done`. `BACKLOG.md` hat 3.911 Wörter, davon gehören ca. 80 % zu `Done`.
- **B-M9 Gap-Register:** 635 Zeilen. Der generierte Block ist klein; der Rest sind 223 handgeschriebene `G-`-Zeilen in
  14 Abschnitten „Gaps found by the adoption of …" **ohne Statusspalte** (`# | Class | Gap | Evidence | Source |
  Priority`), dazu Entscheidungslisten.
- **B-M10 Grundlast:** Die 12 vom Modell aufrufbaren Skills haben zusammen 3.115 Zeichen Beschreibung (`feature`,
  `implement`, `shape`, `adopt`, `marathon` sind `disable-model-invocation` und erscheinen nicht). Der verwaltete
  `AGENTS.md`-Block hat in `<COR>` 531 Wörter.
- **B-M11 Präfix-Umgebung:** In `~/.claude/settings.json` ist `vercel@claude-plugins-official` global aktiv. Es bringt
  rund 50 Skill-Beschreibungen in jede Session, auch in `<COR>`. Nicht gemessen ist, seit wann es aktiv ist und wie
  viele Tokens es dort belegt.

## 2. Ansätze in empfohlener Reihenfolge

### B1 – Context Pack schlank und vollständig

Dieser Ansatz baut Ansatz 7 um und behebt zwei Fehler. Er kommt zuerst, weil er die billigste sichere Ersparnis bringt
und keine Migration braucht.

**Ersparnis (R2):**
- Erledigte Hotspots als Einzeiler: Domain-Packs im Mittel 985 Wörter → 236 Wörter, also −749 Wörter ≈ −1.050 Tokens.
  Mal 4.650 mal 0,83 (Domain-Anteil 64/77) ≈ **−4,1 Mio.**
- ADR-Liste kompakt: −730 Tokens × 4.650 ≈ **−3,4 Mio.**
- Gegenrechnung Datenmodell (nur das Aggregat der Story, im Mittel ca. 315 Wörter = 11.956 / 38 Aggregate):
  +440 Tokens × 4.650 × 0,83 ≈ **+1,7 Mio.** Dafür entfällt ein Teil der Datenmodell-Greps (0,4 % von 620 Mio. ≈ 2,5 Mio.).
- Gegenrechnung Glossar (Begriffe der Story aus dem importierten Glossar, geschätzt +100–300 Wörter): **+0,5–1,5 Mio.**
  Dafür entfällt ein Teil der Glossar-Greps (2,0 % ≈ 12 Mio.).
- **Netto ca. 5–10 Mio.** Dazu kommt Qualität: Der Pack liefert endlich, was sein Kopfkommentar verspricht.

**Aufwand:** klein (ein Skript, ein Hilfsmodul, Tests). **Risiko:** Die Nuance einer erledigten Hotspot-Frage geht im
Pack verloren; sie bleibt über ID und Datei erreichbar. **Migration:** keine; das Skript ist eine verwaltete Datei.
Ein lokal geändertes Skript meldet das Upgrade wie bisher als Konflikt. **Harnesses:** dasselbe Skript für beide,
nichts in `.opencode/`.

**Umsetzungsumfang:**
1. `.claude/skills/implement/scripts/story-context.ts`, Abschnitt Domain model:
   - Hotspots mit `status` ≠ `open` kommen nicht in den YAML-Block. Sie stehen danach unter
     `### Resolved hotspots (decisions)` als `- HS-n – <erster Satz der resolution>`. Erster Satz heißt: bis zum ersten
     `. `, `; ` oder Zeilenende, höchstens 200 Zeichen, sonst mit `…` abgeschnitten. Darunter folgt eine Zeile:
     *Full text: `docs/domain/events.yaml`* (nach B4: `q hotspot HS-n`).
   - Offene Hotspots bleiben unverändert im YAML-Block.
2. Abschnitt ADRs:
   - ADRs mit Status `superseded*`, `rejected` oder `deprecated` entfallen aus der Liste. Eine abgelöste ADR, die die
     Story nennt, kommt trotzdem ganz hinein.
   - Zeilenformat `- NNNN <Titel>`; `(proposed)` hinter dem Titel, wenn nicht `accepted`; `– full text below`, wenn die
     Story sie nennt.
   - Davor eine Zeile: *Files: `docs/adr/NNNN-*.md`*.
3. Abschnitt Data model:
   - Gesucht wird eine Überschrift der Ebene 2–4, die das ID enthält (mit oder ohne Backticks). Das Aggregat ist das
     `aggregate` der Story aus dem Frontmatter, bei einer Task-Story alle `AGG-`-IDs, die ihr Text nennt.
   - Der Block reicht bis zur nächsten Überschrift gleicher oder höherer Ebene. Dafür wird `contextBlocks` zu einem
     Helfer `headingBlocks(text, match)` verallgemeinert, für Context Maps und Datenmodell gemeinsam.
   - Zusätzlich wird `.claude/skills/domain-model/templates/data-model.md` an das Format von
     `templates/docs/architecture/data-model.md` angeglichen (`### AGG-… – <name>` unter `## Aggregates`).
4. Glossar: Neuer optionaler Schlüssel `glossary` in `.claude/project.json` (Liste von Pfaden, Default
   `["CONTEXT.md"]`), gelesen in `.claude/lib/config.ts`. Pack und `check-language.ts` lesen alle gelisteten Dateien
   mit dem bestehenden `**Term**`-Format. Die `domain-model`-Skill-Zeile zu `CONTEXT.md` nennt den Schlüssel in einem
   Satz.
5. Tests: Fixture mit offenem und erledigtem Hotspot, abgelöster ADR, Datenmodell im `###`-Format und zweiter
   Glossardatei. Dazu der Wortzählvergleich vorher/nachher für eine Domain-Story.

### B2 – `implement/SKILL.md` aufteilen, Worker liest nur seinen Teil

Das ist Ansatz 4, angewendet dort, wo A den Wiederleseverlust belegt.

**Ersparnis (R1):**
- Heute liest der Worker 5.511 Wörter. Danach liest er den Kern (ca. 2.050) plus `WORKER.md` (heute 1.928) = 3.980.
  −1.530 Wörter × 1,4 × 55 × 77 = **9,1 Mio.** Wird `WORKER.md` auf ≤ 1.200 Wörter gestrafft (W2 mit 928 Wörtern
  beschreibt dieselben Schritte noch einmal), sind es −2.260 Wörter = **13,4 Mio.**
- Orchestrator: `marathon/SKILL.md` Schritt 4 lässt einmal pro Lauf *5. Review* in `implement/SKILL.md` lesen. Wird
  dafür die ganze Datei gelesen (nicht belegt), spart `REVIEW.md` (392 Wörter) bis zu 5.100 × 1,4 × 61 × 15 ≈
  **6,5 Mio.**
- `marathon/SKILL.md`: *Resume* (324), *Starting and continuing a worker* (151) und *End of the run* (290) in eigene
  Dateien, die erst im jeweiligen Fall gelesen werden. *End of the run* kommt erst am Laufende dazu und sitzt deshalb
  in weniger Turns. Bis zu 765 × 1,4 × 61 × 15 ≈ **1 Mio.**
- Manuelles `/implement` liest ca. 2.900 statt 5.511 Wörter; die Zahl der Läufe ist nicht gemessen.
- **Zusammen ca. 9–20 Mio.**

**Zielgrößen:** `SKILL.md` ≤ 2.000 Wörter (der Normalfall, ca. 2,8k Tokens). Eine Datei für einen Modus oder Fall
≤ 1.200 Wörter. Ein per `skills:` vorgeladener Skill ≤ 1.000 Wörter. Heute liegen fünf Skills darüber: `implement`
5.511, `adopt` 3.334, `marathon` 3.038, `user-stories` 2.204, `feature` 2.060. In diesem Schritt werden nur
`implement` und `marathon` umgebaut. Für `adopt`, `feature` und `user-stories` belegt A keinen Wiederleseverlust (sie
laufen selten oder phasenweise), deshalb folgen sie später.

**Aufwand:** klein–mittel; vor allem Textverschiebung, beim Straffen von W2 sorgfältige Redaktion. **Risiko:** gering,
solange jeder Verweis den Dateinamen nennt. Ein Worker, der `WORKER.md` nicht liest, scheitert sichtbar am Report,
nicht still. **Migration:** keine. Neue Dateien kommen mit dem Upgrade (Skill-Verzeichnisse werden ganz kopiert und im
Manifest geführt); eine lokal geänderte `SKILL.md` ist wie bisher ein Konflikt. `OBSOLETE` bleibt unberührt.

**Umsetzungsumfang:**
1. `.claude/skills/implement/` aufteilen; die Wortzahlen beziehen sich auf heute:
   - `SKILL.md` (Kern): Einleitung, *Two lanes*, Schritte 1, 2, 2a, 3, 4, 6, *When the story is wrong*. Dazu eine
     Tabelle *Cases*: Fall → Datei → wann lesen. Ziel ≤ 2.000 Wörter.
   - `REVIEW.md` ← Schritt 5 (manuell und Orchestrator).
   - `FINISH.md` ← Schritte 7 und 8 (nur manuell).
   - `WORKER.md` ← *Worker mode* W1–W3. Straffen: W2 verweist auf die Kernschritte, statt sie zu wiederholen;
     Ziel ≤ 1.200 Wörter, ohne eine Regel zu streichen.
   - `PROTOTYPE.md` ← 1b. `SPIKE.md` ← *Spikes*. `FOUNDATION.md` ← *Foundation stories*.
2. Verweise anpassen:
   - `.claude/agents/story-worker.md:19` und `.opencode/agents/story-worker.md` Schritt 1: „Lies `SKILL.md` und
     `WORKER.md` aus `.claude/skills/implement/`."
   - `.opencode/commands/implement.md` (Absatz zu `--worker` nennt `WORKER.md`).
   - `marathon/SKILL.md` Schritt 4 (`REVIEW.md` statt *5. Review* in `SKILL.md`).
   - Jede Stelle, die „Worker mode" oder eine Schrittnummer der verschobenen Teile nennt (`grep -rn "Worker mode\|step 7\|5. Review"`
     über `.claude/`, `.opencode/`, `guide/`, `README.md`, `lib/worker.ts`-Ausgaben).
3. `.claude/skills/marathon/`: `RESUME.md` ← *Resume*, `HARNESS.md` ← *Starting and continuing a worker*, `END.md` ←
   *End of the run*. `SKILL.md` verweist an der jeweiligen Stelle mit einem Satz.
4. Ein Test (in `install.test.mjs` oder einem neuen `test/skill-size.test.mjs`) prüft die Zielgrößen für `implement`
   und `marathon` sowie, dass jeder in einer `SKILL.md` genannte Dateiname existiert.

### B3 – Kataster-Grundlast kürzen

Eigener Ansatz. A, Posten 8: 3,7k Tokens stecken in jedem Turn jeder Session.

**Ersparnis (R3):**
- Skill-Beschreibungen 3.115 → ca. 1.900 Zeichen: −300 Tokens.
- `AGENTS.md`-Block 531 → ≤ 350 Wörter: −250 Tokens.
- Agent-Beschreibungen (1,8k Zeichen) um ca. 500 Zeichen: −125 Tokens.
- Zusammen −675 Tokens × 5,6 Mio. pro 1k ≈ **3,8 Mio.**; nach der A-Methode 6,8 Mio. **Also 4–7 Mio.**

**Aufwand:** klein. **Risiko:** mittel. Die Beschreibungen entscheiden, wann ein Skill ausgelöst wird; zu knapp heißt,
dass er nicht mehr lädt. **Migration:** Der Block wird beim Upgrade ersetzt, wenn er unverändert ist; ein bearbeiteter
Block ist wie bisher ein Konflikt mit Hash in `blocks`. Die Beschreibungen sind verwaltete Dateien. **Harnesses:**
Skills sind gemeinsam. Agent-Beschreibungen stehen doppelt in `.claude/agents/*.md` und `.opencode/agents/*.md`, und
die `description` der Commands in `.opencode/commands/*.md` wird gleich gekürzt.

**Umsetzungsumfang:**
1. Jede `description` der 12 vom Modell aufrufbaren Skills auf ≤ 160 Zeichen kürzen. Form: was er tut, dann „Use when
   …" mit den Auslösewörtern. Die Liste der Inhalte gehört in den Text des Skills, nicht in die Beschreibung.
2. Den Block im Installer (`src/install.mjs`, Quelle des `AGENTS.md`-Blocks) auf ≤ 350 Wörter kürzen. Die Punkte
   *Worker*, *Marathon*, *Research*, *Reviews* und *Metrics* stehen bereits in den Skills, die in diesen Fällen geladen
   werden; sie werden je auf einen Halbsatz mit Skill-Namen reduziert oder entfallen. Bleiben müssen: *Profile*,
   *Map*, *Never guess*, *Language*, *1-command rule*, *Spec gate*, *Traceability*, *ADRs*, *Gate*.
3. Agent-Beschreibungen auf ≤ 200 Zeichen kürzen, in beiden Harnesses gleich.
4. Ein Test prüft die Obergrenzen (Beschreibung ≤ 160 bzw. 200 Zeichen, Block ≤ 350 Wörter).

### B4 – Abfrage-CLI `q` mit Feature Pack, ohne Index

Das sind Ansatz 1 und Ansatz 2, wobei die Prüfung von Ansatz 2 ergibt: SQLite ist nicht nötig. Der größte Kataster-Hebel,
aber erst an vierter Stelle, weil er der teuerste Schritt ist und B1 dafür die Renderer liefert.

**Ersparnis (R4):**
- Lesezugriffe, die `q` ersetzt: `events.yaml`, ADRs, Glossar, Gap-Register, Stories, Datenmodell, Context Maps,
  BACKLOG und Konventionen = 2,5 + 2,4 + 2,0 + 1,4 + 1,1 + 0,4 + 0,2 + 0,2 + 1,6 = 11,8 % von 620 Mio. ≈ 73 Mio.
- Eine Abfrage liefert gezielt das Element; `grep`/`sed` liefern Trefferzeilen mit Kontext oder zu weite Bereiche.
  Angenommen wird, dass 30–60 % des Volumens entfallen. Dieser Faktor ist **nicht belegt**. Ergebnis **ca. 20–45 Mio.**
- Zum Vergleich: A, Posten 9 (Einlesen in `/feature`, `/shape`, `/adopt`) nennt 22 Mio. als Obergrenze, nur für das
  Einlesen.

**Warum ohne Index:** Ein vollständiger Parse kostet 132 ms (B-M6), der ganze Pack 0,48 s. Eine Abfrage pro Turn ist
damit billig. Ein SQLite-Index bräuchte eine native Abhängigkeit oder das experimentelle `node:sqlite`, dazu eine
Invalidierung bei Branch-Wechseln und eine weitere Fehlerquelle. Die Dateien bleiben die einzige Quelle.

**Aufwand:** mittel–hoch (ca. 600–900 Zeilen TypeScript, Skill-Änderungen in 12 Dateien, Tests). **Risiko:** mittel.
Ein Skill sieht weniger als bei einem ganzen Read und übersieht womöglich etwas. Dagegen helfen `q find` und die Regel,
dass eine Datei ganz gelesen wird, wenn sie bearbeitet werden soll. **Migration:** keine Datenmigration. Das Upgrade
ergänzt eine `ALLOW`-Regel für ein reines Lese-Skript in beiden Harnesses; die Platzierung übernimmt wie bisher
`src/permissions.mjs`, und ein `deny`/`ask` des Projekts gewinnt.

**Umsetzungsumfang:**
1. `.claude/lib/query.ts` – reine Funktionen über `loadEventsModel`/`indexModel` (`discovery.ts`), `loadStories`,
   ADR-Dateien, Glossardateien (B1-Schlüssel `glossary`), Context Maps, `gaps.ts` und
   `docs/engineering/conventions.md`. Ausgabe ist kompaktes Markdown mit YAML-Ausschnitten aus demselben Renderer, den
   der Pack nutzt. Regel: ein Element mit seinen Feldern; verknüpfte Elemente nur als `ID – Name`.
2. `.claude/skills/domain-model/scripts/q.ts` – CLI. Unterbefehle:

   | Aufruf | Ausgabe |
   |---|---|
   | `q <ID>` | ein Element ganz (EVT, CMD, AGG, POL, RM, ACT, EXT, HS, BC, FLOW), Verknüpfungen als `ID – Name` |
   | `q aggregate AGG-x` | Aggregat mit Invarianten, Status, Evidenz; seine Commands und Events als Einzeiler; offene Hotspots; der Datenmodell-Abschnitt (B1-Helfer) |
   | `q context BC-x` | Aggregate (Status, Zahl der Invarianten), Commands und Events als Einzeiler, offene Hotspots ganz, Zahl der erledigten; Ziel- und Ist-Block der Context Maps |
   | `q hotspots [BC-x] [--all]` | offene Hotspots (Default) bzw. alle, erledigte als Einzeiler wie in B1 |
   | `q term <Wort>` | Glossar-Einträge, deren Begriff das Wort enthält |
   | `q adr list [--all]` | Einzeiler wie im Pack (B1); `--all` mit abgelösten |
   | `q adr NNNN [--full]` | Titel, Status, erster Satz von `## Decision`; `--full` den Volltext |
   | `q gaps [BC-x]` | generierte Zeilen der Aggregate des Kontexts; handgeschriebene `G-`-Zeilen, die das BC-ID, seinen Namen oder ein Aggregat-ID des Kontexts enthalten, markiert als *matched by text* |
   | `q stories [--status s]… [--feature f] [--context BC-x] [--type t]` | eine Zeile je Story: ID, Status, Typ, Titel; ohne Filter alle außer `done`/`superseded` |
   | `q conventions [Abschnitt]` | ohne Argument die Überschriftenliste, sonst den Abschnitt |
   | `q find <Wörter>` | Treffer in Namen, Beschreibungen, Regeln und Invarianten des Modells, in Story-Titeln, Glossarbegriffen und ADR-Titeln, je `ID – Name – Feld` |
   | `q feature-pack [--feature f] [--context BC-x]… [--find "<Wörter>"]` | siehe Punkt 3 |

   Gemeinsam: `--json` für Skripte. Ein unbekanntes ID endet mit Exit 2 und den drei nächsten IDs. Das Skript ist rein
   lesend.
3. **Feature Pack** (`q feature-pack`), das Gegenstück zum Context Pack für `/feature` Schritt 1 und `/shape` Schritt 1:
   - Treffer von `--find`.
   - Je Kontext (aus `--context`, sonst aus den Treffern) die Ausgabe von `q context`.
   - `q gaps` je Kontext.
   - `q stories` je Kontext bzw. Feature, ohne `done`, mit einer Zeile *n done*.
   - Die ADR-Einzeilerliste.
   - Die Glossarbegriffe, die in den Find-Wörtern vorkommen.
   - Research-Dateien, deren Frage ein Find-Wort enthält (Frage, Ablauf).
   - Kein ADR-Volltext und kein Datenmodell (beides gibt es über `q`).
   - Am Ende eine Zeile mit der Wortzahl.
4. `story-context.ts` nutzt die Renderer aus `query.ts`, sodass es einen Renderer pro Elementart gibt.
5. `ALLOW` für `node .claude/skills/domain-model/scripts/*` in `.claude/settings.json` und `.opencode/opencode.jsonc`.
   `kataster q …` in `src/cli.mjs` delegiert wie `lint-story` an das installierte Skript.
6. Skill- und Agent-Texte. Die Leseanweisung lautet jeweils: Abfrage zuerst, eine ganze Datei nur zum Bearbeiten.
   - `feature/SKILL.md:70`: Schritt 1 wird `q feature-pack` (mit Intake dessen Kontexte, sonst `--find` mit den
     Schlüsselwörtern der Idee), dazu `vision.md` und `CONTEXT.md` ganz.
   - `shape/SKILL.md:50`: entsprechend.
   - `event-storming/SKILL.md:15`: entsprechend.
   - `adopt/SKILL.md:22-25`: `q find`/`q context` statt Lesen des Bestandsmodells.
   - `domain-architect` in `.claude/agents/` und `.opencode/agents/`, Eingabeliste.
   - `code-reviewer` in beiden Harnesses, *Inputs*: ADRs über die Pack-Liste und `q adr NNNN`, Volltext nur für die
     ADR, die ein Finding zitiert; Konventionen über `q conventions`.
   - `acceptance-tester` in beiden Harnesses: DoD über `q conventions`.
   - `researcher` in beiden Harnesses: Auszüge über `q`.
   - `groom-backlog/SKILL.md:31-33`: `q stories`.
   - `architect`, `domain-model`, `user-stories`: je ein Satz zu `q`.
   - `implement/SKILL.md:35` (Konventionen über `q conventions` nach Abschnitt).
   - Im `AGENTS.md`-Block eine Zeile *Query: `q`*, die in B3s Budget passen muss.
7. Tests (`test/query.test.mjs`): Fixture-Modell mit allen Elementarten, je Unterbefehl erwartete Ausgabe, Exit 2 bei
   unbekanntem ID, `--json` gegen ein kleines Schema.
8. Doku: `README.md` (Befehlstabelle), `guide/`, Vorlage `templates/docs/workflow.md`.

### B5 – Abgeschlossenes aus dem Lesepfad

Ansatz 5. Er hängt für das Gap-Register an B4 (`q gaps`).

**Ersparnis:**
- `BACKLOG.md` nur offen: 3.911 → ca. 900 Wörter, also −3.000 × 1,4 × 61 × 10 `/feature`-Läufe ≈ **2,6 Mio.**
  `/shape`- und Grooming-Läufe sind nicht gezählt.
- Adoption-Report pro Slice: 0,6 % von 620 Mio. ≈ 3,7 Mio., davon fällt der Großteil weg ≈ **3 Mio.**
- Gap-Register und erledigte Hotspots sind in B1/B4 bereits gezählt.
- **Zusammen ca. 5–7 Mio.**

**Aufwand:** klein. **Risiko:** gering. `DONE.md` hält die erledigten Stories für Menschen sichtbar. **Migration:**
Der PostToolUse-Hook erzeugt `BACKLOG.md` und `DONE.md` beim nächsten Schreiben einer Story; bis dahin bleibt die alte
`BACKLOG.md` gültig. Ein bestehender `docs/domain/adoption-report.md` bleibt unangetastet als Altbestand.
**Harnesses:** Hooks, Skripte und Skills sind gemeinsam; der OpenCode-Plugin ruft dieselben Hooks auf.

**Umsetzungsumfang:**
1. `renderBacklog` (`.claude/lib/discovery.ts`) gibt nur die Abschnitte der offenen Status und *Invalid Status* aus;
   Fortschrittszeile und Zählerzeile bleiben. Dazu eine Zeile *Done and superseded: [DONE.md](DONE.md)*. Ein neues
   `renderDone`/`writeDoneMd` schreibt `docs/stories/DONE.md` mit denselben Tabellen für `done` und `superseded`.
   Davon betroffen:
   - `writeBacklogMd` ruft beide auf.
   - `.claude/hooks/protect-files.ts` schützt `DONE.md` wie `BACKLOG.md`.
   - `render-backlog.ts` schreibt beide.
   - Die Backlog-Sync-Regel „`BACKLOG.md` bleibt lokal" (`backlog/SKILL.md:54`) gilt auch für `DONE.md`.
   - `user-stories/SKILL.md:11,215` nennt beide Dateien.
2. `adopt/SKILL.md:91,261,288`: Der Report jeder Adoption kommt nach `docs/domain/adoption/<YYYY-MM-DD>-<slice>.md`.
   Frühere Slices erkennt `/adopt` über `ls docs/domain/adoption/` und die *adopted slices* der Repo-Map, nicht durch
   Lesen alter Reports. Die Report-Vorlage im Skill bleibt dieselbe.
3. Leselisten: `gap-register.md` und `adoption-report.md` verschwinden aus allen Leseanweisungen; wo B4 sie schon durch
   `q gaps` ersetzt hat, ist das erledigt. Reviews: keine Änderung. Sie machen 0,2 % aus, und Grooming liest nur die
   seit dem letzten Grooming.
4. Erledigte Hotspots bleiben in `events.yaml`; B1 und B4 blenden sie aus. Physisch verschieben ist zurückgestellt
   (Abschnitt 3).
5. Tests: `renderBacklog` ohne `done`, `DONE.md` erzeugt und geschützt.

### B6 – „unassigned" richtig zuordnen

Ansatz 9. Das spart keinen Kontext, macht aber die Zahl pro Story belastbar. Nur so lässt sich der Erfolg von B1–B5 pro
Story nachweisen, ohne wie in A Transkripte nachzurechnen. Der Schritt kann jederzeit parallel laufen.

**Ursache (A, Abschnitt 2):** Arbeit außerhalb eines Passes geht an das Ziel des zuletzt gesetzten Markers
(`lib/metrics.ts:741-826`). Nach dem letzten Marker 40 %, zwischen Passes 58 %. Konkret:
- Der Worker liest `implement/SKILL.md` vor `kontext start` (77 von 77).
- Der Orchestrator arbeitet zwischen den Passes ohne Phase.

**Aufwand:** mittel. **Risiko:** gering. Alte Metrikdateien behalten ihre Zuordnung; der Report kennzeichnet die
Regeländerung mit Datum. **Migration:** keine; neue Einträge folgen der neuen Regel.

**Umsetzungsumfang:**
1. Worker: Als erste Handlung, vor dem Lesen des Skills, steht
   `node .claude/skills/metrics/scripts/story-metrics.ts mark ST-NNN kontext start` in `.claude/agents/story-worker.md`
   und `.opencode/agents/story-worker.md`. Der spätere Start in Schritt 1.3 wird ignoriert (`lib/metrics.ts:553`: ein
   zweites `start` eines offenen Passes wird ignoriert).
2. Orchestrator: Neue Phase `orchestration` in `PHASES`. `marathon-state.ts` setzt `ST-NNN orchestration start` bei
   `claim` und `end` bei `result`, `escalate` und `release`, über denselben Schreibweg wie `story-metrics.ts mark`
   (die Hooks setzen den Aufrufer).
3. Regel in `unassignedEntries`: Nachrichten außerhalb jedes Passes gehen nicht mehr an das Ziel des letzten Markers,
   sondern in den Session-Topf `docs/stories/metrics/unassigned.json` (Schlüssel: Session). Der Report weist ihn pro
   Lauf aus.
4. `metrics/SKILL.md` (Phasentabelle), `metrics-report.ts` (Ausweis), Tests in `test/` für die neue Regel.

### B7 – Nutzer-Umgebung im Präfix

Eigener Ansatz; kein Payload. A, Posten 1: Das Präfix sind 27 % (ca. 300 Mio.), davon Kataster ca. 4k Tokens. Der Rest
sind Harness, Plugins und Connectors.

**Ersparnis (R3, geschätzt):** Wenn das Vercel-Plugin (B-M11) im Projekt 2–4k Tokens Skill-Beschreibungen beiträgt,
sind das 11–22 Mio.; andere Plugins und Connectors kommen dazu. **Nicht gemessen**; zuerst messen.

**Umfang:** kein Build. In einer `<COR>`-Session mit `/context` die Aufteilung des Präfixes ablesen. Danach entscheidest
du, ob `enabledPlugins` in `<COR>/.claude/settings.local.json` das Plugin dort abschaltet. Optional später ein
`doctor`-Hinweis „globale Plugins aktiv", falls sich die Messung bestätigt.

## 3. Verworfene und zurückgestellte Ansätze

- **SQLite-Index (Ansatz 2):** verworfen. Bei 132 ms Parse-Zeit gibt es nichts zu beschleunigen, und ein Index brächte
  eine native Abhängigkeit und Invalidierung bei Branch-Wechseln.
- **`events.yaml` aufteilen (Ansatz 3):** zurückgestellt bis zum Marathon mit N > 1. Konflikte sind nicht belegt
  (B-M7, serieller Lauf, der Worker schreibt das Modell nicht). Nach B4 liest niemand mehr die ganze Datei, und 450 von
  1.010 Elementen (Hotspots, Flows, Akteure) gehören keinem Kontext an und blieben in einer gemeinsamen Datei. Der
  Umbau wäre beherrschbar, weil alles über `loadEventsModel`/`validateEvents` läuft (dazu Hooks, `gaps.ts`-Links,
  Installer, Vorlagen), hätte aber keinen Nutzen.
- **Erledigte Hotspots physisch archivieren:** zurückgestellt. B1 und B4 nehmen sie aus dem Lesepfad; ob das
  Teil-Lesen beim Bearbeiten von `events.yaml` danach noch spürbar ist, zeigt erst eine Messung nach B4.
- **Strukturierte Review-Findings und Gap-Register (Ansatz 6):** verworfen. Kein Agent zählt eine Tabelle: Die Zahlen
  meldet der Reviewer in seiner Antwort, die `merge-blocker`-Tags zählt `marathon-state.ts` schon aus dem Markdown,
  und Reviews machen 0,2 % der Tool-Ausgaben aus.
- **Ansatz 7 im genannten Wortlaut:** verworfen. Der Pack enthält heute schon nur Titel und Status. Ein Entscheidungssatz
  für alle 66 ADRs (im Mittel 22 Wörter) würde ihn um ca. 1.450 Wörter vergrößern. Umgebaut als B1 Punkt 2 und
  `q adr NNNN`.
- **MCP-Server (Ansatz 8):** verworfen. Es gibt keinen konkreten Vorteil gegenüber dem CLI: Die Skripte laufen in
  beiden Harnesses schon per Shell, sind vorab freigegeben und können `--json` ausgeben. Dagegen spricht, dass die
  Tool-Schemas im Präfix landen, dem größten Posten. Rund 10 Werkzeuge à 150 Tokens kosten nach R3 ca. 8 Mio. und
  damit so viel, wie B1 spart. Außerdem wären zwei Harness-Konfigurationen zu pflegen; das verzögerte Laden von Tools
  gibt es nur in Claude Code.

## 4. Nicht bewertet – nächste Messung

Code- und Testlesen macht 58 % der gewichteten Tool-Ausgaben aus (B-M1). Ob ein Kataster-Hebel dort greift (z. B. die
betroffenen Dateien im Pack über `affected.ts`, wiederholtes Lesen derselben Datei, ganze Dateien statt Bereichen), ist
ohne Aufschlüsselung nach Datei und Wiederholung nicht seriös zu sagen. Vorschlag: ein Phase-A2-Lauf mit dem Skript aus
dieser Session (`/tmp/claude-1000/s/899974844310/scratchpad/toolout3.py`, nur temporär abgelegt), erweitert um Dateipfad und Wiederholungen, vor jeder Entscheidung dazu.

## 5. Entscheidungen

Die offenen Fragen sind entschieden (2026-12-06). Die Abschnitte B1–B7 gelten mit diesen Festlegungen.

1. **Erledigte Hotspots im Pack:** Einzeiler mit dem ersten Satz der Resolution, wie in B1. Ganz weglassen bringt nur
   0,8 Mio. mehr, und dann sieht der Worker nicht, dass eine Frage schon entschieden ist. Er würde sie im Zweifel
   erneut als `blocked` melden.
2. **Glossar-Import:** Schlüssel `glossary` in `project.json`. Projektfakten kommen aus `project.json` (AGENTS.md).
   Eine Import-Zeile in `CONTEXT.md` müsste geparst werden und wäre eine zweite Quelle. `doctor` gibt einen Hinweis,
   wenn `CONTEXT.md` eine Zeile `Imports:` enthält, die in `glossary` fehlt.
3. **Gap-Register:** Spalte `Status` (`open`/`closed`) für neue Zeilen. Eine Zeile ohne Status gilt als offen, daher
   ist keine Migration nötig. `q gaps` blendet `closed` aus und ordnet über den Textabgleich dem Kontext zu. Das kommt
   zu B4 (Filter) und zur Gap-Vorlage im `adopt`-Skill hinzu.
4. **BACKLOG:** erzeugtes `DONE.md`, wie in B5. Nur ein Zähler verlöre die Übersicht für Menschen, und das
   generierte `DONE.md` kostet nichts, weil keine Leseanweisung darauf zeigt.
5. **Metriken:** Session-Topf, wie in B6. B6 soll die Zahlen pro Story belastbar machen, und das geht nur, wenn
   Arbeit außerhalb eines Passes nicht mehr einer Story angerechnet wird.
6. **`WORKER.md`:** W2 darf verdichtet werden (Ziel ≤ 1.200 Wörter), ohne eine Regel zu streichen. Er verweist auf
   die Kernschritte, statt sie zu wiederholen. Ein Test prüft, dass jede Regel-Kennung aus AGENTS.md, die der Worker
   betrifft (Report-Status, `decisions`, keine Subagents, kein `CONTEXT.md`/ADR), im Text von `SKILL.md` + `WORKER.md`
   steht.
7. **Ort und Name der Abfrage:** `.claude/skills/domain-model/scripts/q.ts` und `kataster q`. Ein eigenes
   Skill-Verzeichnis bräuchte eine eigene `SKILL.md` mit Beschreibung im Präfix. Das widerspricht B3.
8. **Präfix-Umgebung (B7):** Die Messung blockiert nichts. B1–B3 sind unabhängig vom Ergebnis sinnvoll und kommen
   zuerst. Die `/context`-Messung in `<COR>` ist eine Minute Arbeit und kann jederzeit nebenher laufen; erst vor B4
   wird geprüft, ob sie die Reihenfolge verschiebt.

**Reihenfolge der Umsetzung:** B1 → B2 → B3 (je ein eigener PR), B6 parallel. Danach die B7-Messung auswerten, dann
B4 und B5.
