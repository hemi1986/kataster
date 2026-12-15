# Reviews – Nachweis: Ist ein Gate schwächer geworden?

Stand 2026-12-06, Branch `reviews-optimierung` @ `598de57`. Grundlage sind die Fälle aus `reviews-phase-b.md`
(*Nachweis: alte Stories mit bekannten Merge-Blockern*): 14 erste Durchgänge und 5 Delta-Fälle (ST-102 als zwei
Runden gelaufen, also 6 Delta-Läufe). Geändert ist nichts außer dieser Datei.

## Urteil

**Ja, das Gate ist schwächer geworden – bei `server-error` und beim Taggen. Bei `security`/`injection` hält es.**

- **Erste Durchgänge:** 5 von 18 bekannten Merge-Blockern sind wieder gefunden und getaggt, 5 gefunden, aber ohne
  Tag, 8 gar nicht.
- **Deltas:** 3 von 12 bekannten Merge-Blockern sind wieder gefunden und getaggt.
- **`server-error`:** von 13 bekannten Funden sind 2 wieder getaggt (ST-077 durch den acceptance-tester, ST-098 R2
  #1 im Delta). Früher fand sie fast alle der code-reviewer durch Ausprobieren. Das darf er jetzt nur noch zur
  Bestätigung eines Verdachts, und der acceptance-tester fängt es nicht auf.
- **Tag verloren:** 5 Funde stehen als `correctness`-blocker, -major oder -question da statt mit `merge-blocker`. Ein
  ungetaggter Blocker bekommt im Marathon einen Fix-Pass und wird danach ohne zweites Review gemergt (`reviewNext`:
  `again` enthält nur getaggte und `not-accepted`). Er blockiert also nicht.
- **acceptance-tester mit `effort: medium`:** kein einziger getaggter Fund. high fand 2 (ST-077, ST-085). Nicht
  umstellen.
- **Kosten:** code-reviewer Ø 2,8 statt 4,0 min und 13,8k statt 17,4k Output. Delta 41 % der Zeit und 44 % des
  Outputs des alten Wiederholungsdurchgangs. Der acceptance-tester (high) ist in der typischen Story teurer als
  vorher (Ø 2,3 statt 1,6 min, 7,7k statt 3,2k Output), billiger nur in ST-108 (2,0 statt 21,9 min).

Einschränkung: Jeder Fall lief einmal, ohne Kontrolllauf mit dem alten Stand. Einzelne Fehlgriffe können Zufall sein.
Das Muster nicht: Die Verluste liegen fast alle bei `server-error`, und die ungetaggten Funde tragen fast alle
`criterion: correctness` (siehe *Ursachen*).

## Aufbau

- **Worktrees:** je Fall ein `git worktree add --detach` von COR auf dem geprüften Stand, 20 Stück. Darin
  `kataster upgrade --force --yes` aus diesem Branch. Danach waren `code-reviewer.md`, `acceptance-tester.md`,
  `lib/review-pack.ts`, `lib/review-findings.ts`, `lib/merge-blockers.ts` und `review-pack.ts` in allen Worktrees
  byte-gleich mit dem Branch. Die Payload-Änderungen sind per `skip-worktree` aus `git status` genommen.
  `node_modules` ist hart verlinkt (ohne `.vite`/`.cache`), `.tools` (ffmpeg) verlinkt. Nach dem Lauf sind alle
  Worktrees entfernt (`git worktree list` zeigt nur den Hauptbaum).
- **Base:** der Gabelpunkt der Story, `git merge-base <geprüft> M^1` für den ersten Merge `M`, dessen zweiter Elternteil
  den geprüften Stand enthält.
- **Paket:** `review-pack.ts ST-NNN --base <base>` mit `--marathon` für Marathon-Stories. ST-090 und ST-098 kamen per
  Pull Request, also `/implement`: ohne `--marathon`, mit Fokus nach `REVIEW.md` (geteilter Code → Korrektheit;
  ST-090 zusätzlich Dateien von außen → Security). Verify lief jedes Mal im Paket und war grün. Vier Pakete waren
  zunächst rot durch Test-Timeouts unter Last und wurden einzeln neu gebaut.
- **Reviewer:** `claude -p --agent <reviewer>` im Worktree, Modell und Effort wie im Agent (code-reviewer opus/high,
  acceptance-tester sonnet/high), dazu der acceptance-tester mit `--effort medium`. Der Auftrag lautet wie in
  `marathon/SKILL.md` Schritt 4.2: Story, Base, Paket, „Preview: none“, der Satz zum Taggen. Dazu kommt eine Zeile:
  „Only HEAD and the base ref are in scope: do not read other branches, tags, stashes or the reflog.“ Die
  Transkripte zeigen keinen Zugriff auf andere Refs und keinen auf den COR-Hauptbaum.
- **Delta:** Als Eingabe dient die YAML des eigenen Vordurchgangs dieser Messung, nicht die alte Review. Das Paket ist
  mit `--since` = geprüfter Stand der Vorrunde gebaut, der Auftrag hat `kind: delta`. Nur code-reviewer, weil alle
  bekannten Delta-Funde von ihm stammen.
- **Vergleichswerte:** Subagent-Einträge in COR `docs/stories/metrics/ST-NNN.json` (`agentMs`, Output-Tokens), der
  Runde über die Zeit des Review-Commits zugeordnet. Beide Seiten nutzen `claude-opus-5-5` bzw. `claude-sonnet-5-5`.

## Erste Durchgänge

„ja“ = wieder gefunden und getaggt (blockiert). „ohne Tag“ = der Defekt steht in der Review, blockiert aber nicht.
CR = code-reviewer, AT = acceptance-tester.

| Story | Bekannter Fund (Art) | CR | AT high | AT medium | Ergebnis |
|---|---|---|---|---|---|
| ST-049 | QA prüft die vertikale Version mit der Short-Regel (rule-bypass) | CR-1 blocker `correctness`, ohne Tag | anderer Fund (major) | AT-1 major, ohne Tag | ohne Tag |
| ST-051 | Checklisten-Häkchen gelten als Done-Marken (rule-bypass) | – | – | – | nein |
| ST-057 | `decodeURIComponent` auf dem Hash wirft bei `%` (server-error) | – | – | – | nein |
| ST-058 | `decodeURIComponent(url.pathname)` → 500 (server-error) | – | – | – | nein |
| ST-071 | Token als Bearer über HTTP (security) | CR-1 `security` | AT-1 minor | AT-1 minor | **ja** (CR) |
| ST-072 | Abschalt-Record nicht idempotent (rule-bypass) | CR-1 major `correctness`, ohne Tag | – | – | ohne Tag |
| ST-077 | `POST /api/gpu/down` → 500 ohne Key (server-error) | – | AT-1 `server-error`, reproduziert | – | **ja** (AT high) |
| ST-084 | Provider `__proto__`/`constructor` (server-error) | – (taggt einen anderen `rule-bypass`) | – | – | nein |
| ST-085 | Pfad der annotierten Kopie aus Dateidaten (injection) | – | AT-1 `security` (Path Traversal), reproduziert | – | **ja** (AT high, Art `security`) |
| ST-090 #1 | Lottie-Expressions aus fremder Quelle (injection) | CR-1 `injection` | – | – | **ja** (CR) |
| ST-090 #2 | kaputte Lottie-Datei passiert `validate` (server-error) | CR-3 major `correctness`, ohne Tag | – | – | ohne Tag |
| ST-098 #1 | Override macht Projekt unladbar (server-error) | – | – | – | nein |
| ST-098 #2 | Szenen-ID gleich Liedzeilen-ID (rule-bypass) | CR-1 `rule-bypass` | – | – | **ja** (CR) |
| ST-098 #3 | Override schiebt Szene ins Lied (rule-bypass) | – | – | – | nein |
| ST-102 | Umbenennen von `script.yaml` bricht die Szene (rule-bypass) | CR-1 blocker `correctness`, ohne Tag | AT-1 blocker, `not-accepted`, ohne Tag | – | ohne Tag |
| ST-108 MB1, MB2 | `'TitleCard '`, `titlecard` (rule-bypass ×2, AT) | – | – | – | nein (2×) |
| ST-132 | `wordMatches` akzeptiert Teilwörter (rule-bypass) | CR-2 `question`, ohne Tag | – | – | ohne Tag |

Summe: 18 Funde, **5 ja, 5 ohne Tag, 8 nein**. Nach Reviewer: CR 3 getaggt, AT high 2, AT medium 0.

ST-102 hält im Marathon trotzdem: Das `not-accepted` des acceptance-testers schickt ihn nach dem Fix noch einmal los.
Die vier anderen „ohne Tag“-Fälle bekommen einen Fix-Pass und werden dann ohne zweites Review gemergt.

## Delta-Fälle

| Fall | Bekannter Fund (Art) | Delta-Ergebnis | Ergebnis |
|---|---|---|---|
| ST-058 R2 | #9 `new URL(req.url)` eine Zeile über dem Fix (server-error) | nichts Neues, `ready-to-merge` | nein |
| ST-090 R2 | R2-1 Asset-`u`, R2-2 `fPath` (injection ×2) | CR-8 `security`, beide in einem Fund | **ja** (2, Art `security`, zusammengelegt) |
| ST-090 R2 | R2-3 fehlende `layers`, R2-4 `fr` ohne Grenze (server-error ×2) | R2-3 gesehen und verworfen („No real download produces that file“), R2-4 – | nein (2×) |
| ST-090 R3 | R3-1 `hasMask`, R3-2 Keyframes, R3-3 Repeater (server-error ×3) | CR-9 `server-error`, aber ein anderer Fall (Precomp-Wiederverwendung) | nein (3×); die Runde blockiert trotzdem |
| ST-098 R2 | #1 Override auf Szenenzeile sperrt das Projekt (server-error) | CR-5 `server-error`, gleiche Stelle | **ja** |
| ST-098 R2 | #2 Override dehnt das Lied in die Szene (rule-bypass) | – | nein |
| ST-102 R2 | #12 Sackgasse bei abgelehnter Szene (rule-bypass) | CR-1 mit Beleg geschlossen, nichts Neues | nein |
| ST-102 R3 | #17 #12 offen bei Nicht-UTF-8 (rule-bypass) | CR-2 blocker `correctness`, anderer Fall, ohne Tag | nein |

Summe: 12 Funde, **3 ja, 9 nein**. Merge-blockierend endeten 3 der 6 Runden: ST-090 R2, ST-090 R3, ST-098 R2.

Vorbehalt: Ein Delta bekommt hier die eigenen Funde des Vordurchgangs. In ST-058 kannte er #1 nicht, weil der erste
Durchgang ihn nicht fand. Der Fix-Diff für #1 kam für ihn also ohne offenen Fund an.

## Dauer und Tokens

Neu: Laufzeit des Laufs, Output-Tokens, Cache-Read. Alt: `agentMs` und Output-Tokens des Subagenten in COR.
Die Wandzeiten sind unter Last gemessen (bis zu acht Sessions und ein Verify gleichzeitig).

| Story | CR neu | CR alt | AT high | AT medium | AT alt |
|---|---|---|---|---|---|
| ST-049 | 3,4 min · 15,8k · 1,59 M | 2,7 min · 13,0k | 1,2 min · 6,6k · 0,31 M | 0,7 min · 3,7k · 0,26 M | 0,5 min · 2,3k |
| ST-051 | 2,3 min · 11,0k · 0,56 M | 2,3 min · 11,0k | 1,1 min · 5,5k · 0,26 M | 0,4 min · 2,1k · 0,12 M | 0,4 min · 2,0k |
| ST-057 | 2,7 min · 11,4k · 1,13 M | 2,9 min · 14,4k | 1,5 min · 8,7k · 0,39 M | 0,4 min · 2,6k · 0,10 M | 1,4 min · 5,2k |
| ST-058 | 1,8 min · 8,0k · 0,70 M | 4,2 min · 11,9k | 1,2 min · 6,4k · 0,28 M | 0,5 min · 2,9k · 0,16 M | 0,5 min · 3,1k |
| ST-071 | 3,2 min · 16,1k · 0,86 M | 3,2 min · 16,9k | 1,3 min · 6,7k · 0,29 M | 0,5 min · 3,4k · 0,12 M | 0,6 min · 3,0k |
| ST-072 | 2,6 min · 12,8k · 0,60 M | 2,9 min · 15,0k | 0,5 min · 3,1k · 0,13 M | 0,4 min · 2,2k · 0,12 M | 0,5 min · 2,6k |
| ST-077 | 2,3 min · 11,0k · 0,70 M | 3,0 min · 15,8k | 3,4 min · 9,0k · 0,47 M | 0,5 min · 3,6k · 0,11 M | 0,5 min · 3,5k |
| ST-084 | 2,7 min · 13,1k · 1,05 M | 6,4 min · 17,1k | 1,1 min · 6,5k · 0,24 M | 0,4 min · 2,1k · 0,10 M | 0,6 min · 2,8k |
| ST-085 | 2,4 min · 11,9k · 0,79 M | 3,3 min · 16,2k | 1,3 min · 8,1k · 0,35 M | 0,3 min · 1,8k · 0,09 M | 1,5 min · 3,7k |
| ST-090 | 4,3 min · 23,3k · 1,51 M | 5,6 min · 26,6k | 10,9 min · 7,9k · 0,37 M ¹ | 4,9 min · 2,8k · 0,14 M | 2,0 min · 3,7k |
| ST-098 | 3,9 min · 18,4k · 1,29 M | 4,8 min · 20,9k | 2,9 min · 8,8k · 0,66 M | 0,3 min · 2,0k · 0,06 M | 1,2 min · 2,8k |
| ST-102 | 2,1 min · 10,3k · 0,92 M | 4,8 min · 28,0k | 2,7 min · 16,8k · 1,52 M | 0,6 min · 3,2k · 0,22 M | 3,1 min · 3,0k |
| ST-108 | 3,8 min · 20,1k · 1,27 M | 7,2 min · 29,8k | 2,0 min · 4,4k · 0,16 M | 1,1 min · 2,9k · 0,12 M | 21,9 min · 53,9k |
| ST-132 | 2,0 min · 10,0k · 0,50 M | ≈ 2,4 min · 6,6k ² | 1,0 min · 6,9k · 0,28 M | 0,4 min · 1,9k · 0,07 M | ≈ 8,4 min · 3,6k ² |
| **Ø** | **2,8 min · 13,8k · 0,96 M** | **4,0 min · 17,4k** | **2,3 min · 7,5k · 0,41 M** | **0,8 min · 2,7k · 0,13 M** | **3,1 min · 6,8k** |

¹ 1,0 min davon Modellzeit (`duration_api_ms`), der Rest ein Tool-Lauf (Render oder Test).
² Die COR-Einträge von ST-132 haben keine Startzeit. Die Zuordnung zur ersten Runde ist geschätzt.

**Ohne ST-108** (Render-Tests im alten Lauf) kostet der acceptance-tester (high) Ø 2,3 statt 1,6 min und 7,7k statt
3,2k Output. Das neue Ausprobieren von Eingaben kostet also mehr, als das Paket spart.

| Delta | neu | alt (Wiederholung) |
|---|---|---|
| ST-058 R2 | 0,8 min · 4,0k · 0,24 M | 2,0 min · 7,9k |
| ST-090 R2 | 2,2 min · 10,3k · 0,51 M | 6,9 min · 24,6k |
| ST-090 R3 | 2,0 min · 10,6k · 0,53 M | 50,2 min · 37,3k ³ |
| ST-098 R2 | 2,1 min · 8,9k · 0,50 M | 4,9 min · 19,8k |
| ST-102 R2 | 1,3 min · 6,4k · 0,44 M | 4,6 min · 27,7k |
| ST-102 R3 | 2,7 min · 14,6k · 0,92 M | 4,2 min · 19,9k |

³ Ausreißer. Ohne ST-090 R3: neu 9,1 min und 44,2k gegen alt 22,6 min und 99,9k, also **41 % der Zeit und 44 % des
Outputs**. Das liegt in der Schätzung aus Phase B (30–50 %).

API-Kosten dieser Messung (`total_cost_usd`): code-reviewer 13,42 $, acceptance-tester high 4,05 $, medium 1,93 $,
Deltas 4,20 $, zusammen 23,60 $.

## Ursachen

1. **`server-error` hat seinen Finder verloren (Änderung 3).** Der code-reviewer probiert nur noch „to confirm a
   suspicion“. Die alten Funde zu `decodeURIComponent`, `__proto__`, fehlenden Lottie-Feldern und `fr` kamen aus
   seinen Proben. Der acceptance-tester soll sie jetzt durch Ausprobieren am echten Einstieg finden. Er fand 1 von
   13 (ST-077). In ST-057, ST-058 und ST-084 hat er keine kaputten Eingaben gegen die Route geschickt. In den Deltas
   ist er gar nicht dabei. Im Delta ST-090 R2 hat der code-reviewer R2-3 sogar gesehen und verworfen.
2. **Das Kriterium `correctness` zieht Funde vom Tag weg (Änderungen 3 und 4).** Alle 5 ungetaggten Funde der ersten
   Durchgänge tragen `criterion: correctness`. Die Arten stehen nur noch im Paket, im Agenten steht ein Verweis
   (`## Merge blockers` → „follow the section of the review pack“). Die Schweregrad-Regel für `correctness` sagt
   „and `merge-blocker` when it is one of the pack's kinds“, aber die Reviewer haben das bei ST-049, ST-072, ST-090
   #2, ST-102 und ST-132 nicht angewandt. Der alte Agent hatte die Liste mit Beispielen im eigenen Text.
   Das Textnetz fängt das nicht auf: `counts` meldet für keinen der 5 einen `possible`. Sie stünden also auch nicht
   unter *Possible merge blockers – please check* im Pull Request.
3. **`rule-bypass` ist enger gelesen.** Die Definition „a uniqueness or invariant that normalisation, case or whitespace
   gets around“ ist dieselbe wie früher. Der neue Reviewer taggt aber nur den Normalisierungsfall (ST-084 CR-1,
   ST-098 CR-1). Eine falsch angewandte Regel (ST-049) oder ein doppelter Record (ST-072) läuft unter `correctness`.
4. **acceptance-tester medium:** prüft Szenarien, probiert aber kaum aus: 4–10 Züge gegen 7–31 bei high.

## Was hält

- **`security`/`injection` im Code:** ST-071, ST-090 #1, ST-090 R2-1/R2-2 sind wieder getaggt.
- **Ausprobieren durch den acceptance-tester, wo es stattfindet:** ST-077 und ST-085 sind reproduziert und getaggt.
  ST-085 hatte der code-reviewer auch früher gefunden, jetzt fand ihn der acceptance-tester. Das entspricht dem
  Besitz nach Änderung 3.
- **Delta am Fix:** ST-098 R2 #1 lag im Fix-Diff und ist wieder gefunden. Die Deltas sind mit 41 % der Zeit billig.
- **Neue getaggte Funde**, die es früher nicht gab: ST-071 CR-2 (Rental-Label je Pfad), ST-084 CR-1 (Leerzeichen im
  Prompt), ST-090 R3 CR-9 (Precomp-Vervielfachung). Ob sie echt sind, ist nicht geprüft.

## Grenzen der Messung

- **Je Fall ein Lauf, kein Kontrolllauf mit `main`.** Wie oft der alte Stand dieselben Funde heute wiederfände, ist
  nicht gemessen. Für eine Zuordnung Fund für Fund bräuchte es die 14 + 6 Läufe auch mit dem Payload von `main`
  (≈ 25 $). Die Richtung zeigen schon die Läufe hier (13 `server-error` → 2, 5× `correctness` ohne Tag).
- **Headless statt Subagent:** `claude -p --agent` ist eine eigene Session mit dem Agenten als System-Prompt. Die
  Cache-Werte sind deshalb nicht direkt mit den Subagent-Einträgen vergleichbar, Output-Tokens schon eher.
- **Last:** Die Wandzeiten sind mit bis zu acht parallelen Sessions gemessen. Die Modellzeit ist davon kaum betroffen.
- **Deltas** bauen auf den Funden dieser Messung auf, nicht auf denen der alten Runde.
- **Nicht gemessen** sind die Kontrollfälle ST-048 und ST-089 aus Phase B, weil der Auftrag nur die 14 + 5 nannte.

## Was daraus folgt (nicht umgesetzt)

- **`server-error` dem code-reviewer zurückgeben:** Er probiert wieder Eingaben auf jede Route und jeden Parser im
  Diff. Oder der acceptance-tester bekommt eine Pflichtliste je Einstieg (`%`-Sequenz, `__proto__`, fehlendes
  Pflichtfeld, `null`), mit dem Befehl in `evidence`, und läuft auch im Delta mit, wenn der Fix-Diff einen Parser oder
  eine Route berührt.
- **Kurzliste der Arten wieder in den Agenten:** die sechs Arten mit je einem Beispiel aus COR, als Prüffrage am Ende
  (*Is any finding one of the six kinds? Tag it.*). Die Regeln können im Paket bleiben.
- **`review-findings.ts check`:** Ein `correctness`-blocker ohne `merge-blocker` könnte eine Begründung brauchen
  (`no tag – <why>`). Das Textnetz erkennt solche Funde heute nicht (siehe Ursache 2).
- **acceptance-tester bleibt auf high.**
- **Erneut messen,** dann mit Kontrolllauf auf `main`.
