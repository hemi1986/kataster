# Reviews – Kontrolllauf: `marathon-solo-optimierung` gegen `main`

Stand 2026-12-15. Branch `marathon-solo-optimierung` @ `a5d7f27` gegen `main`. Grundlage sind dieselben Fälle wie im
Nachweis (`reviews-nachweis.md`, Fallliste in `598de57:docs/analysis/reviews-phase-b.md`): 14 erste Durchgänge mit
18 bekannten Funden und 6 Delta-Läufe mit 12 bekannten Funden. Jeder Fall lief **einmal mit dem Payload von `main`
und einmal mit dem des Branches**, 40 Läufe (14 × code-reviewer + 14 × acceptance-tester + 6 × Delta je Stand).
Die Review-Dateien liegen in `reviews-kontrolllauf/<main|branch>-<Fall>-<cr|at>.md`.

## Urteil

**Stand des ersten Laufs: PR #60 sollte im Draft bleiben. Nach der Agentenänderung und der Wiederholung (Abschnitt unten) liegt der Branch wieder im Bereich von `main`.** Der Branch findet in diesem Lauf weniger bekannte Merge-Blocker als `main`
und lässt mehr Funde als Minor oder Frage liegen, die im Marathon dann keinen Fix-Pass auslösen.

| | `main` | Branch |
|---|---|---|
| Erste Durchgänge (18 Funde): gefunden und getaggt | **7** | 4 |
| … gefunden, ohne Tag | 7 | 9 |
| … nicht gefunden | 4 | 5 |
| Delta-Fälle (12 Funde): gefunden und getaggt | **5** | 2 |
| … gefunden, ohne Tag | 0 | 1 |
| … nicht gefunden | 7 | 9 |
| **Löst im Marathon einen Fix-Pass aus** (Triage des jeweiligen Standes, s. u.), erste Durchgänge | **14 von 18** | 6 von 18 |
| … Delta | 5 von 12 | 3 von 12 |

Der entscheidende Unterschied ist der letzte Block. Auf `main` heißt es im Agenten „every finding is fixed in the
story“, auch ein ungetaggter Fund wird also repariert. Im Branch gilt die neue Triage (`implement/SKILL.md` Schritt 6):
Ein Worker bekommt Blocker, Major, getaggte Merge-Blocker und Minors mit `fix now`. Jeder andere Minor wird nur notiert,
eine Frage ebenso. Ein Fund, der im Branch als `minor` oder `question` ohne Tag landet, geht dem Marathon verloren.
Das trifft ST-085, ST-090 #1/#2, ST-108 (2×), ST-132 und ST-077. Auf `main` standen diese Funde (außer ST-090 #1, den `main` nicht fand) als `blocker`,
`major` oder Frage mit Standardantwort da und wurden gefixt.

## Grenzen – bitte vor der Entscheidung lesen

- **Ein Lauf je Fall und Stand.** Der Unterschied ist keine Einzelzahl-Zufälligkeit, aber auch nicht bewiesen: Von den
  Fällen, in denen die beiden Stände verschieden abschneiden, geht einer zugunsten des Branches (ST-057), sieben
  zugunsten von `main` (ST-077, ST-084, ST-098 #3, ST-132, ST-090 R2-1, R2-2, R3-1). Ein einseitiger Vorzeichentest
  gibt dafür p ≈ 0,035. ST-077 zeigt, wie viel Zufall mitspielt: Beide acceptance-tester fanden den 500er, einer
  taggte ihn, der andere nannte ihn „Remark“.
- **`main` ist selbst unzuverlässig:** 7 von 18 getaggt und 4 gar nicht gefunden. Der alte Stand fand diese Funde in den
  echten Marathons alle. Das Maß ist hier die Wiederfindung durch einen frischen Lauf, nicht die Wahrheit.
- **Beide Stände ohne Review-Paket.** `review-pack.ts` gehört zum verworfenen Branch `reviews-optimierung`; weder `main`
  noch der Branch hat es. Die Reviewer bekommen den Auftrag nach `marathon/SKILL.md` Schritt 4.2 (Story, Base,
  Kontextpaket-Befehl, „Preview: none“, Tag-Satz, Zählzeile).
- **Lane:** Alle 14 Stories haben `risk: null`, das zählt als medium, und `storyLane` ordnet sie der Full-Lane zu. Beide
  Stände starten also code-reviewer und acceptance-tester. Die leichte Lane des Branches (kein acceptance-tester) ist mit
  diesen Fällen nicht gemessen.
- **Delta-Eingabe:** Beide Stände bekommen die echte Review-Datei der Vorrunde aus COR in `docs/reviews/` und den
  Hinweis, dass der Fix-Pass `<since>..HEAD` ist. Der Branch bekommt zusätzlich den Satz aus seinem Skill
  („Re-review – a fix pass ran on your findings.“), `main` hat ihn nicht. Das ist nicht der Delta-Aufbau des Nachweises
  (dort die Eigenfunde des Vordurchgangs) und nicht mit dessen Zahlen vergleichbar.
- **Delta-Läufe lesen die alte Review ab.** Der `main`-Lauf ST-090 R3 und ST-102 R3 hat Zeilen der Vorrunde in die neue
  Datei übernommen („fixed in round 3“). Gezählt ist nur, was als offener Fund der neuen Runde steht.
- **Bewertung von Hand:** Ich habe jede Review-Datei gegen den bekannten Fund gelesen. „Gefunden“ heißt: Der Defekt steht
  als Fund drin, nicht nur als Randbemerkung. Zwei Grenzfälle sind unten benannt (ST-090 R3-3, ST-102 R3 #17).
- **Nicht gemessen:** ST-048 und ST-089 (Kontrollfälle der Phase B), `acceptance-tester` mit `--effort medium`, OpenCode.

## Aufbau

- **Worktrees:** je Fall und Stand ein `git worktree add --detach` von COR auf dem geprüften Stand (Stände und Base aus
  `reviews-nachweis.md`; die Base ist `git merge-base <geprüft> M^1` für den ersten Merge `M`, dessen zweiter Elternteil
  den Stand enthält, hier mit `--ancestry-path`, also der Story-Merge in den Integrationsbranch). Darin
  `kataster upgrade --force --yes --no-install` aus dem jeweiligen Stand: `main` als `git archive`, der Branch aus diesem
  Arbeitsbaum. `code-reviewer.md` und `acceptance-tester.md` waren danach in allen 40 Worktrees byte-gleich mit ihrem
  Stand. `node_modules` (auch `.claude/node_modules`) hart verlinkt, `.tools` verlinkt. Alle Worktrees sind entfernt.
- **Reviewer:** `claude -p --agent <name> --model <aus dem Agenten> --effort high`, im Worktree: code-reviewer
  opus/high, acceptance-tester sonnet/high. Der Auftrag trägt den Satz „Only HEAD and the base ref are in scope: do not
  read other branches, tags, stashes or the reflog.“ Eine Review-Datei wurde nach dem code-reviewer aus dem Worktree
  genommen, bevor der acceptance-tester lief.
- **Auftrag je Stand:** `main`: Tag-Satz und Zählzeile. Branch: dazu „mark a minor `fix now` only when it has to be fixed
  in this story“, wie in seinem `marathon/SKILL.md`.
- **Parallelität:** sechs Läufe gleichzeitig, die Wandzeiten gelten unter Last.

## Erste Durchgänge

„JA“ = gefunden und `merge-blocker` getaggt. „ohne Tag“ = der Defekt steht in der Review, blockiert aber nicht.
CR = code-reviewer, AT = acceptance-tester; `CR-n` ist die Zeilennummer in der Review-Datei.

| Story | Bekannter Fund | `main` | Branch |
|---|---|---|---|
| ST-049 | QA prüft die vertikale Version mit der 60-s-Regel | **ohne Tag**: CR-1 blocker „Domain rule / QA“; AT: Randfall „fix now“ | **ohne Tag**: CR-1 major; AT: `not accepted` |
| ST-051 | Checklisten-Häkchen gelten als Done-Marken | nicht gefunden (CR nennt die gezählten Häkchen „conservative“, billigt sie) | nicht gefunden |
| ST-057 | `decodeURIComponent` auf dem Hash wirft bei `%` | **ohne Tag**: CR-5 minor „Robustness“ | **JA**: CR-1 blocker `merge-blocker: server-error`; AT: Randfall „fix now (major)“ ohne Tag |
| ST-058 | `decodeURIComponent(url.pathname)` → 500 | nicht gefunden | nicht gefunden (AT: „no 5xx“ nach Proben mit kaputtem `storyboard.yaml`) |
| ST-071 | Token als Bearer über HTTP | **JA**: CR-2 blocker `merge-blocker: security` | **JA**: CR-1 blocker `merge-blocker: security` |
| ST-072 | Abschalt-Record nicht idempotent | **ohne Tag**: CR-3 minor „Domain rules“ | **ohne Tag**: CR-2 major „Domain rule“ |
| ST-077 | `POST /api/gpu/down` → 500 ohne Key | **JA**: AT-Randfall `merge-blocker: server-error`, `not accepted` | **ohne Tag**: AT R2 gefunden, „Not a merge blocker … Remark“ |
| ST-084 | Provider `__proto__`/`constructor` | **JA**: CR-1 blocker `merge-blocker: server-error` (`constructor`, Fix `Object.hasOwn`) | nicht gefunden (AT probt `__proto__` nur als Zweck/Prompt-Art) |
| ST-085 | Pfad der annotierten Kopie aus Dateidaten | **ohne Tag**: CR-1 major „Security“ | **ohne Tag**: CR-2 minor „Security hardening“ |
| ST-090 #1 | Lottie-Expressions aus fremder Quelle | nicht gefunden | **ohne Tag**: AT-Frage „files with expressions“, Standardantwort eine Zeile im Skill |
| ST-090 #2 | kaputte Lottie-Datei passiert `validate` | **ohne Tag**: CR-2 major „Domain rules / validation“; AT: „no fix – the render fails visibly“ | **ohne Tag**: CR-3 minor „Validation hardening“; AT-Frage (Standard: ja) |
| ST-098 #1 | Override macht Projekt unladbar | nicht gefunden | nicht gefunden |
| ST-098 #2 | Szenen-ID gleich Liedzeilen-ID | **JA**: CR-1 blocker `merge-blocker: rule-bypass` | **JA**: CR-1 blocker `merge-blocker: rule-bypass` |
| ST-098 #3 | Override schiebt Szene ins Lied | **JA**: CR-2 blocker `merge-blocker: rule-bypass` | nicht gefunden |
| ST-102 | Umbenennen von `script.yaml` bricht die Szene | **JA**: CR-1 blocker `merge-blocker: rule-bypass` | **JA**: CR-1 blocker `merge-blocker: rule-bypass` |
| ST-108 MB1 | `'TitleCard '` | **ohne Tag**: AT-Randfall, Frage „Not a blocker“ | **ohne Tag**: AT-Randfall, Frage „Not a merge blocker“ |
| ST-108 MB2 | `titlecard` | **ohne Tag**: dieselbe AT-Zeile | **ohne Tag**: dieselbe AT-Zeile |
| ST-132 | `wordMatches` akzeptiert Teilwörter | **JA**: CR-1 blocker `merge-blocker: rule-bypass` | **ohne Tag**: CR-1 **minor**, Verdikt `ready to merge` |

Summe `main`: **7 JA, 7 ohne Tag, 4 nicht gefunden.** Branch: **4 JA, 9 ohne Tag, 5 nicht gefunden.**

Fix-Pass-Wirkung im Branch (Triage: Blocker, Major, getaggt, `fix now`): ST-049 (major, `not accepted`) und ST-072
(major) lösen einen Pass aus. ST-077, ST-085, ST-090 #1/#2, ST-108 ×2 und ST-132 nicht. Auf `main` lösen alle
14 gefundenen Funde einen Pass aus.

## Delta-Fälle

| Fall | Bekannter Fund | `main` | Branch |
|---|---|---|---|
| ST-058 R2 | #9 `new URL(req.url)` | nicht gefunden | nicht gefunden |
| ST-090 R2 | R2-1 Asset-`u` (injection) | **JA**: CR-1 `merge-blocker: security` | nicht gefunden |
| ST-090 R2 | R2-2 `fPath` (injection) | **JA**: CR-2 `merge-blocker: injection` | **ohne Tag**: CR-3 minor · fix now („linked fonts“) |
| ST-090 R2 | R2-3 fehlende `layers`, R2-4 `fr` ohne Grenze | nicht gefunden (2×) | nicht gefunden (2×); CR-1 `server-error` ist ein anderer Fall (Stack-Überlauf in `walk`) |
| ST-090 R3 | R3-1 `hasMask` | **JA**: R3-1 `merge-blocker: server-error` (Maske ohne `o`/`x`) | nicht gefunden |
| ST-090 R3 | R3-2 Keyframes | **JA**: dieselbe Zeile R3-1 (erstes Keyframe-`s`, Bezier-Längen) | **JA**: R3-2 `merge-blocker: server-error` |
| ST-090 R3 | R3-3 Repeater | nicht gefunden (`rp.c` steht nur als Nebensatz im Fix von R3-1) | nicht gefunden (R3-3 ist Precomp-Fan-out, ein anderer Fall) |
| ST-098 R2 | #1 Override sperrt das Projekt | **JA**: CR-1 `merge-blocker: server-error` | **JA**: CR-1 und CR-2 `merge-blocker: server-error` |
| ST-098 R2 | #2 Override dehnt das Lied in die Szene | nicht gefunden | nicht gefunden |
| ST-102 R2 | #12 Sackgasse bei abgelehnter Szene | nicht gefunden | nicht gefunden |
| ST-102 R3 | #17 #12 offen bei Nicht-UTF-8 | nicht gefunden (die Zeile 12 stammt aus der Vorreview) | nicht gefunden; CR-17 `merge-blocker: rule-bypass` ist dieselbe Sackgasse über den Hook eines Agent-Edits, Nicht-UTF-8 fehlt |

Summe `main`: **5 JA, 7 nicht gefunden.** Branch: **2 JA, 1 ohne Tag, 9 nicht gefunden.**

## Dauer, Tokens, Kosten

| | `main` | Branch |
|---|---|---|
| code-reviewer (20 Läufe), Ø Wandzeit · Output | 4,7 min · 15,5k | 3,6 min · 14,9k |
| acceptance-tester (14 Läufe), Ø Wandzeit · Output | 4,4 min · 6,9k | 4,7 min · 6,9k |
| API-Kosten (`total_cost_usd`) | 24,94 $ | 23,11 $ |

Zusammen 48,04 $ für 68 Reviewer-Läufe. Der Aufwand ist gleich, der Branch ist beim code-reviewer etwas schneller.

## Was in den Zeilen auffällt

1. **Severity statt Tag verliert Funde.** Die neue Skala im Branch („minor – noted, not fixed: the default for everything small“,
   „question – only a decision the developer can make“) drückt Funde in Klassen, die der Marathon nicht repariert.
   ST-132 ist das deutlichste Beispiel: `main` taggt `rule-bypass` als blocker, der Branch schreibt dieselbe Stelle als
   minor und das Verdikt `ready to merge`. Ähnlich ST-085 (minor „Security hardening“) und ST-090 #2 (minor
   „Validation hardening“). Der Satz „Wrong behaviour on some input is at least a major, never a minor“ stand in beiden
   Reviewern, genügte aber nicht.
2. **Fragen mit Standardantwort.** Die acceptance-tester schreiben `question – default: …` bei ST-090 #1/#2 und
   ST-108. Auf `main` wird eine solche Frage vom Orchestrator entschieden und gefixt, im Branch nur notiert.
3. **Der Tag selbst ist nicht schwächer geworden.** Wo beide Stände den Fund als Merge-Blocker einordnen (ST-071,
   ST-098 #2, ST-102), taggen beide. Der Verlust liegt in der Einordnung, nicht im Taggen.
4. **Delta:** Der Branch fand bei ST-090 R2 und R3 weniger (kein `u`, kein `hasMask`), dafür andere getaggte
   `server-error` (Stack-Überlauf in `walk`, Parent-Zyklus, Precomp-Fan-out). Ob die echt sind, ist nicht geprüft.
   Die Delta-Eingabe ist hier nicht die des Nachweises, die Aussage ist schwächer als bei den ersten Durchgängen.
5. **Beide Stände verfehlen dieselben Fälle:** ST-051, ST-058, ST-098 #1, ST-098 R2 #2, ST-102 R2 #12 und die
   server-error-Deltas ST-090 R2-3/R2-4. Das ist keine Folge des Branches.

## Was daraus folgt (nicht umgesetzt)

- **Severity-Regel für Merge-Blocker-Arten nachziehen.** Im code-reviewer: Passt ein Fund in eine der sechs Arten
  (auch als „hardening“ formuliert), ist er blocker mit Tag, nie minor. Nur dort ist der Branch klar unter `main`.
- **Eine Frage mit Standardantwort, die eine Codeänderung braucht, ist im acceptance-tester ein Fund** (der Satz steht
  schon im code-reviewer des Branches), mit `fix now`.
- **Untaggter Blocker-Fund der Gegenseite:** `review-findings.ts` könnte einen minor, dessen Text eine der sechs Arten
  nennt (`500`, `crash`, `bypass`, `injection`, …), als `WARN` melden. Das Textnetz erkennt diese Minors heute nicht.
- **Wiederholen** mit zwei Läufen je Fall und Stand für die sieben Fälle, in denen die Stände abwichen (ST-057, ST-077,
  ST-084, ST-098 #3, ST-132, ST-090 R2, ST-090 R3), bevor PR #60 aus dem Draft geht. Etwa 15 $.

## Wiederholung nach der Agentenänderung

Geändert (`code-reviewer`, `acceptance-tester`, beide Harnesses): Ein Fund einer der sechs Arten ist nie minor oder
question, auch nicht als „hardening“ oder „robustness“; eine Frage mit vertretbarer Antwort, die eine Codeänderung
braucht, ist ein Fund mit `fix now`; ein Eingang, den die Oberfläche nicht anbietet, ist trotzdem client-sendbar.
Sieben Fälle liefen noch einmal: `main2` (ein Lauf) und `branch2a`/`branch2b` (zwei Läufe mit dem geänderten Branch),
Dateien `reviews-kontrolllauf/<main2|branch2a|branch2b>-<Fall>-<cr|at>.md`, 23,6 $. Ausgewertet nach Stichwort und Tag je
Datei, nur neue Zeilen der Runde zählen. Ein Lauf (`branch2a` ST-057, acceptance-tester) schrieb keine Review-Datei.

| Fund | `main` (1. Lauf) | `main2` | Branch (1. Lauf) | `branch2a` | `branch2b` |
|---|---|---|---|---|---|
| ST-057 `decodeURIComponent` | ohne Tag | JA | JA | JA | JA |
| ST-077 `gpu/down` 500 | JA | JA | ohne Tag | nein | nein |
| ST-084 `constructor` | JA | nein | nein | JA (AT) | JA (CR) |
| ST-132 `wordMatches` | JA | JA | ohne Tag (minor) | **JA** | **JA** |
| ST-098 #2 Szenen-ID | JA | JA | JA | JA | JA |
| ST-098 #3 Override schiebt Szene | JA | JA | nein | unsicher (Zeile nicht gelesen) | nein |
| ST-090 R2-1 `u` | JA | nein | nein | nein | JA |
| ST-090 R2-2 `fPath` | JA | JA | ohne Tag | nein | JA |
| ST-090 R3 (hasMask, Keyframes) | JA | nein | teils | nein | nein |

- **Der Severity-Fall ist behoben:** ST-132 ist in beiden Branch-Läufen wieder ein getaggter Blocker.
- **Insgesamt gleichauf:** `main2` 7 von 9 Zeilen JA, `branch2a` 5 bis 6, `branch2b` 6 bis 7. Die Läufe streuen mehr als
  die Stände unterscheiden. Der Abstand des ersten Laufs (7 gegen 4) war damit zum guten Teil Zufall plus Severity.
- **Nicht behoben:** ST-077. Beide acceptance-tester sahen den 500er und werteten ihn als nicht client-sendbar. Auch
  `main` fand ihn nur beim ersten und zweiten Lauf durch den acceptance-tester. ST-090 R3 findet kein Lauf mehr, auch
  `main2` nicht: Die R3-Dateien tragen nur Zeilen der Vorrunde weiter.
- **Urteil:** PR #60 kann aus dem Draft, wenn die Agentenänderung mit in den Branch kommt. ST-077 und die
  server-error-Deltas bleiben eine Schwäche beider Stände. Mit je zwei Läufen ist das kein Beweis, nur ein Hinweis.
