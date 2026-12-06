# Kontext Ansatz B6 – „unassigned" richtig zuordnen: Vorher/Nachher

Stand 2026-12-06. Umgesetzt ist **B6** aus `kontext-phase-b.md` (B1 #43, B2 #44, B3 #45 sind gemerged). Branch `context-b6`, ausgehend
von `main`. B6 spart **keinen Kontext** (0 Tokens); es macht die Zahl pro Story belastbar, an der B1–B5 gemessen werden.

## 1. Ergebnis in fünf Sätzen

1. Bisher ging jede Nachricht und jede Zeitspanne außerhalb eines Passes an die Story des **zuletzt gesetzten Markers**. Das war in `<COR>`
   **ca. 511 Mio. Tokens (41 % der Story-Summen) und ca. 3.450 Min. Agentenzeit**, die in Story-Zahlen standen, aber zu keiner Story gehörten.
2. Nach der neuen Regel bleibt auf einer Story nur, was ein **Worker** (ein Subagent mit Markern für genau eine Story) zwischen seinen
   Phasen tut, **ca. 175 Mio.**; die **Hauptsession** (315 Mio.) und alles Übrige (zusammen ca. 336 Mio., 1.800 Min.) liegen im **Topf der Sitzung**
   (`unassigned.json`), den der Report je Sitzung ausweist.
3. Der Worker liest `implement/SKILL.md` jetzt **nach** `kontext start` (erste Handlung in beiden Agent-Dateien): 19,1 Mio. von seinen 178,8 Mio.
   außerhalb eines Passes lagen vor dem ersten Marker; das ist jetzt die Phase `kontext`.
4. Der Orchestrator bekommt die Phase `orchestration` (von `claim` bis `result`/`escalate`/`release`, gesetzt von `marathon-state.ts` für die
   aufrufende Sitzung). Wie viel das abdeckt, ist **nicht** gemessen, weil es in den alten Daten keine solchen Marker gibt (Abschnitt 3).
5. Alte Metrikdateien behalten ihre Einträge; der Report nennt die Regeländerung mit Datum (2026-12-06) und zählt die betroffenen Einträge.

## 2. Abweichung vom Vorschlag in `kontext-phase-b.md`

B sagte: alle Nachrichten außerhalb eines Passes in den Session-Topf. Die Messung (Abschnitt 3) widerspricht dem für Worker: von deren
178,8 Mio. außerhalb eines Passes liegen nur 19,1 Mio. vor dem ersten Marker (Schritt 1 holt sie), **114,3 Mio. zwischen** zwei Phasen und **45,4 Mio.
nach** der letzten (`worker.ts report`, Übergabe). Das ist Arbeit an genau einer Story. In den Topf gelegt, fehlte sie in der Story-Zahl, und die
Zahl wäre zu klein statt zu groß. Deshalb gilt: **ein Subagent, dessen eigene Marker genau eine Story nennen, behält seine Arbeit zwischen den Phasen
auf dieser Story** (Phase `unassigned`, wie bisher). Alles andere geht in den Topf der Sitzung. Der Topf-Anteil der Worker (3,9 Mio.) sind Streams
ohne Marker oder mit mehreren Stories.

## 3. Messung gegen `<COR>`

Methode: Kopie von `<COR>` (Markerdatei mit umgeschriebenem `root`, `docs/stories/metrics/`, Preise) in ein Verzeichnis außerhalb; die neue
`collect`-Logik läuft über alle Sitzungen mit `finalized.json` leer; die Transkripte werden nur gelesen. `<COR>` ist nicht verändert. Die
Eingangsdaten sind die der alten Regel, die Pass-Einträge sind dieselben (gleiche Schlüssel).

| | Alte Regel | Neue Regel |
|---|---|---|
| Außerhalb eines Passes, auf Stories | 511 Mio. (3.449 Min.) | ca. 175 Mio. (Worker zwischen den Phasen) |
| Außerhalb eines Passes, im Topf der Sitzung | – (außer Sitzungen ohne Marker) | 336 Mio., 1.801 Min. Agent, 2.056 Min. Wartezeit, 38 Einträge |
| davon Hauptsession | auf Stories verteilt | 315 Mio. (62 %) |
| Marker-Phasen | 700 Mio. | 700 Mio. |
| Summe der Story-Zahlen | ca. 1.211 Mio. | ca. 875 Mio. (−28 %), davon 700 Mio. in Phasen |

- Je Sitzung stimmen alte und neue Summen überein (z. B. `054d0258`: 101,3 Mio. und 120 Min. in beiden); die Regel verschiebt nur, sie zählt nichts neu.
  Ausnahmen: die laufende Sitzung `88fa83bf` (wächst) und 1.398 Min. reine Zeit-Einträge der Sitzung `manual` (Marker ohne Sitzung), die der neue Lauf nicht
  einsammelt.
- **Schritt 1 (Worker-Marker):** 19,1 Mio. (11 % des Worker-Anteils außerhalb eines Passes) wandern von `unassigned` nach `kontext`.
- **Schritt 2 (`orchestration`):** nicht simulierbar. Als Untergrenze liegen **70,8 Mio.** der 315 Mio. Hauptsession-Nachrichten außerhalb eines Passes zwischen dem
  ersten und dem letzten Marker einer Story; der Zeitraum `claim` → erster Worker-Marker und letzter Marker → `result` kommt dazu. Der Rest (ca. 244 Mio. und mehr)
  ist Arbeit vor dem ersten `claim`, zwischen den Stories, der Lauf-Abschluss und Gespräche – der Topf.

## 4. Grenzen der Aussage

- Die Verschiebung ist gemessen (Wiedereinsammeln der echten Transkripte), die Wirkung von `orchestration` und des Worker-Markers im laufenden Betrieb nicht:
  das zeigt sich erst im nächsten Marathon-Lauf in `<COR>` nach `kataster upgrade`.
- Ein Marathon-Budget (`--budget-tokens`, `--budget-usd`) rechnet aus den Phasen der Stories der Lauf-Stories (jetzt mit `orchestration`) und nicht aus den
  Töpfen der Sitzungen; es zählt damit weniger als bisher (die Arbeit zwischen den Stories fehlt).
- Eine `orchestration`-Phase, die eine Sitzung offen lässt, schließt `SessionEnd` mit `unclosed`; setzt eine neue Sitzung (`resume`) das `result`, wird der Rest der Phase
  einer geschlossenen Phase gleicher Kennung nicht noch einmal geschrieben (Schlüssel gleich) – ein kleiner Fehlbetrag, aus dem Code gelesen und nicht getestet.
- Der Topf ist je Sitzung (`run`), nicht je Marathon-Lauf; ein Lauf über mehrere Sitzungen erscheint als mehrere Zeilen.
