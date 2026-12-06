# Kontext Ansatz B3 – Grundlast kürzen: Vorher/Nachher

Stand 2026-12-06. Umgesetzt ist **B3** aus `kontext-phase-b.md` (B1 #43 und B2 #44 sind gemerged). Branch `context-b3`,
ausgehend von `main`.

## 1. Ergebnis in vier Sätzen

1. Die Grundlast sinkt um **ca. 710 Tokens** (Wörter × 1,4) beziehungsweise **ca. 840 Tokens** (Zeichen / 4); B3 hatte 675 angesetzt.
2. Nach R3 (5,6 Mio. pro 1k Tokens im Präfix) sind das **ca. 4,0–4,7 Mio.** Cache-Read-Tokens, nach der A-Methode
   (10 Mio. pro 1k) **ca. 7–8 Mio.**; angesetzt waren 4–7 Mio.
3. Ob die kürzeren Beschreibungen die Skills noch zuverlässig auslösen, **ist nicht gemessen** – das lässt sich ohne Lauf
   mit dem Modell nicht messen. Belegt ist nur, dass jedes Auslösewort bleibt (Test) und welche Skills in `<COR>` überhaupt
   vom Modell geladen werden (Abschnitt 3).
4. Die Ersparnis wirkt erst, wenn ein Projekt `kataster upgrade` ausführt; ein bearbeiteter `AGENTS.md`-Block bleibt ein Konflikt.

## 2. Was gebaut ist

| Posten | Vorher | Nachher | Differenz |
|---|---|---|---|
| 12 Skill-Beschreibungen (die ohne `disable-model-invocation`) | 3.104 Zeichen, 475 Wörter | 1.819 Zeichen, 286 Wörter | −1.285 Zeichen, −189 Wörter |
| 7 Agent-Beschreibungen (in beiden Harnesses gleich) | 2.020 Zeichen, 308 Wörter | 1.360 Zeichen, 200 Wörter | −660 Zeichen, −108 Wörter |
| `AGENTS.md`-Block (Standard) | 3.860 Zeichen, 531 Wörter | 2.457 Zeichen, 321 Wörter | −1.403 Zeichen, −210 Wörter |
| **Summe (Wörter × 1,4)** | | | **−710 Tokens** |
| **Summe (Zeichen / 4)** | | | **−837 Tokens** |

- Skill-Beschreibungen ≤ 160 Zeichen (vorher bis 413), Form: was er tut, dann „Use when …". Skills mit
  `disable-model-invocation: true` stehen nicht im Präfix und bleiben unverändert (ebenso die Commands in `.opencode/`).
- Agent-Beschreibungen ≤ 200 Zeichen. Gestrichen sind Sätze, die im Agent-Text selbst stehen (zum Beispiel „sein Urteil ist die
  Abnahme" beim `acceptance-tester`).
- Der Block hat im längsten Fall (Reviews und Metrics lokal) 346 Wörter. Die Punkte *Worker*, *Marathon*, *Research*,
  *Reviews* und *Backlog* sind auf eine Zeile *Workflows* mit Verweis auf den Skill gleichen Namens zusammengefallen;
  *Checks*, *Language* und *Profile* sind gestrafft, nichts von *Profile*, *Map*, *Never guess*, *Language*, *1-command rule*,
  *Spec gate*, *Traceability*, *ADRs*, *Gate* ist entfallen. Gestrichen ist der Schlusssatz „Keep this block short".
- `test/base-load.test.mjs` (neu): Grenzen (160 / 200 / 350 Wörter in beiden Varianten), eine Liste von Auslösewörtern je
  Skill, `Use`/`Read` in jeder Beschreibung, kein `: ` in einem einfachen YAML-Wert, gleiche Agent-Beschreibungen in beiden
  Harnesses, die neun Pflichtpunkte im Block.
- Zwei Tests prüften Text, der bewusst gekürzt ist (`**Marathon:**`, ``read-only `researcher` ``), und prüfen jetzt die Zeile *Workflows*.

## 3. Messung gegen `<COR>`

Welche Skills das Modell in `<COR>` lädt (Aufrufe des `Skill`-Tools, 380 Transkriptdateien, 152 Projektordner-Einträge):

| Skill | Aufrufe | | Skill | Aufrufe |
|---|---|---|---|---|
| writing-for-agents | 47 | | user-stories | 6 |
| tdd | 21 | | codebase-design | 3 |
| domain-model | 18 | | prototype | 2 |
| architect | 17 | | engineering-conventions, metrics, research | je 1 |
| grilling | 15 | | domain-modeling (alter Name) | 4 |
| ux-design | 8 | | | |

Gelesen heißt das: Die sieben am häufigsten geladenen Skills (`writing-for-agents`, `tdd`, `domain-model`, `architect`,
`grilling`, `ux-design`, `user-stories`) behalten ihre Auslösewörter; `writing-for-agents`, `tdd` und `grilling` waren schon
unter 160 Zeichen und sind **nicht** angefasst. Die Zahlen sagen nicht, ob ein Aufruf durch die Beschreibung oder durch einen
Skill-Text mit Namen ausgelöst wurde; sie zeigen nur, wo eine zu knappe Beschreibung am meisten kosten würde.

## 4. Grenzen der Aussage

- Die Ersparnis ist die Formel aus Phase A auf eine geschätzte Token-Zahl; gemessen ist die Länge der Texte, nicht der
  Präfix einer Sitzung (das wäre B7).
- Nicht gemessen: Auslösequote mit den neuen Beschreibungen. Wer sie prüfen will, vergleicht in `<COR>` nach dem Upgrade die
  Skill-Aufrufe je Sitzung mit der Tabelle oben.
- Eine OpenCode-Sitzung zeigt Skill-Beschreibungen nach eigener Regel; die Kürzung gilt für beide, die Ersparnis habe ich dort nicht gemessen.
