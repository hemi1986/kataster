# Plan: Deterministischer Orchestrator (`kataster run`)

Status: Entwurf zur Umsetzung · 2026-12-15 · Basis `main` @ `cadb4a6` (Kataster 0.14.0)

**Grundregel:** Code steuert den Ablauf, das LLM füllt nur einzelne Schritte aus. Ein Programm im Terminal wählt
Stories, legt Worktrees an, startet je Schritt eine Headless-Session, prüft deren JSON, führt Gates aus und mergt. Es
schreibt als einziges den Zustand.

So ist der Plan zu lesen: Abschnitt 1 ist der Ist-Stand, 2 bis 5 legen das Design fest, 6 ist die Arbeit in Tasks. Jede
Entscheidung ist getroffen. Wo Michi sie noch ändern kann, steht **[OFFEN → Default]**, und umgesetzt wird der Default.
Weicht der Code an einer Stelle vom Plan ab, gilt der Code; die Abweichung kommt in die PR-Beschreibung.

**Nachtrag 2026-12-15 (nach T07):** Aus dem Erfahrungsbericht in `docs/specs/blog-feedback-ideas.md` sind die Prüfung der
Basis und das Flaky-Protokoll (T08b), der Fix-Diff im Re-Review (T09), das Nutzungslimit (T10, T13b, T16) und Kennzahlen
(T11, T14, T17) dazugekommen, aus `docs/plans/feature-spec.md` der Task T09b. Die Stellen tragen **[Nachtrag]**. T01 bis
T07 sind gemergt; was dort fehlt, ergänzt der genannte spätere Task.

**Nachtrag 2026-12-16:** Aus Issue #75 sind T09c (Probelauf mit `--dry-run`) und die Hypothese in T17 dazugekommen. In welcher
Reihenfolge die Tasks aller Pläne gebaut werden, steht in `docs/plans/README.md`. Aus dem ersten echten Lauf mit einem ganzen
Feature ist T09d dazugekommen.

---

## 1. Ist-Analyse

### 1.1 Wo der Ablauf heute steckt

| Ablauf | Ort | Wer entscheidet den Fortschritt |
|---|---|---|
| Feature → Stories | `.claude/skills/feature/SKILL.md`, `user-stories/SKILL.md` | Hauptsession im Dialog; der Linter `user-stories/scripts/lint-story.ts` ist das Gate |
| Eine Story bauen | `.claude/skills/implement/SKILL.md`, `WORKER.md`, `REVIEW.md`, `FINISH.md` | Hauptsession oder Agent `story-worker`; Skripte prüfen |
| Review | Agents `code-reviewer`, `acceptance-tester`; Ergebnis in `docs/reviews/ST-NNN-*.md` | Agent schreibt Markdown, `lib/review-findings.ts` und `lib/merge-blockers.ts` zählen darin |
| Marathon | `.claude/skills/marathon/SKILL.md`, Skripte `marathon-plan.ts`, `marathon-state.ts` | **LLM-Hauptsession** führt die Schleife aus und folgt den Zeilen `NEXT`/`THEN`/`STOP` |
| Adopt-Marathon | `.claude/skills/adopt/MARATHON.md`, `adopt/scripts/*`, `lib/adopt-marathon.ts`, `lib/adopt-questions.ts` | wie Marathon |

Alles läuft **innerhalb einer Harness-Session**. Es gibt keinen Prozess außerhalb, und kein Code startet eine Harness.
Worker und Reviewer startet das LLM (`marathon/HARNESS.md`: `Agent`/`SendMessage` in Claude Code, `subagent` +
`sessionID` in OpenCode). Der Marathon ist seriell (`MAX_N = 1` in `marathon-plan.ts`).

Die Entscheidungen selbst sind schon weitgehend reine Funktionen: `planWave`, `planBatch`, `transitionErrors`,
`scenarioCoverage` (`lib/engineering.ts`), `stopReason`, `reviewNext`, `mergeErrors` (`lib/marathon.ts`), `storyLane`
(`lib/lane.ts`). **Nicht deterministisch ist, ob und wann das LLM sie aufruft und ob es sich daran hält.** Genau diese
Lücke schließt der Orchestrator.

### 1.2 Artefakte

| Artefakt | Format | Ort |
|---|---|---|
| Story | Markdown, Frontmatter nach `user-stories/schema/story.schema.json` (`additionalProperties: false`) | `docs/stories/ST-NNN-*.md` |
| Akzeptanzkriterien | `domain`: Gherkin-Szenarien; `chore`, `task`, `tech-task`, `spike`: Checkliste `- [ ]` | im Story-Body |
| Szenario ↔ Test | Testtitel exakt `ST-NNN: <Szenario>` | `check-scenarios.ts`, `scenarioCoverage()` |
| Backlog | generiert: `BACKLOG.md`, `DONE.md`; von Hand: `OPEN_QUESTIONS.md` | `docs/stories/` |
| Laufzustand Marathon | JSON mit Lock, temp + rename, Validierung | `.claude/state/marathon.json` |
| Letzter Verify | JSON, nur Schrittname und `ok`, **ohne Ausgabe** | `.claude/state/last-verify.json` |
| Metriken | JSON je Story, Tokens je Phase | `docs/stories/metrics/ST-NNN.json` |
| Lauf-Export | `kataster.run` Version 2, **ein Dokument je Session** | `metrics/export/export-run.ts` |
| Fragen-Dokument | JSON-Store plus gerendertes Markdown, Antworten nach `**Answer:**` | `docs/domain/adoption/questions-<run>.*` |

### 1.3 Headless-Verhalten der Harnesses (am 2026-12-15 auf diesem Rechner gemessen)

| Frage | Claude Code 2.1.348 | OpenCode 2.4.1 |
|---|---|---|
| Start | `claude -p --agent <name> --output-format json` | `opencode serve --hostname 127.0.0.1 --port 0`, dann HTTP |
| Ergebnis | ein JSON-Objekt: `subtype`, `is_error`, `api_error_status`, `session_id`, `result`, `structured_output`, `usage`, `modelUsage`, `total_cost_usd`, `permission_denials` | Session mit `outcome`, `tokens`, `cost`; Nachrichten mit `content`, `finish`, `error` |
| Schema | `--json-schema` → `structured_output`; Harness fragt bei Fehlern selbst nach | keine Schema-Option am Prompt-Endpunkt; JSON steht im Text der letzten Nachricht |
| Fortsetzen | `--resume <id>`: gleiche Session-ID. `total_cost_usd` und `modelUsage` sind danach **kumuliert**, `usage` gilt nur für den Aufruf | weiterer `POST …/prompt`; `tokens` und `cost` der Session sind kumuliert, die je Nachricht nicht |
| Agent mit `mode: subagent` | – | startet als Hauptsession, wenn `agent` beim Anlegen gesetzt ist |
| Rechte | `dontAsk` verweigert alles ohne Allow-Regel. Allow-Regeln aus `.claude/settings.json` gelten **nur in einem vertrauten Repo**; ein Worktree wird dem Haupt-Checkout zugerechnet | Nachfrage bleibt stehen, bis `POST …/permission/{id}/reply` kommt; `reject` läuft sauber weiter |
| Hooks | Hooks aus `settings.json` laufen, mit der Umgebung des Aufrufers; `$CLAUDE_PROJECT_DIR` ist der Worktree. **Hooks im Frontmatter eines Agents liefen nicht** | Plugin läuft im Serverprozess |
| Anbieterfehler | `is_error`, `api_error_status` | `outcome: "failed"`, `error.type: "provider.auth"`, `error.status: 401` |

### 1.4 Wiederverwenden, ergänzen, ersetzen

| Teil | Umgang |
|---|---|
| `lib/lane.ts`, `lib/json-schema.ts`, `lib/merge-blockers.ts`, `lib/glob.ts`, `lib/git.ts`, `lib/flaky.ts` | unverändert nutzen |
| `engineering.ts`: `readyInOrder` (heute nicht exportiert), `scenarioCoverage`, `buildErrors`, `checklist` | exportieren und nutzen |
| `implement/scripts/story-context.ts`, `characterize.ts`, `story-status.ts`, `check-scenarios.ts` | als Prozess im Worktree aufrufen |
| `implement/scripts/verify.ts` | ergänzen: `--json <file>` mit Ausgabe je Schritt |
| `marathon.ts`: `acquireLock`, `withStateLock`, `writeJson`, `runName` | Lock und Schreiben nach `lib/state-file.ts` verschieben, `marathon.ts` re-exportiert |
| `adopt-questions.ts`: `parseAnswers`, `classifyAnswer`, `talkNote` | nach `lib/questions-doc.ts` verschieben, `adopt-questions.ts` re-exportiert |
| `lib/metrics.ts`: `appendMarker`, `collectPass`, `appendReview` | nutzen; der Orchestrator setzt die Marker selbst |
| `reviewNext` | Regeln in `decide.ts` neu formuliert, ein Paritätstest hält beide gleich |
| `marathon/SKILL.md` als Ablaufsteuerung, `lib/lease.ts`, `marathon-guard.ts` | für `kataster run` nicht nötig; bleiben bis zur Migration (Abschnitt 7) |

### 1.5 Wo der Ist-Zustand dem Auftrag widerspricht

| Auftrag | Ist | Folge im Plan |
|---|---|---|
| Persistenz YAML oder SQLite | JSON mit Lock und atomarem Schreiben ist da und getestet | **JSON** (E1) |
| Jedes Akzeptanzkriterium hat einen Test | Checklisten enthalten auch nicht Testbares, und `check-scenarios.ts` lehnt Testtitel `ST-NNN: …` ohne Szenario ab | Szenarien: Test ist Pflicht. Checklisten: geprüfter **Beleg** (E10) |
| Review läuft bei jeder Story | die schnelle Spur (`chore`/`task` mit `risk: low`) hat bewusst kein Review | Übergang `verifying → merging`, wenn kein Reviewer offen ist |
| Günstigeres Modell fürs Review | Messung 2026-12: Der Review-Aufwand trägt die Funde (`docs/analysis/reviews-nachweis.md`, `reviews-kontrolllauf.md`) | Modell je Schritt einstellbar; Default bleibt, was die Agent-Datei vorgibt |
| `planned → implementing …` als Story-Status | Der Story-Status im Frontmatter (`ready`, `in-progress`, `done`) ist ein eigener Workflow mit Gates | Zwei Ebenen: Laufphase im Laufzustand, Story-Status bleibt. Zuordnung in 5.3 |
| Merge je Story | Ein Lauf endet in **einem** PR, den der Nutzer mergt | Merge-Queue mergt in den Integrationsbranch, am Ende ein PR |

---

## 2. Architekturentscheidungen

| # | Entscheidung | Begründung |
|---|---|---|
| **E1** | **Persistenz: JSON**, eine Datei je Lauf: `.claude/state/orchestrator/<run>/run.json`, dazu `log.jsonl` (nur Anhängen) | Der Mechanismus (Lock, temp + rename, Validierung) ist im Repo erprobt. SQLite wäre in Node 22 noch experimentell und schlecht lesbar, YAML bringt gegenüber JSON nichts. Nichts davon geht in einen Prompt, also auch kein Context-Bloat |
| **E2** | **Schemas: JSON Schema**, geprüft mit `lib/json-schema.ts`; kein zod | Dasselbe Objekt geht an `claude --json-schema` und in den OpenCode-Prompt. Die Nutzlast behält ihre einzige Abhängigkeit (`yaml`) |
| **E3** | **Eigener schlanker Orchestrator**, kein Framework | Gebraucht werden eine Übergangstabelle, Kindprozesse und `fetch`. Strands Agents o. Ä. bringen eine eigene Agent-Schleife mit, die hier ausdrücklich beim Harness bleibt; einen Vorteil konnte ich nicht belegen |
| **E4** | **Ort: Nutzlast `.claude/orchestrator/`**, Start über `kataster run` im Terminal | Er braucht `.claude/lib/*`, und Node entfernt Typen nicht unter `node_modules`. Gleiches Muster wie `export-run` in `src/cli.mjs`. Harness-neutral, daher keine Kopie in `.opencode/` |
| **E5** | **Nicht in `ALLOW`, nicht in einem `scripts/`-Ordner.** Start wird verweigert, wenn `CLAUDECODE` oder `OPENCODE` gesetzt ist | Der Orchestrator committet, mergt und pusht. Ein Agent dürfte damit ein `deny` des Projekts umgehen (Regel in `AGENTS.md`) |
| **E6** | **Claude-Adapter: CLI `claude -p`**, kein Agent SDK | Keine Abhängigkeit, nutzt Anmeldung und Version des Nutzers; die CLI liefert alle nötigen Felder (1.3) |
| **E7** | **OpenCode-Adapter: ein privater `opencode serve` je Lauf**, angesprochen mit `fetch`; nur Endpunkte ohne `experimental` im Pfad | Nur über den Server lassen sich offene Rechte-Nachfragen ablehnen und Läufe abbrechen. Kein SDK nötig |
| **E8** | **Worktrees außerhalb des Repos:** `<Eltern>/.<repo>-worktrees/<run>/<st-nnn>` und `…/integration` | Innerhalb würden Linter, `tsc`, Modulauflösung und `CLAUDE.md`-Suche den Haupt-Checkout mitlesen. Der Haupt-Checkout wird nie umgeschaltet und bleibt für manuelle Arbeit frei |
| **E9** | **Fakten über einen Worktree liefert ein Prozess aus diesem Worktree** (`probe.ts --json`), nie ein Import | `ROOT` in `lib/config.ts` hängt am Ort der Datei. So braucht keine Bibliothek einen Root-Parameter |
| **E10** | **Belege für Checklisten:** Der Implement-Schritt nennt je Punkt `test` (`datei#titel`), `file` (Pfad im Diff) oder `note`. Code prüft `test` und `file`; `note` ist nur bei `chore`/`task` erlaubt und steht im PR | Einziger Weg, „jedes Kriterium ist belegt" ohne Urteil zu prüfen. **[OFFEN → Default: so]**, siehe Frage 2 |
| **E11** | **Ein Zähler `fixRounds`** für jede Rückkehr nach `implementing` (Gate, Review, Merge). Default-Maximum **3** | Eine Zahl ist die harte Grenze. Heute sind es 2 Review-Pässe; der dritte deckt Gate- und Merge-Runden |
| **E12** | **Der Code urteilt über das Urteil:** Aus den Findings berechnet `decideReview` den Ausgang; das `verdict` des Modells kann ihn nur verschärfen | Ein „pass" mit offenem Blocker darf nicht mergen |
| **E13** | **Der Builder macht keine Buchführung.** Branch, Story-Status, Metrik-Marker, Verify-Protokoll, Review-Dateien schreibt der Orchestrator. Das LLM schreibt Code, Tests, Häkchen und Commits | Weniger Prompt, weniger Stellen, an denen es abweichen kann. Dafür ein neuer Agent `story-builder`; `story-worker` bleibt unverändert |
| **E14** | **Schutz durch Nachprüfen:** Nach jedem Schritt prüft Code, welche Pfade geändert wurden | Frontmatter-Hooks laufen headless nicht (1.3), `path-guard.ts` greift dort also nicht |
| **E15** | **Konfiguration: Block `orchestrator` in `.claude/project.json`**, CLI-Flags gehen vor | Einziger Ort für Projektfakten. Unbekannte Schlüssel sind ein Fehler |
| **E16** | **Modelle: Default `null`** = was Agent-Datei bzw. OpenCode-Konfiguration vorgibt | Die Nutzlast bleibt anbieterneutral; `agents` in `project.json` wirkt weiter |
| **E17** | **Ein Harness je Lauf** | Ein Harness je Schritt wäre später ein Feld mehr; heute braucht es niemand |
| **E18** | **Rebase vor dem Merge.** Nach einer Konfliktlösung durch das LLM wird stattdessen `git merge` benutzt | Ein zweiter Rebase würde die gelösten Konflikte noch einmal vorlegen |
| **E19** | **Keine Batches in Version 1** (`planBatch`) | Batches sparen Startkontext. Ob das mit den schlanken Prompts noch lohnt, zeigt erst die Messung in T17 |
| **E20** | **Fragen-Dokument im Haupt-Checkout**, git-ignoriert: `.kataster/questions-<run>.md` | Stabiler Pfad, egal welcher Branch ausgecheckt ist. Angewendete Antworten landen committet in `OPEN_QUESTIONS.md` |

### Ergänzung: Umgebung der Kindprozesse

Jeder Schritt und jedes Gate bekommt `KATASTER_ORCHESTRATED=1`, `KATASTER_RUN`, `KATASTER_STORY` und `KATASTER_SLOT`
(0 bis 3; Projekte leiten daraus Port oder Testdatenbank ab). Die Kataster-Hooks `stop-gate.ts`, `session-start.ts`
und `metrics.ts` enden bei `KATASTER_ORCHESTRATED=1` sofort mit Exit 0, das OpenCode-Plugin überspringt Statusblock und
Idle-Gate. `protect-files.ts`, `bash-guard.ts`, `validate-docs.ts` und `code-check.ts` laufen weiter.

---

## 3. Modul- und Dateistruktur

```
.claude/orchestrator/
  main.ts            CLI: Argumente, Vorprüfung, Aufruf des Drivers, Exit-Codes
  driver.ts          die Schleife: Stories starten, Schritte ausführen, Ereignisse anwenden
  types.ts           alle Typen aus Abschnitt 4 (keine Logik)
  schemas.ts         JSON Schemas der LLM-Ausgaben
  machine.ts         transition() – rein
  decide.ts          decideReview(), stopReason() – rein
  scheduler.ts       conflictKeys(), overlaps(), pickNext() – rein
  config.ts          Block `orchestrator` lesen, prüfen, Defaults
  store.ts           run.json, log.jsonl, steps/, driver.json
  git.ts             Git-Aufrufe mit Ergebnisobjekt statt Exception
  worktree.ts        Worktrees anlegen, einrichten, entfernen
  probe.ts           läuft IM Worktree, gibt Fakten als JSON aus
  gates.ts           Gates in fester Reihenfolge
  prompts.ts         Prompts bauen
  prompts/build.md   Bauregeln für den Builder
  prompts/review.md  Rahmen für Reviewer
  step.ts            runStep(): Harness aufrufen, validieren, ein Retry, protokollieren
  reviews.ts         Review-JSON → docs/reviews/*.md
  merge.ts           Merge-Queue und Buchführung nach dem Merge
  questions.ts       Fragen-Store, Dokument, Antworten
  metrics.ts         Marker, Sammeln, Schrittdaten an die Story
  finish.ts          Abschluss: Verify, Zusammenfassung, Push, PR
  harness/types.ts   HarnessAdapter
  harness/opencode.ts
  harness/claude.ts
.claude/lib/state-file.ts      Lock und atomares Schreiben (aus marathon.ts)
.claude/lib/questions-doc.ts   Antworten lesen und einordnen (aus adopt-questions.ts)
.claude/agents/story-builder.md, .opencode/agents/story-builder.md
test/orchestrator-*.test.mjs, test/fixtures/orchestrator/fake-harness.mjs
```

**Regeln für den Code:**

- `machine.ts`, `decide.ts`, `scheduler.ts`, `schemas.ts` importieren weder `node:fs` noch `node:child_process` und
  lesen keine Uhr; `now` kommt als Argument.
- Nur `store.ts` schreibt unter `.claude/state/orchestrator/`. Nur `machine.ts` ändert `StoryRun.phase`.
- Kein Modul außer `probe.ts` importiert `lib/discovery.ts` oder `lib/engineering.ts` zur Laufzeit (E9).
- Keine Datei und kein Ordner heißt `state`, `node_modules`, `project.json` oder `install.json`: `SKIP` in
  `src/install.mjs` würde sie nicht ausliefern.
- TypeScript wie im Rest der Nutzlast: löschbare Syntax, `.ts`-Importe, `import type`.

**Dateien eines Laufs:**

```
.claude/state/orchestrator/
  driver.json                       PID des laufenden Drivers
  <run>/run.json                    der Zustand (RunState)
  <run>/log.jsonl                   jedes Ereignis mit Zeit
  <run>/steps/<st-nnn>-<nn>-<step>.json    Prompt, Rohausgabe, geprüftes Ergebnis
  <run>/gates/<st-nnn>-<nn>.log     volle Gate-Ausgabe
  <run>/questions.json              Fragen-Store
.kataster/questions-<run>.md        Fragen-Dokument für den Nutzer
```

---

## 4. Typen und Interfaces

Alles in `types.ts`, außer wo anders angegeben. Die Blöcke sind so zu übernehmen.

### 4.1 Zustand

```ts
import type { Lane } from "../lib/lane.ts";

export type HarnessName = "opencode" | "claude";
export type ReviewerName = "code-reviewer" | "acceptance-tester";
export type StepName = "implement" | ReviewerName;

export const PHASES = ["planned", "implementing", "verifying", "reviewing", "merging", "done", "blocked"] as const;
export type Phase = (typeof PHASES)[number];

export type BlockKind =
  | "question"        // der Builder braucht eine Entscheidung
  | "spec"            // die Story ist falsch – Weg zurück ist /review-stories
  | "review-block"    // ein Reviewer sagt: in dieser Story nicht lösbar
  | "still-open"      // derselbe Fund hat seine Fix-Runde überlebt
  | "fix-rounds"      // maxFixRounds erreicht
  | "invalid-output"  // JSON auch nach dem Retry ungültig
  | "step-failed"     // Absturz oder Timeout auch beim zweiten Versuch
  | "setup";          // Worktree, Installation oder Story-Status gescheitert

export interface BlockReason { kind: BlockKind; detail: string; from: Phase; at: string }

/** Was der nächste implement-Schritt zu tun hat. */
export type WorkOrder =
  | { kind: "build" }
  | { kind: "resume" }
  | { kind: "gates"; failed: GateResult[] }
  | { kind: "findings"; findings: Finding[] }
  | { kind: "conflict"; files: string[] }
  | { kind: "answers"; answers: AnsweredQuestion[] };

export interface AnsweredQuestion { id: string; question: string; answer: string }

export interface StoryRun {
  id: string;
  title: string;
  type: string;
  lane: Lane;
  /** Gesetzt, wenn `riskFound` die Spur auf `full` gehoben hat. */
  laneRaised: string | null;
  phase: Phase;
  branch: string | null;
  worktree: string | null;
  slot: number | null;
  touches: string[];
  conflictKeys: string[];
  order: WorkOrder;
  fixRounds: number;
  /** Die eine Runde nur für `fixNow`-Minors ist verbraucht. */
  minorRound: boolean;
  /** Reviewer, die vor dem Merge noch laufen müssen, in dieser Reihenfolge. */
  pendingReviewers: ReviewerName[];
  reviews: ReviewRecord[];
  /** Der Branch enthält einen Merge aus einer Konfliktlösung: künftig `merge` statt `rebase` (E18). */
  mergedIn: boolean;
  builderSession: string | null;
  decisions: Decision[];
  newTerms: { term: string; meaning: string }[];
  adrProposals: { title: string; why: string }[];
  /** Minors ohne `fixNow`, nicht belegte Kriterien, Warnungen – für den PR. */
  notes: string[];
  blocked: BlockReason | null;
  mergeCommit: string | null;
  steps: StepRecord[];
}

export interface RunState {
  version: 1;
  run: string;
  /** `marathon/<date>` aus runName(). */
  integrationBranch: string;
  integrationWorktree: string;
  base: string;
  baseCommit: string;
  harness: HarnessName;
  parallel: number;
  limits: Limits;
  /** running: Driver arbeitet oder ist abgestürzt · stopped: `resume` geht weiter · finished: abgeschlossen */
  status: "running" | "stopped" | "finished";
  startedAt: string;
  /** Nur diese Stories; null = alle startbaren. */
  only: string[] | null;
  stories: Record<string, StoryRun>;
  consecutiveBlocked: number;
  stop: { at: string; reason: StopReason; detail: string } | null;
  pr: string | null;
}

export type StopReason =
  | "nothing-left" | "max-stories" | "max-failures" | "budget" | "foundation-gate"
  | "integration-red" | "harness-unavailable" | "interrupted";

export interface Limits {
  maxStories: number;
  maxFixRounds: number;
  /** Blockierte Stories in Folge. */
  maxFailures: number;
  gateFoundation: boolean;
  budgetUsd: number | null;
  budgetTokens: number | null;
  stepTimeoutMinutes: number;
  gateTimeoutMinutes: number;
  rateLimitWaitMinutes: number;
  /** [Nachtrag, T13b] Längste einzelne Wartezeit auf ein Nutzungslimit mit bekannter Reset-Zeit. 0 = nie warten. */
  usageLimitWaitMinutes: number;
}
```

### 4.2 Übergänge

```ts
// machine.ts
export type StoryEvent =
  | { type: "started"; branch: string; worktree: string; slot: number }
  | { type: "setup-failed"; detail: string }
  | { type: "implemented"; output: ImplementOutput; session: string }
  | { type: "step-failed"; step: StepName; kind: "invalid-output" | "step-failed"; detail: string }
  | { type: "gates"; report: GateReport }
  | { type: "reviewed"; review: ReviewRecord }
  | { type: "merge-conflict"; files: string[] }
  | { type: "merged"; commit: string }
  | { type: "answered"; answers: AnsweredQuestion[]; fresh: boolean }
  | { type: "retry" };

export class TransitionError extends Error {}

/** Der einzige Ort, der `phase` ändert. Gibt eine neue StoryRun zurück; ein nicht vorgesehenes Paar wirft TransitionError. */
export declare function transition(story: StoryRun, event: StoryEvent, limits: Limits, now: string): StoryRun;
```

### 4.3 Gates

```ts
export type GateName = "protected-paths" | "committed" | "spec-unchanged" | "criteria" | "verify";

export interface GateResult {
  name: GateName;
  ok: boolean;
  /** Eine Zeile, z. B. „test: 2 Dateien rot". */
  summary: string;
  /** Höchstens 12 000 Zeichen, Ende der Ausgabe; geht in den nächsten Prompt. */
  excerpt: string;
}

export interface GateReport {
  ok: boolean;
  at: string;
  commit: string;
  durationMs: number;
  /** In Laufreihenfolge; nach dem ersten roten Gate läuft keines mehr. */
  results: GateResult[];
  logFile: string;
  /** Kriterien, die nur eine `note` belegt. */
  unproven: string[];
}

// gates.ts
export interface GateContext {
  story: StoryRun;
  worktree: string;
  /** Integrationsbranch. */
  base: string;
  criteria: CriterionEvidence[];
  env: Record<string, string>;
  timeoutMs: number;
  logFile: string;
  signal: AbortSignal;
}
export declare function runGates(ctx: GateContext): Promise<GateReport>;
```

### 4.4 Ergebnisse der LLM-Schritte

```ts
export interface CriterionEvidence {
  criterion: string;
  kind: "test" | "file" | "note";
  /** test: `pfad#titel` · file: Pfad · note: Begründung */
  ref: string;
}
export interface Decision { question: string; decision: string; why: string }
export interface StepQuestion {
  question: string;
  kind: "domain" | "product" | "technical";
  evidence: string;
  /** Schlüssel A, B, C … */
  options: { key: string; answer: string; consequence: string }[];
  recommended: string;
}

export interface ImplementOutput {
  result: "ready" | "blocked" | "spec-wrong";
  summary: string;
  criteria: CriterionEvidence[];
  /** Ein Eintrag je Finding-ID des Auftrags. */
  resolved: { id: string; action: "fixed" | "skipped" | "open"; note: string }[];
  decisions: Decision[];
  questions: StepQuestion[];
  newTerms: { term: string; meaning: string }[];
  adrProposals: { title: string; why: string }[];
  /** Leer oder: was die Änderung berührt, das die Spur nicht abdeckt. */
  riskFound: string;
}

export type MergeBlockerKind = "security" | "privacy" | "authorization" | "injection" | "server-error" | "rule-bypass";

export interface ReviewOutput {
  verdict: "pass" | "fix" | "block";
  summary: string;
  /** Nur im Re-Review: ein Eintrag je alter Finding-ID. */
  previous: { id: string; state: "fixed" | "still-open" }[];
  findings: {
    severity: "blocker" | "major" | "minor";
    fixNow: boolean;
    mergeBlocker: MergeBlockerKind | null;
    area: string;
    file: string;
    line: number | null;
    finding: string;
    source: string;
    suggestion: string;
  }[];
  questions: StepQuestion[];
}

/** Ein Finding mit der ID, die der Orchestrator vergibt: `CR-1`, `AT-1`, fortlaufend je Story. */
export type Finding = ReviewOutput["findings"][number] & { id: string; agent: ReviewerName; stillOpen: boolean };

export interface ReviewRecord {
  agent: ReviewerName;
  round: number;
  at: string;
  verdict: ReviewOutput["verdict"];
  findings: Finding[];
  questions: StepQuestion[];
}
```

`schemas.ts` exportiert `IMPLEMENT_SCHEMA` und `REVIEW_SCHEMA`. Regeln: **kein `$schema`-Feld** (Claude Code lehnt
Versionen nach draft-07 ab), nur Schlüsselwörter, die `lib/json-schema.ts` kennt, `additionalProperties: false` auf jeder
Ebene, alle Felder in `required`.

```ts
// schemas.ts
const text = { type: "string" };
const filled = { type: "string", minLength: 1 };
const object = (properties: Record<string, unknown>) =>
  ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const list = (items: unknown) => ({ type: "array", items });

const question = object({
  question: filled,
  kind: { enum: ["domain", "product", "technical"] },
  evidence: filled,
  options: { type: "array", minItems: 2, items: object({ key: { type: "string", pattern: "^[A-Z]$" }, answer: filled, consequence: filled }) },
  recommended: { type: "string", pattern: "^[A-Z]$" },
});

export const IMPLEMENT_SCHEMA = object({
  result: { enum: ["ready", "blocked", "spec-wrong"] },
  summary: filled,
  criteria: list(object({ criterion: filled, kind: { enum: ["test", "file", "note"] }, ref: filled })),
  resolved: list(object({ id: filled, action: { enum: ["fixed", "skipped", "open"] }, note: text })),
  decisions: list(object({ question: filled, decision: filled, why: filled })),
  questions: list(question),
  newTerms: list(object({ term: filled, meaning: filled })),
  adrProposals: list(object({ title: filled, why: filled })),
  riskFound: text,
});

export const REVIEW_SCHEMA = object({
  verdict: { enum: ["pass", "fix", "block"] },
  summary: filled,
  previous: list(object({ id: filled, state: { enum: ["fixed", "still-open"] } })),
  findings: list(object({
    severity: { enum: ["blocker", "major", "minor"] },
    fixNow: { type: "boolean" },
    mergeBlocker: { enum: ["security", "privacy", "authorization", "injection", "server-error", "rule-bypass", null] },
    area: filled,
    file: filled,
    line: { type: ["integer", "null"] },
    finding: filled,
    source: filled,
    suggestion: filled,
  })),
  questions: list(question),
});
```

Was ein Schema nicht ausdrückt, prüft `semanticErrors(step, output, ctx): string[]` in `step.ts`. Ein Treffer zählt wie
ein Schemafehler:

| Schritt | Regel |
|---|---|
| implement | `ready`: `questions` ist leer, kein `resolved.action` ist `open` |
| implement | `blocked` und `spec-wrong`: mindestens eine Frage |
| implement | Auftrag `findings`: `resolved` nennt genau die IDs des Auftrags; ein Finding mit `mergeBlocker` ist nie `skipped` |
| review | Re-Review: `previous` nennt genau die offenen IDs; sonst ist `previous` leer |
| review | `fix`: mindestens ein `blocker`, `major`, `mergeBlocker`, `fixNow` oder `still-open`; `block`: mindestens eine Frage |
| beide | `recommended` ist ein Schlüssel aus `options` |

Was der Code selbst richtigstellen kann, kostet keinen Retry. `normalizeReview(output)` in `step.ts` läuft vor der
Prüfung: `mergeBlocker` gesetzt → `severity: "blocker"`; `fixNow: true` bei `blocker` oder `major` → `false`, denn die
werden ohnehin behoben (Modelle setzen es dort gern).

### 4.5 Harness-Adapter

```ts
// harness/types.ts
export interface ModelChoice {
  /** Claude: Alias oder Modell-ID. OpenCode: `provider/model`. */
  model: string;
  /** Claude: `--effort`. OpenCode: `variant`. */
  effort: string | null;
}

export interface StepRequest {
  step: StepName;
  story: string;
  /** Worktree der Story. */
  cwd: string;
  /** Agent-Name: `story-builder`, `code-reviewer`, `acceptance-tester`. */
  agent: string;
  prompt: string;
  schema: Record<string, unknown>;
  model: ModelChoice | null;
  /** Session fortsetzen; null = neue Session. */
  session: string | null;
  env: Record<string, string>;
  timeoutMs: number;
  /** Rest des Budgets; nur Claude kann es durchsetzen. */
  budgetUsd: number | null;
  signal: AbortSignal;
}

export interface StepUsage { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number | null }

export type FailureKind = "auth" | "rate-limit" | "unavailable" | "timeout" | "aborted" | "session-not-found" | "budget" | "crash";

export type StepReply =
  | { ok: true; session: string; output: unknown; text: string; usage: StepUsage; denials: string[] }
  | { ok: false; session: string | null; failure: FailureKind; detail: string; retryAfterMs: number | null; usage: StepUsage };

export interface PreflightIssue { level: "error" | "warning"; message: string }

export interface HarnessAdapter {
  readonly name: HarnessName;
  /** Ohne Modellaufruf: Programm da, Version, Agents da, Rechte plausibel. */
  preflight(root: string): Promise<PreflightIssue[]>;
  open(root: string, env: Record<string, string>): Promise<void>;
  /** Wirft nie; jeder Fehler ist ein StepReply mit ok: false. `output` ist undefined, wenn kein JSON zu finden war. */
  run(request: StepRequest): Promise<StepReply>;
  close(): Promise<void>;
}
```

### 4.6 Scheduler

```ts
// scheduler.ts
/** Aus `probe.ts backlog`, in Backlog-Reihenfolge (readyInOrder). */
export interface Candidate {
  id: string;
  title: string;
  type: string;
  status: string;
  lane: Lane;
  aggregate: string | null;
  touches: string[];
  /** Abhängigkeiten, die nicht `done` sind. */
  openDeps: string[];
}

/** `*` = läuft nur allein. */
export declare function conflictKeys(c: Candidate): string[];
export declare function overlaps(a: string[], b: string[], files: readonly string[]): boolean;

export interface Pick { start: Candidate[]; waiting: { id: string; why: string }[] }
/** Füllt freie Plätze; überspringt eine Story, die mit einer laufenden oder eben gewählten kollidiert. */
export declare function pickNext(candidates: Candidate[], run: RunState, files: readonly string[]): Pick;
```

### 4.7 Metriken

```ts
export interface StepRecord {
  step: StepName | "gates" | "merge";
  /** Laufende Nummer je Story, auch im Dateinamen unter steps/. */
  n: number;
  round: number;
  harness: HarnessName | null;
  session: string | null;
  model: string | null;
  startedAt: string;
  ms: number;
  usage: StepUsage | null;
  /** z. B. `ready`, `fix`, `red: test`, `invalid-output` */
  result: string;
}
```

### 4.8 Konfiguration

```ts
// config.ts
export interface StepConfig { opencode: ModelChoice | null; claude: ModelChoice | null }
export interface OrchestratorConfig {
  harness: HarnessName;
  maxParallel: number;
  limits: Limits;
  steps: Record<StepName, StepConfig>;
  claude: { permissionMode: "dontAsk" | "acceptEdits" };
  worktree: { root: string | null; setup: string[] | null; copy: string[] };
  gates: { exclusive: boolean; e2e: boolean };
  finish: { push: boolean; pullRequest: boolean };
}
export declare function loadOrchestratorConfig(profile: Record<string, unknown>): { config: OrchestratorConfig; errors: string[] };
```

Defaults – `project.json` nennt nur, was abweicht:

```json
{
  "orchestrator": {
    "harness": "opencode",
    "maxParallel": 1,
    "limits": {
      "maxStories": 6, "maxFixRounds": 3, "maxFailures": 3, "gateFoundation": true,
      "budgetUsd": null, "budgetTokens": null,
      "stepTimeoutMinutes": 60, "gateTimeoutMinutes": 20, "rateLimitWaitMinutes": 60,
      "usageLimitWaitMinutes": 330
    },
    "steps": {
      "implement": { "opencode": null, "claude": null },
      "code-reviewer": { "opencode": null, "claude": null },
      "acceptance-tester": { "opencode": null, "claude": null }
    },
    "claude": { "permissionMode": "dontAsk" },
    "worktree": { "root": null, "setup": null, "copy": [] },
    "gates": { "exclusive": true, "e2e": false },
    "finish": { "push": true, "pullRequest": true }
  }
}
```

`maxParallel` ist 1 bis 4. `worktree.setup: null` heißt: `commands.install`, falls im Repo eine `package.json` liegt.
`worktree.copy` nennt git-ignorierte Dateien (etwa `.env.test`), die in jeden Worktree kopiert werden.

---

## 5. Ablauf

### 5.1 Zustandsdiagramm

```mermaid
stateDiagram-v2
    [*] --> planned
    planned --> implementing: started
    planned --> blocked: setup-failed

    implementing --> verifying: implemented, result = ready
    implementing --> blocked: result = blocked oder spec-wrong
    implementing --> blocked: Ausgabe nach 1 Retry ungültig oder Schritt 2x gescheitert

    verifying --> reviewing: Gates grün, Reviewer offen
    verifying --> merging: Gates grün, kein Reviewer offen
    verifying --> implementing: Gates rot, fixRounds + 1
    verifying --> blocked: Gates rot, Maximum erreicht

    reviewing --> reviewing: Review da, nächster Reviewer offen
    reviewing --> merging: nichts zu beheben
    reviewing --> implementing: Findings, fixRounds + 1
    reviewing --> blocked: block, still-open, Maximum erreicht oder Ausgabe ungültig

    merging --> done: aktualisiert, Gates grün, gemergt
    merging --> implementing: Konflikt oder Gates rot, fixRounds + 1
    merging --> blocked: Maximum erreicht

    blocked --> implementing: answered oder retry, Branch vorhanden
    blocked --> planned: answered oder retry, ohne Branch
    done --> [*]
```

### 5.2 Übergangstabelle (Vorgabe für `transition`)

| Phase | Ereignis | Bedingung | Neue Phase | Wirkung |
|---|---|---|---|---|
| planned | `started` | – | implementing | Branch, Worktree, Slot setzen; `order` bleibt (`build` oder `answers`) |
| planned | `setup-failed` | – | blocked `setup` | |
| implementing | `implemented` | `ready` | verifying | `decisions`, `newTerms`, `adrProposals` anhängen; `builderSession` setzen. `riskFound` nicht leer und Spur ≠ `full`: Spur `full`, `laneRaised` setzen, beide Reviewer offen. War `order` ein `conflict`: `mergedIn = true`, bei Spur ≠ `fast` zusätzlich `code-reviewer` offen |
| implementing | `implemented` | `blocked` | blocked `question` | |
| implementing | `implemented` | `spec-wrong` | blocked `spec` | |
| implementing, reviewing | `step-failed` | – | blocked, `kind` aus dem Ereignis | |
| verifying | `gates` | grün, `pendingReviewers` nicht leer | reviewing | `unproven` an `notes` |
| verifying | `gates` | grün, sonst | merging | ebenso |
| verifying, merging | `gates` | rot | implementing oder blocked `fix-rounds` | `order = gates` |
| reviewing | `reviewed` | weitere Reviewer offen | reviewing | Review speichern, Reviewer aus `pendingReviewers` nehmen |
| reviewing | `reviewed` | letzter Reviewer | nach `decideReview` | siehe 5.4 |
| merging | `merge-conflict` | – | implementing oder blocked `fix-rounds` | `order = conflict` |
| merging | `merged` | – | done | `mergeCommit`; Worktree und Slot auf null |
| blocked | `answered` | `fresh: false` und Branch da | implementing | `order = answers`, `fixRounds = 0`, `blocked = null` (T12: not for `review-block`, `still-open`, `fix-rounds` – one more round, see *Decided while building*) |
| blocked | `answered` | sonst | planned | ebenso, dazu Branch, Worktree, Slot und `builderSession` auf null |
| blocked | `retry` | Branch da | implementing | `order` = was noch geschuldet ist, sonst `resume` (T13); ein offener Konflikt → merging; `fixRounds = 0` |
| blocked | `retry` | kein Branch | planned | `order = build`, `fixRounds = 0` |

Jede Rückkehr nach `implementing` aus `verifying`, `reviewing` oder `merging` läuft durch eine Hilfsfunktion
`backToWork(story, order, limits)`: Ist `fixRounds >= maxFixRounds`, wird es `blocked` mit `kind: "fix-rounds"`, sonst
`fixRounds + 1`. Jedes andere Paar wirft `TransitionError`.

### 5.3 Laufphase und Story-Status

| Laufphase | Status in der Story-Datei | Wo |
|---|---|---|
| planned | `ready` | Integrationsbranch |
| implementing, verifying, reviewing, merging | `in-progress` | nur auf dem Story-Branch |
| done | `done` | Integrationsbranch, Buchführungs-Commit |
| blocked | `in-progress` auf dem Story-Branch, `ready` auf dem Integrationsbranch | – |
| blocked `spec` | ebenso; der Nutzer schickt die Story mit `/review-stories` zurück | – |

### 5.4 Urteil nach einer Review-Runde

`decideReview(story, limits): { next: "merge" } | { next: "fix"; findings: Finding[]; again: ReviewerName[] } | { next: "block"; kind: BlockKind; detail: string }`
betrachtet die Reviews der laufenden Runde. Die erste zutreffende Zeile gilt:

| # | Bedingung | Ausgang |
|---|---|---|
| 1 | ein Finding ist `stillOpen` und ist `blocker`, `major` oder hat `mergeBlocker` | block `still-open` |
| 2 | ein Reviewer sagt `block` | block `review-block` |
| 3 | es gibt `blocker`, `major` oder `mergeBlocker`, oder der `acceptance-tester` sagt `fix` | fix mit diesen Findings plus allen `fixNow`-Minors |
| 4 | es gibt `fixNow`-Minors und `minorRound` ist false | fix nur mit ihnen, `again = []`, `minorRound = true` |
| 5 | sonst | merge; übrige Minors nach `notes` |

`again` in Zeile 3: jeder Reviewer mit einem `mergeBlocker` und der `acceptance-tester`, wenn er nicht `pass` sagt. Das
ist die heutige Regel aus `reviewNext`. Hat eine `fix`-Runde in Zeile 4 das Maximum erreicht, wird **gemergt** und der
Minor notiert – nur wegen eines Minors blockiert keine Story.

**[Nachtrag]** Zeile 3 bleibt, auch wenn der `acceptance-tester` nur `fixNow`-Minors nennt: Der Code kann nicht sehen, ob das Urteil
oder die Einstufung falsch ist. Dass Minors allein kein `fix` sind, sagt ihm der Prompt (T09d).

Nach einer `fix`-Runde wird `again` zu `pendingReviewers`. Fragen eines Reviewers mit `kind` `domain` oder `product`
blockieren nicht; sie landen im Fragen-Dokument. **[Korrektur, echter Lauf 2026-12-16]** Auch eine technische Frage blockiert nicht:
sie wird mit der Empfehlung des Reviewers notiert (`question noted: …`), wie es der Marathon heute tut
(`openFindingErrors` verlangt genau diese Notiz). Vorher stand hier das Gegenteil, und eine Frage mit der Empfehlung „so
lassen“ hielt eine Story samt zwei echten Blockern an, statt sie in die Fix-Runde zu schicken.

### 5.5 Der Driver

```ts
// driver.ts – Ablauf, kein fertiger Code
export interface DriverDeps {
  adapter: HarnessAdapter;
  store: Store;
  config: OrchestratorConfig;
  root: string;
  now: () => Date;
  signal: AbortSignal;
}
export interface RunResult { status: RunState["status"]; stop: RunState["stop"]; pr: string | null }
export declare function drive(run: RunState, deps: DriverDeps): Promise<RunResult>;
```

1. Für jede Story in einer Arbeitsphase (nach `resume`) einen Läufer starten.
2. `stopReason(run, facts)` fragen. Liefert es nichts: `probe.ts backlog` im Integrations-Worktree, `pickNext`, je
   Story `started` oder `setup-failed` anwenden und einen Läufer starten.
3. Läuft keiner mehr: weiter mit 5. Sonst auf den ersten fertigen Läufer warten, zurück zu 2.
4. Ein Läufer ruft `advance(story)`, bis die Phase `done` oder `blocked` ist oder der Lauf stoppt. `advance` führt genau
   die Arbeit der Phase aus (Schritt, Gates, Merge), baut **ein** Ereignis, wendet `transition` an und speichert.
   Merge läuft in einem Mutex (die Queue), Gates ebenfalls, wenn `gates.exclusive` gilt.
5. Ist der Grund `harness-unavailable`, `interrupted` oder `integration-red`, oder steht noch eine Story in einer
   Arbeitsphase (Budget mitten im Schritt erschöpft): `status: "stopped"`. Sonst `finish` (T11) und `"finished"`.

`stopReason` gibt den ersten zutreffenden Grund zurück: `integration-red`, `harness-unavailable`, `interrupted`,
`budget`, `max-failures`, `max-stories`, `foundation-gate` (eine `tech-task` ist in diesem Lauf gemergt und die nächste
Story hat einen anderen Typ), `nothing-left`. Er verhindert nur **neue** Stories; laufende werden fertig. Ausnahme:
Bei `integration-red` und `harness-unavailable` startet auch kein neuer Schritt.

**[Nachtrag, T08b] Prüfung der Basis.** Zwischen 1 und 2, einmal je neuem Lauf und nur, wenn `pickNext` eine Story liefert:
`verify.ts` im Integrations-Worktree. Jede Story wird von dieser Basis geschnitten; ist sie rot, wird das Gate `verify`
auch für jede Story rot, und der Builder verbraucht seine Fix-Runden an einem Fehler, der nicht seiner ist. Rot heißt
deshalb: keine Story starten, kein Modellaufruf, `status: "finished"` mit Grund `integration-red` (Ausnahme zu Punkt 5:
Es gibt nichts fortzusetzen, denn der nächste Lauf wird von der reparierten Basis neu geschnitten).

### 5.6 Schritt ausführen (`runStep`)

1. Prompt bauen, Datei unter `steps/` anlegen, Adapter aufrufen. (Die Metriken kommen aus `story.steps`, nicht aus Markern: T14.)
2. Fehler des Adapters:
   - `auth` → Lauf stoppt mit `harness-unavailable`. **Keine Story wird dafür blockiert.**
   - `rate-limit` → `retryAfterMs` warten, sonst 1, 2, 4, 8 … Minuten; nach insgesamt `rateLimitWaitMinutes` →
     `harness-unavailable`. Zählt nicht als Versuch.
     **[Nachtrag, T13b]** Nennt der Adapter eine längere Wartezeit, als davon noch übrig ist, ist es ein Nutzungslimit:
     bis zur Reset-Zeit warten, siehe T13b, Schritt 3.
   - **[Addendum, real run 2026-12-16]** `unavailable` (the provider is down: 5xx, OpenCode `provider.internal`,
     `provider.transport`, `provider.timeout`, a lost connection to a server that still runs) → waits like a `rate-limit`,
     on the same `rateLimitWaitMinutes`, and is no attempt. Then the **same** session goes on with a short prompt; where the
     reply names no session, the prompt never arrived and is sent again. Past the limit: `harness-unavailable`, the story
     keeps its phase.
   - `budget` → Lauf stoppt mit `budget`; die Story bleibt in ihrer Phase.
   - `aborted` → `interrupted`, Phase bleibt.
   - `session-not-found` → sofort mit neuer Session und vollem Prompt. Zählt nicht als Versuch.
   - `timeout`, `crash` → **ein** zweiter Versuch: implement mit `order: resume` in neuer Session, Review von vorn.
     Danach Ereignis `step-failed`.
3. `schemaErrors` und `semanticErrors` prüfen. Fehler → **ein** Retry in derselben Session mit der Fehlerliste. Noch ein
   Fehler → `step-failed` mit `kind: "invalid-output"`. Die Rohausgabe steht in der Schrittdatei.
4. Nach einem Review: Hat sich `HEAD` geändert → `step-failed`, Detail „reviewer committed". Ist der Arbeitsbaum nicht
   sauber → `git stash push --include-untracked -m "kataster <run> <story> <agent>"` und eine Zeile in `notes`.

### 5.7 Gates in fester Reihenfolge

| # | Gate | Prüft | Womit |
|---|---|---|---|
| 1 | `protected-paths` | Weder Commits (`git diff --name-only <base>...HEAD`) noch Arbeitsbaum ändern `.claude/`, `.opencode/`, die Glossar-Dateien, `docs/adr/`, `docs/stories/OPEN_QUESTIONS.md`, `AGENTS.md`, `CLAUDE.md` | `git` aus dem Orchestrator. **Muss vor allem laufen, was Code aus dem Worktree ausführt**, sonst prüft sich ein verändertes Gate selbst |
| 2 | `committed` | Arbeitsbaum sauber, mindestens ein Commit nach der Basis | `git` |
| 3 | `spec-unchanged` | Die Story-Datei gleicht der Basis bis auf `- [ ]`/`- [x]` und `status:`; keine andere Story-Datei ist geändert | Textvergleich |
| 4 | `criteria` | `domain`/`story`: `scenarioCoverage` ohne Lücke. Checklisten: alle Punkte angehakt und je Punkt ein gültiger Beleg (E10) | `probe.ts story` |
| 5 | `verify` | Lint, Typecheck, Tests, Artefakte, Traceability, Projektregeln | `verify.ts --reuse --json <file>` im Worktree, mit `--e2e`, wenn `gates.e2e` |

Vorher, kein Gate: Weichen `BACKLOG.md` oder `DONE.md` von der Basis ab (der Hook `validate-docs.ts` rendert sie beim
Abhaken neu), stellt der Orchestrator sie mit `git checkout <base> -- <dateien>` wieder her und committet
`ST-NNN: restore the generated backlog`. Dasselbe gilt **nicht** für andere Dateien.

„Basis" meint in allen Gates `git merge-base <integration> HEAD`. So zählt auch nach Rebase oder Merge nur, was die Story
selbst ändert.

`docs/reviews/` und `docs/stories/metrics/` fehlen in Gate 1 mit Absicht, denn der Orchestrator committet sie selbst auf
dem Story-Branch (T09) bzw. mit `ST-NNN: done` auf dem Integrationsbranch (T14). Ändert der Builder dort etwas, hat das keine Wirkung: Die Review-Dateien werden vor dem
Merge aus `run.json` neu gerendert (5.8), Metrikdateien schützt `protect-files.ts`.

### 5.8 Merge-Queue

Im Mutex, für eine Story in `merging`:

1. **Aktualisieren** im Story-Worktree. Zuerst die Review-Dateien aus `run.json` neu rendern und Abweichungen committen
   (ab T09). Ist die Spitze des Integrationsbranchs schon enthalten
   (`git merge-base --is-ancestor`), entfällt der Schritt. Sonst `git rebase <integration>`, bei `mergedIn`
   `git merge --no-edit <integration>`.
2. **Konflikt:** Dateien merken, `git rebase --abort` bzw. stehen lassen. Nach einem Rebase-Abbruch
   `git merge --no-commit --no-ff <integration>` ausführen, sodass die Konfliktmarker im Worktree liegen. Ereignis
   `merge-conflict`. Der Builder löst die Marker auf und schließt den Merge mit einem Commit ab.
3. **Gates** (5.7). Rot → Ereignis `gates`. Grün → kein Ereignis, weiter mit 4.
4. **Merge** im Integrations-Worktree: `git merge --no-ff -m "Merge ST-NNN: <Titel>" <branch>`. Danach muss
   `git rev-parse HEAD^{tree}` gleich dem Tree des Story-Branchs sein. Damit gilt der grüne Lauf aus 3 für genau diesen
   Stand, ein zweiter Verify entfällt. Ungleich → `integration-red`.
5. **Buchführung** im Integrations-Worktree: `story-status.ts ST-NNN done` (mit `--no-tracker`, wenn der Tracker Jira
   ist), beantwortete Fragen in `OPEN_QUESTIONS.md`, `render-backlog.ts`, `repo-map.ts`, dann `validate-stories.ts` und
   `check-scenarios.ts ST-NNN`. Commit `ST-NNN: done`. Scheitert ein Aufruf → `integration-red`; nichts wird repariert.
6. Ereignis `merged`. Worktree mit `git worktree remove <pfad>` entfernen, **ohne** `--force`; scheitert das, bleibt er
   und steht in `notes`. Branches werden nie gelöscht.

### 5.9 Prompts

Jeder Prompt ist Markdown auf Englisch (wie alle Skill-Texte) und besteht aus diesen Teilen in dieser Reihenfolge:

| Teil | build, resume, answers | gates, findings, conflict (gleiche Session) | Review |
|---|---|---|---|
| Auftrag: ein Satz und die Story-ID | ja | ja | ja |
| Regeln: `prompts/build.md` bzw. `review.md` | ja | – | ja |
| Context Pack: Ausgabe von `story-context.ts ST-NNN` | ja | – | ja |
| Dateien: vorhandene Treffer von `touches` (höchstens 80 Pfade), ungetestete laut `characterize.ts --story ST-NNN --json` | ja | – | – |
| Stand: `git log --oneline <base>..HEAD`, `git status --short` | resume, answers | – | ja |
| Detail: Gate-Auszüge, Findings mit ID, Konfliktdateien oder Antworten | answers | ja | – |
| **[T12]** Decided by the user: every answer of the story, question and answer without the ID | ja | – | ja |
| Diff gegen die Basis ohne `docs/reviews/` und `docs/stories/metrics/` | – | – | bis 120 000 Zeichen, sonst `--stat` und der Befehl |
| Alte Findings mit ID und was der Builder dazu sagt | – | – | Re-Review |
| **[Nachtrag, T09]** Fix-Diff: was sich seit dem letzten Review dieses Reviewers geändert hat, **zusätzlich** zum ganzen Diff | – | – | Re-Review |
| Ausgabe: Bedeutung der Felder; bei OpenCode zusätzlich das Schema | ja | ja | ja |

Ist `builderSession` leer oder die Session weg, bekommt auch ein Auftrag der zweiten Spalte den vollen Prompt. **Ein
Review bekommt immer eine neue Session.**

`prompts/build.md` enthält: test-first je Szenario (Skill `tdd` laden), exakte Testtitel, Charakterisierungstest vor
Änderungen an ungetestetem Code, ein Commit je Szenario mit `ST-NNN: …`, Dateien namentlich stagen, Häkchen setzen,
Verbotsliste aus Gate 1, „kein Push, kein Branchwechsel, keine Skripte für Story-Status, Metriken oder Worker-Report"
und die beiden Absätze *A technical detail is decided with a default* und *A merge blocker is neither a default nor a
question* **wortgleich** aus `implement/WORKER.md`. Ein Test hält die Absätze gleich.

### 5.10 CLI

| Befehl | Wirkung |
|---|---|
| `kataster run` | neuer Lauf. Flags: `--stories ST-001,ST-002`, `--max-stories n`, `--parallel n`, `--harness opencode\|claude`, `--budget-usd n`, `--no-push` |
| `kataster run --check` | nur Vorprüfung, kein Modellaufruf |
| `kataster run --dry-run` | Vorprüfung und geplante Reihenfolge mit Konfliktschlüsseln; **[Nachtrag]** dazu, wo der Lauf enden würde und was er nicht baut (T09c) |
| `kataster run resume` | letzten Lauf mit Status `running` (toter Driver) oder `stopped` fortsetzen |
| `kataster run status [--json]` | Tabelle: Story, Phase, Runden, Zeit, Tokens, Grund |
| `kataster run answers [<run>]` | Antworten aus dem Fragen-Dokument übernehmen und weiterlaufen. **[T12]** `--budget-usd n`: the cost limit of the whole run that goes on |
| `kataster run retry ST-NNN` | blockierte Story ohne Antwort noch einmal, etwa nach einem Umgebungsproblem |

Exit-Codes: 0 abgeschlossen · 1 Fehler · 2 falsche Benutzung · 3 gestoppt, `resume` möglich.

Vorprüfung (`error` verhindert den Start): Node ≥ 22.18 · Git-Repo und Haupt-Checkout, kein Worktree · `.claude/`
committet · `.claude/node_modules/yaml` vorhanden · kein Marathon, Adopt-Lauf oder anderer Driver aktiv ·
Konfiguration gültig · `preflight` des Adapters. Warnungen: uncommittete Dateien in `docs/stories/`; `setup.envFile`
gesetzt, aber nicht in `worktree.copy`; keine Testbefehle konfiguriert.

**[Nachtrag]** Die Prüfung der Basis (5.5) gehört nicht zur Vorprüfung: Sie braucht den Integrations-Worktree und so lange
wie ein Verify. `--check` und `--dry-run` lassen sie aus und sagen das in einer Zeile.

---

## 6. Umsetzung in Tasks

**Gilt für jeden Task.** Ein Branch und ein PR. Vor dem Commit: `npm test`, `npm run typecheck --prefix .claude`,
`npm pack --dry-run`. Eintrag unter `## Unreleased` in `CHANGELOG.md`. Tests mit `node --test`, echtem Git in
Temp-Verzeichnissen und der echten CLI, wie in `test/worker.test.mjs`; **kein Test ruft ein Modell auf**. Tests, die die CLI starten, entfernen
`CLAUDECODE` und `OPENCODE` aus der Umgebung, sonst greift E5, wenn ein Agent sie ausführt.

| Task | Inhalt | Hängt ab von |
|---|---|---|
| T01 | Typen, Schemas, Zustandsmaschine | – |
| T02 | Konfiguration und Store | T01 |
| T03 | Verify mit JSON, Hooks im Orchestrator-Betrieb | – |
| T04 | Git, Worktrees, Probe | T02 |
| T05 | Gates | T03, T04 |
| T06 | Adapter-Interface und OpenCode | T01 |
| T07 | Builder-Agent, Prompts, `runStep` | T04, T06 |
| **T08** | **Durchstich: eine Story, OpenCode, seriell** | T05, T07 |
| T08b | **[Nachtrag]** Prüfung der Basis, Flaky-Protokoll | T08 |
| T09 | Reviews als JSON | T08 |
| T09b | **[Nachtrag]** Funde für andere Stories des Features | T09, F3 |
| T09c | **[Nachtrag]** Probelauf: `--dry-run` spielt den Lauf durch | T09 |
| T09d | **[Nachtrag]** Reviewer melden Funde für andere Stories; Urteil bei Kleinigkeiten | T09b |
| T10 | Claude-Adapter | T07 |
| T11 | Konflikte, Abschluss, Push, PR | T08b, T09 |
| T12 | Fragen-Dokument und Antworten | T11 |
| T13 | Fortsetzen, Abbruch | T11 |
| T13b | Grenzen und Nutzungslimit | T13 |
| T14 | Metriken und Lauf-Export | T09 |
| T15 | `touches` in Story und Skills | – |
| T16 | Parallelität | T13b, T15 |
| T16b | **[Nachtrag]** One name: `kataster staffellauf` | T16, #111 |
| T17 | Messung | T10, T12, T14, T16 |
| T18 | Migration von `/marathon` und Doku | T16b, T17 |

T03, T15 und (nach T01) T06 können neben dem Hauptstrang laufen.

### T01 – Typen, Schemas, Zustandsmaschine

**Ziel:** Alle Übergänge einer Story stehen als reine, vollständig getestete Funktion fest.
**Dateien:** neu `.claude/orchestrator/{types,schemas,machine,decide}.ts`, `.claude/orchestrator/harness/types.ts`,
`test/orchestrator-machine.test.mjs`; geändert `.claude/tsconfig.json`.

**Schritte:**
1. `orchestrator/**/*.ts` in `include` der `tsconfig.json` aufnehmen.
2. Typen aus Abschnitt 4 übernehmen, Schemas aus 4.4.
3. `transition` nach 5.2, `decideReview` nach 5.4, `stopReason` nach 5.5.
4. `newStory(candidate): StoryRun` mit `pendingReviewers` aus `LANE_REVIEWERS`.

**Akzeptanzkriterien:** Jede Zeile aus 5.2 und 5.4 ist umgesetzt · jedes andere Paar aus Phase und Ereignis wirft
`TransitionError` · die Eingabe wird nie verändert · kein Import von `node:fs` oder `node:child_process`.
**Tests:** eine Tabelle über alle Paare Phase × Ereignis · `maxFixRounds` 0, 1 und 3 · `riskFound` hebt die Spur ·
**Parität:** 12 Review-Runden liefern in `decideReview` und `reviewNext` denselben Ausgang. Übersetzung: `code-reviewer`
mit Blocker → `fix-blockers-first`, sonst `ready-to-merge`; `acceptance-tester` `fix` → `not-accepted`, `pass` →
`accepted`; Maximum 2 · Schemas: je ein gültiges Beispiel, je Pflichtfeld ein Fehler.
**Abhängigkeiten:** keine.

### T02 – Konfiguration und Store

**Ziel:** Der Laufzustand wird atomar geschrieben, beim Lesen geprüft und von niemand anderem verändert.
**Dateien:** neu `.claude/lib/state-file.ts`, `.claude/orchestrator/{config,store}.ts`,
`test/orchestrator-store.test.mjs`; geändert `.claude/lib/marathon.ts`, `.claude/hooks/protect-files.ts`,
`src/cli.mjs` (`doctor`), `README.md` (Beispiel `project.json`).

**Schritte:**
1. `LockOptions`, `acquireLock`, `withStateLock`, `writeJson` nach `lib/state-file.ts` verschieben; `marathon.ts`
   re-exportiert sie, damit kein Import bricht.
2. `loadOrchestratorConfig`: Defaults aus 4.8, unbekannter Schlüssel oder falscher Typ ist ein Fehler mit Pfad
   (`orchestrator.limits.maxFixRounds: …`).
3. `openStore(root, run): Store` mit `read()`, `update(fn)`, `log(event)`, `writeStep(record)`, `gateLog(story, n)`.
   `update` liest, wendet an, prüft mit `runStateErrors(raw): string[]` und schreibt im Lock. Eine kaputte Datei ist ein
   Fehler und wird nie überschrieben.
4. `takeDriver(root)`: `driver.json` mit PID und Hostname; lebt der Prozess (`process.kill(pid, 0)`), Fehler, sonst
   übernehmen mit Warnung.
5. `protect-files.ts`: Schreiben unter `.claude/state/orchestrator/` blockieren.
6. `doctor` meldet Fehler des Blocks `orchestrator`.

**Akzeptanzkriterien:** Ein Profil ohne Block liefert die Defaults · zwei Prozesse mit je 50 `update`-Aufrufen verlieren
keinen · bestehende Marathon-Tests laufen unverändert.
**Tests:** Defaults, jeder Fehlerfall, kaputte Datei bleibt unangetastet, toter und lebender Driver, Hook blockiert.
**Abhängigkeiten:** T01.

### T03 – Verify mit JSON, Hooks im Orchestrator-Betrieb

**Ziel:** Die Ausgabe eines roten Schritts ist maschinenlesbar, und Kataster-Hooks stören headless Schritte nicht.
**Dateien:** geändert `.claude/skills/implement/scripts/verify.ts`,
`.claude/hooks/{stop-gate,session-start,metrics}.ts`, `.opencode/plugins/kataster/index.ts`; neu
`test/verify-json.test.mjs`.

**Schritte:**
1. `--json <file>`: Alle Schritte laufen dann über `captured` (Ausgabe wird weiter angezeigt). Datei:
   `{ ok, at, commit, steps: [{ name, ok, skipped?, advisory?, output }] }`, `output` nur bei roten Schritten, die letzten
   20 000 Zeichen ohne ANSI-Farbcodes. Bei `--reuse` ohne Lauf: `{ ok: true, reused: true, steps: [] }` plus `at`, `commit`.
2. Ohne `--json` bleibt das Verhalten gleich.
3. Die drei Hooks beenden sich bei `KATASTER_ORCHESTRATED=1` als Erstes mit 0. Im Plugin entfallen dann Statusblock und
   Idle-Gate.

**Akzeptanzkriterien:** Ausgabe und Exit-Code ohne `--json` sind unverändert · ein roter Test steht mit seiner Meldung in
der Datei · ein nur als Hinweis gewerteter Schritt hat `advisory: true` und macht `ok` nicht rot.
**Tests:** grün, rot je Schritttyp, Flaky-Retry, `--reuse`; jeder Hook mit und ohne die Variable.
**Abhängigkeiten:** keine.

### T04 – Git, Worktrees, Probe

**Ziel:** Ein arbeitsfähiger Worktree je Story, ohne den Haupt-Checkout anzufassen.
**Dateien:** neu `.claude/orchestrator/{git,worktree,probe}.ts`, `test/orchestrator-worktree.test.mjs`; geändert
`.claude/lib/engineering.ts` (`readyInOrder` exportieren).

**Schritte:**
1. `git(cwd, args): { ok, stdout, stderr, code }`, nie mit Shell.
2. `createIntegration(run)`: Basis ist `origin/<defaultBranch>` nach `git fetch origin <defaultBranch>`; ohne Remote der
   lokale Branch. Name aus `runName`.
3. `createStoryWorktree(run, story)`: `git worktree add -b <branch> <pfad> <integration>`. Branchname aus `probe.ts
   backlog` (`storyBranch`). Gibt es den Branch schon: ohne eigene Commits gegenüber der Basis wiederverwenden, sonst in
   `kataster/<run>/<branch>` umbenennen (`git branch -m`) und neu anlegen. Nichts wird gelöscht.
4. `prepareWorktree`: `.claude/node_modules/yaml` mit `cpSync(…, { recursive: true, dereference: true })` kopieren (**kein
   Symlink:** Das Muster `.claude/node_modules/` in `.gitignore` trifft nur Verzeichnisse, ein Link machte den Baum
   schmutzig), `worktree.copy` kopieren, `worktree.setup` ausführen. Danach muss `git status --porcelain` leer sein,
   sonst `setup-failed` mit den Dateien.
5. Story-Status: `story-status.ts ST-NNN in-progress --no-tracker` im Worktree, `BACKLOG.md` und `DONE.md`
   zurücksetzen, nur die Story-Datei committen: `ST-NNN: start`.
6. `probe.ts backlog`: `Candidate[]` plus `branch` je Story. `probe.ts story ST-NNN`: `{ status, lane, checklist,
   coverage, buildErrors, testFiles }`. Ausgabe nur JSON.

**Akzeptanzkriterien:** Branch, Index und Dateien des Haupt-Checkouts sind danach unverändert · `verify.ts` läuft im neuen
Worktree · ein zweiter Lauf am selben Tag bekommt `marathon/<date>-2`.
**Tests:** mit echtem Git: Anlegen, vorhandener Branch mit und ohne Commits, Setup verändert die Lock-Datei, Entfernen
mit unversionierter Datei scheitert sauber.
**Abhängigkeiten:** T02.

### T05 – Gates

**Ziel:** Fünf Gates entscheiden ohne LLM, ob eine Story weiterkommt.
**Dateien:** neu `.claude/orchestrator/gates.ts`, `test/orchestrator-gates.test.mjs`.

**Schritte:** `runGates` nach 5.7. Auszug für Gate 5: je rotem Schritt Name und Ende der Ausgabe, zusammen höchstens
12 000 Zeichen, gleichmäßig verteilt. Timeout beendet den Prozess samt Kindern (eigene Prozessgruppe, `detached: true`,
dann `process.kill(-pid)`) und ist ein rotes Gate mit „timeout after n min".
**Akzeptanzkriterien:** Reihenfolge fest, Abbruch nach dem ersten roten Gate · eine veränderte `verify.ts` im Worktree
wird nie ausgeführt · ein fehlender Szenario-Test nennt den exakten Testtitel.
**Tests:** je Gate grün und rot; Checkliste mit `test`, `file`, `note` je Story-Typ; erfundener Testtitel; geänderter
Story-Text; Timeout.
**Abhängigkeiten:** T03, T04.

### T06 – Adapter-Interface und OpenCode

**Ziel:** Ein Schritt läuft headless in OpenCode und endet immer mit einem `StepReply`.
**Dateien:** neu `.claude/orchestrator/harness/opencode.ts`, `test/orchestrator-opencode.test.mjs`,
`test/fixtures/orchestrator/opencode-server.mjs`.

**Schritte:**
1. `open`: `opencode serve --hostname 127.0.0.1 --port 0` mit zufälligem `OPENCODE_SERVER_PASSWORD` starten, Adresse
   aus der Zeile `server listening on http://…` lesen (Frist 30 s). Anmeldung: Basic, Benutzer `opencode`.
2. `run`, neue Session: `POST /api/session` mit `agent`, `model` (`{ providerID, id, variant }`, aus `provider/model` am
   ersten `/` getrennt), `location: { directory: cwd }` und `permissions`: `deny` für `question` und `subagent`. Danach
   `PUT /api/session/{id}/environment` mit der vollen Umgebung plus den `KATASTER_*`-Werten.
3. `POST /api/session/{id}/prompt` mit `{ text }`.
4. Jede Sekunde: `GET /api/session/{id}/permission`, jede offene Anfrage mit `{ decision: "reject", message: "not
   allowed in an unattended run" }` beantworten und in `denials` aufnehmen. `GET /api/session/{id}`: fertig, wenn
   `time.busy` nicht vor dem Absenden liegt und `time.idle >= time.busy`.
5. Antwort: `GET /api/session/{id}/message?type=assistant&order=desc&limit=50`, nur Nachrichten seit dem Absenden. JSON
   aus dem Text der neuesten: ganzer Text, sonst der letzte Block in ```` ```json ````, sonst von der ersten `{` bis zur
   letzten `}`. Kein JSON → `output: undefined`. `usage` ist die Summe über diese Nachrichten.
6. Fehler: `error.type` `provider.auth` oder Status 401/403 → `auth`; 429 → `rate-limit` mit `retryAfterMs`; Frist
   überschritten → `POST …/interrupt`, dann `timeout`; 404 auf die Session → `session-not-found`; sonst `crash`.
7. `preflight`: `opencode --version` ≥ 2.4, Server startet, `GET /api/agent` nennt die drei Agents.
8. `close`: eigenen Prozess mit SIGTERM beenden, nach 5 s SIGKILL. Nie einen fremden Server anfassen.

**Akzeptanzkriterien:** Kein Pfad mit `experimental` · eine Rechte-Nachfrage hält den Schritt nicht auf · nach `close`
läuft kein Kindprozess mehr.
**Tests:** gegen einen kleinen HTTP-Server, der die Antworten aus 1.3 nachspielt: Erfolg, JSON im Codeblock, kein JSON,
Nachfrage, 401, 429, Timeout, fortgesetzte Session (Verbrauch nicht doppelt gezählt).
**Von Hand, einmal, Ergebnis in den PR:** echter Aufruf in einem Worktree mit einem Modell, das der Nutzer freigibt.
Prüfen, dass das Kataster-Plugin dort lädt.
**Abhängigkeiten:** T01.

### T07 – Builder-Agent, Prompts, `runStep`

**Ziel:** Der Orchestrator baut den Kontext und bekommt ein geprüftes Ergebnis oder einen klaren Fehler.
**Dateien:** neu `.claude/agents/story-builder.md`, `.opencode/agents/story-builder.md`,
`.claude/orchestrator/{prompts,step}.ts`, `.claude/orchestrator/prompts/{build,review}.md`,
`test/orchestrator-step.test.mjs`, `test/fixtures/orchestrator/fake-harness.mjs`; geändert
`test/agent-settings.test.mjs`, Agent-Tabelle in `README.md`.

**Schritte:**
1. `story-builder`: `model: sonnet`, `effort: high`, `disallowedTools: Agent, AskUserQuestion`; OpenCode: `mode:
   subagent`, dieselben `permissions` wie `story-worker`. Text: höchstens 15 Zeilen – Rolle, „die Aufgabe nennt alles,
   was du brauchst", „deine letzte Nachricht ist das verlangte JSON".
2. `prompts.ts` nach 5.9, je Teil eine reine Funktion, die Text bekommt und Text liefert.
3. `runStep` nach 5.6.
4. `fake-harness.mjs`: ein `HarnessAdapter`, der eine Liste von Funktionen `(request) => StepReply` abarbeitet und dabei
   wirklich Dateien schreibt und committet. Er ist der Adapter aller späteren Ablauftests.

**Akzeptanzkriterien:** Der erste Implement-Prompt enthält Story, exakte Testtitel und Dateien, aber keinen Verweis auf
`worker.ts` oder `story-metrics.ts` · ungültiges JSON führt zu genau einem Retry in derselben Session · `auth`
blockiert keine Story.
**Tests:** Prompt je `WorkOrder` · die zwei geteilten Absätze sind wortgleich mit `WORKER.md` · jede Zeile aus 5.6 ·
jede Regel aus 4.4.
**Abhängigkeiten:** T04, T06.

### T08 – Durchstich: eine Story, OpenCode, seriell

**Ziel:** `kataster run --stories ST-NNN --no-push` bringt eine Story der schnellen Spur von `ready` bis `done` auf den
Integrationsbranch.
**Dateien:** neu `.claude/orchestrator/{main,driver,merge}.ts`, `test/orchestrator-run.test.mjs`; geändert
`src/cli.mjs` (Befehl `run`, Hilfe), `.claude/skills/marathon/scripts/marathon-state.ts` und
`.claude/skills/adopt/scripts/adopt-state.ts` (`start-run` verweigert, solange ein Orchestrator-Lauf `running` ist).

**Schritte:**
1. `run` in `src/cli.mjs` wie `export-run`: vor dem Parser abfangen, Argumente durchreichen, `cwd` ist das Repo.
2. `main.ts`: Vorprüfung aus 5.10, dann `run`, `--check`, `--dry-run`, `status`.
3. `drive` nach 5.5, hier mit genau einem Läufer. `pickNext` ist vorläufig „die erste startbare Story".
4. `merge.ts` nach 5.8 ohne Konfliktrunde: Ein Konflikt ist hier `blocked` mit `kind: "step-failed"`.
5. Stories der Spuren `light` und `full` überspringt dieser Stand mit der Zeile „needs reviews (T09)".

**Akzeptanzkriterien:** Mit dem Fake-Adapter endet eine Story in `done`, mit den Commits `ST-NNN: start`, denen des
Builders, dem Merge und `ST-NNN: done` · rotes Gate → zweite Runde mit Gate-Auszug im Prompt → grün · `maxFixRounds`
rote Runden → `blocked` · der Haupt-Checkout ist unverändert · innerhalb einer Harness-Session bricht der Befehl mit
einer erklärenden Zeile ab.
**Tests:** diese Abläufe Ende zu Ende mit echtem Git und echtem `verify.ts`.
**Von Hand:** ein Lauf mit OpenCode über eine `chore` in `kataster-marathon-test`; Zeit, Tokens und Auffälligkeiten in den PR.
**Abhängigkeiten:** T05, T07.

### T08b – Prüfung der Basis und Flaky-Protokoll

**[Nachtrag]** Eigener Task, weil T08 schon in Arbeit war, als er dazukam. T08 bleibt, wie er ist.

**Ziel:** Eine rote Basis kostet keinen Modellaufruf, und ein wackelnder Test stört weder Merge noch Aufräumen.
**Dateien:** geändert `.claude/orchestrator/{gates,types,driver,merge,main}.ts`, `test/orchestrator-gates.test.mjs`,
`test/orchestrator-run.test.mjs`.

**Schritte:**
1. **Prüfung der Basis** nach 5.5. In `gates.ts` den Teil, der `verify.ts --reuse --json` startet und liest, aus
   `verify(env)` in eine exportierte Funktion `runVerify({ worktree, env, e2e, timeoutMs, logFile, signal }):
   Promise<{ result: GateResult; flaky: string[] }>` herauslösen; Gate 5 und die Basisprüfung benutzen beide sie. Aufruf im
   Integrations-Worktree nach `prepareWorktree`, mit `KATASTER_ORCHESTRATED=1`, `KATASTER_RUN`, `KATASTER_SLOT=0`, Protokoll
   nach `<run>/base-verify.log`.
   - Grün: Zeile in `log.jsonl` (`{ type: "base-verify", ok: true, ms, flaky }`), weiter.
   - Rot: `stop = { reason: "integration-red", detail: "the base is red before the first story: <summary>" }`,
     `status: "finished"`. Ausgabe im Terminal: der Detailtext, das Ende des Auszugs (höchstens 40 Zeilen), der Pfad des
     Protokolls und „no story was started; fix <base> and start `kataster run` again". Exit-Code 1. Integrations-Worktree
     mit `removeWorktree` entfernen, der Branch bleibt.
   - Abbruch (`signal`): `stopped`, Grund `interrupted`, wie sonst.
   - Es gibt keinen Schalter, der die Prüfung überspringt.
2. **Flaky-Protokoll.** `verify.ts` hängt bei einem wackelnden Test eine Zeile an `docs/stories/metrics/flaky.jsonl`
   an. Diese Datei ist allen Stories gemeinsam, und ausprobiert (2026-12-15) bricht sie drei Dinge: `git worktree remove`
   ohne `--force` scheitert an der geänderten Datei; `git merge` verweigert, wenn sie im Integrations-Worktree geändert ist;
   zwei Stories mit je einer Zeile geben beim Rebase einen Konflikt, den sonst der Builder bekäme. Darum:
   - `GateReport` bekommt `flaky: string[]` (Dateien aus dem Feld `flaky` des Verify-JSON; fehlt es, leer).
   - **Auf einem Story-Branch steht die Datei nie.** `restoreGenerated` in `gates.ts` behandelt sie wie `BACKLOG.md`, und nach
     Gate 5 wird sie im Story-Worktree auf den Stand von `HEAD` gesetzt; ist sie dort nicht getrackt, wird sie gelöscht.
     Dasselbe im Integrations-Worktree nach der Basisprüfung.
   - Je Datei eine Zeile `flaky: <datei>` in `notes` der Story, ohne Doppel.
   - In der Buchführung (5.8, Schritt 5) hängt der Orchestrator die Zeilen der Story (und beim ersten Merge die der
     Basisprüfung) mit `appendFlaky` (`lib/flaky.ts`) an die Datei im Integrations-Worktree an und committet sie in
     `ST-NNN: done`. Bei `artifacts.commitMetrics: false` ist die Datei git-ignoriert; dann schreibt er in den Haupt-Checkout
     und committet nichts.

**Akzeptanzkriterien:** Rote Basis → kein Aufruf des Adapters, keine Story gestartet, alle Stories auf der Basis weiter
`ready`, Exit 1; nach der Reparatur startet ein neuer Lauf · ohne startbare Story läuft kein Verify · ein wackelnder Test
in einer Story: Story `done`, Worktree entfernt, genau eine Zeile in `flaky.jsonl` auf dem Integrationsbranch,
`flaky.jsonl` in keinem Commit des Story-Branchs · der Haupt-Checkout ist unverändert, ausgenommen das git-ignorierte
Flaky-Protokoll.
**Tests:** diese Abläufe Ende zu Ende mit echtem Git und echtem `verify.ts`. Für den wackelnden Test ein Testbefehl, der in
der Suite rot und für die einzelne Datei grün ist, wie in den vorhandenen Flaky-Tests.
**Abhängigkeiten:** T08.

### T09 – Reviews als JSON

**Ziel:** Reviewer liefern Findings nach Schema, und Code entscheidet daraus den Ausgang.
**Dateien:** neu `.claude/orchestrator/reviews.ts`, `test/orchestrator-reviews.test.mjs`; geändert
`.claude/agents/{code-reviewer,acceptance-tester}.md`, `.opencode/agents/` dieselben zwei, `driver.ts`, `merge.ts`,
`types.ts`, `store.ts` (Prüfung von `ReviewRecord`), `step.ts`, `prompts.ts`.

**Schritte:**
1. In alle vier Agent-Dateien ans Ende ein Abschnitt `## Structured output`, höchstens 8 Zeilen: Sagt die Aufgabe
   „Output: JSON", wird keine Datei geschrieben; die letzte Nachricht ist das JSON; die Schweregrade und
   Merge-Blocker-Arten gelten unverändert; beim `acceptance-tester` ist eine Lücke `major`, eine Anmerkung `minor`.
   **Sonst ändert sich an den Texten nichts.**
2. Finding-IDs vergeben; `previous` mit `still-open` übernimmt das alte Finding mit `stillOpen: true`.
3. `renderReview(record, story)`: `docs/reviews/ST-NNN-code-review.md` bzw. `-acceptance.md` in der Tabellenform, die die
   Agents heute schreiben, mit `merge-blocker: <kind>`, `minor · fix now`, `still open` und dem Verdict in heutigen
   Worten. Commit `ST-NNN: review round <n>`; bei `artifacts.commitReviews: false` nur schreiben.
4. `appendReview` mit übersetztem Verdict.
5. Reviewer nacheinander, beide vor der Entscheidung, dann `decideReview`.
6. **[Nachtrag] Fix-Diff im Re-Review.** `ReviewRecord` bekommt `commit: string` (der `HEAD`, der geprüft wurde). Bei einem
   Re-Review liest `gatherFacts` `git diff <commit des letzten Reviews dieses Reviewers> HEAD` mit denselben Ausnahmen wie der
   ganze Diff, und `reviewPrompt` zeigt ihn hinter den alten Findings als `## Changes since your last review`. Text darunter,
   wortgleich: „This is where to look first, not the limit of the review: the whole diff above is still under review, and a
   new finding outside these changes counts like any other."
   Der Abschnitt entfällt, wenn `commit` kein Vorfahre von `HEAD` ist (Rebase), wenn zwischen beiden ein Merge-Commit liegt
   (`git rev-list --merges <commit>..HEAD` ist nicht leer) oder wenn er länger als `MAX_DIFF` ist.
   **Der ganze Diff bleibt im Prompt, `prompts/review.md` ändert sich nicht.** Delta-Läufe sind schon heute die schwächste
   Stelle der Reviews: Von 12 bekannten Merge-Blockern fand der Stand von `main` 5 wieder, der Branch mit verkleinertem
   Delta-Auftrag 3 bzw. 2 (`docs/analysis/reviews-nachweis.md`, `reviews-kontrolllauf.md`). Ob der Fix-Diff allein reicht,
   entscheidet erst T17.

**Akzeptanzkriterien:** `countTagged`, `countFixNow` und `countStillOpen` zählen in der gerenderten Datei dasselbe wie im
JSON · „pass" mit einem Merge-Blocker führt zu einer Fix-Runde · in der schnellen Spur startet kein Reviewer ·
**[Nachtrag]** ein Re-Review-Prompt enthält den ganzen Diff und den Fix-Diff, ein erstes Review keinen Fix-Diff.
**Tests:** Rendern, Entscheidungen, Re-Review mit überlebtem Finding, Reviewer ändert Dateien (Stash), Reviewer
committet, Fix-Diff nach Fix-Runde, nach Rebase und nach Merge (beide Male ohne Abschnitt).
**Abhängigkeiten:** T08.

### T09b – Funde für andere Stories des Features

**[Nachtrag]** Gehört zu `docs/plans/feature-spec.md` (D10). F3 muss gemergt sein: Das Context Pack nennt dann die Stories des
Features und die bekannten Wechselwirkungen. Kein anderer Task wartet auf T09b; er geht jederzeit nach T09 und F3.

**Ziel:** Entdeckt ein Builder, dass seine Arbeit eine andere Story des Features betrifft, weiß es die nächste Story im
selben Lauf, ohne dass jemand eine Datei ändert.
**Dateien:** geändert `.claude/orchestrator/{types,schemas,machine,probe,prompts,step,store,driver}.ts`,
`.claude/orchestrator/prompts/{build,review}.md`, die Fake-Antworten in den Tests; neu `test/orchestrator-interactions.test.mjs`.

**Schritte:**
1. `ImplementOutput` und `IMPLEMENT_SCHEMA` bekommen das Pflichtfeld `interactions: { story: string; effect: string }[]`
   (`story` nach `^ST-[0-9]{3,}$`, `effect` nicht leer). `IMPLEMENT_FIELDS` erklärt es: „what your work means for **another**
   story of the feature and the context pack does not say yet; empty when there is nothing". `semanticErrors`: `story` ist
   nicht die eigene. Dass die Story existiert, wird nicht geprüft.
2. `Candidate` und `StoryRun` bekommen `feature: string | null`, gelesen in `probe.ts backlog` mit `featureOf`. `StoryRun`
   bekommt `interactions: ImplementOutput["interactions"]`. `transition` hängt sie bei `implemented` an wie `decisions`, bei
   jedem `result`, ohne Doppel (gleiche Story, gleicher Text).
3. `PromptFacts` bekommt `fromSiblings: { from: string; story: string; effect: string }[]`: die `interactions` aller **anderen**
   Stories des Laufs mit demselben `feature` (nicht `null`), gleich in welcher Phase. Zuerst die, die diese Story nennen, dann
   die übrigen; höchstens 20, der Rest als Zahl.
4. Neuer Teil hinter dem Context Pack, im vollen Implement-Prompt und im Review, nur wenn es Einträge gibt:
   `## Found by other stories of this run`, je Zeile `- ST-041 about ST-044: <effect>`. Darunter: „Reports of other builders,
   not decisions: check them against the code. They change neither the story nor a documented rule."
5. `build.md`: ein Satz – `docs/features/` wird nie geändert, ein Fund gehört in `interactions`; braucht er eine fachliche
   Entscheidung, ist das Ergebnis `blocked`. `review.md` bekommt **keine** neue Regel. **[Nachtrag]** T09d ändert das.
6. Die Zusammenfassung aus T11 bekommt einen eigenen Punkt (ist T11 noch nicht gemergt, baut T11 ihn mit):
   „Interactions found – take each into the domain model or a feature spec, or drop it", je Zeile die meldende Story, die betroffene Story und der Text.

**Akzeptanzkriterien:** Story B desselben Features sieht im Prompt, was A im selben Lauf gemeldet hat; eine Story ohne oder
mit anderem Feature sieht es nicht · ein Prompt ohne Einträge ist Zeichen für Zeichen wie vorher, abgesehen von der
Feldbeschreibung und dem Satz in `build.md` · die Einträge überstehen `resume` und stehen auch bei einer blockierten Story.
**Tests:** je Schritt ein Fall; 25 Einträge (20 und „5 more"); Ablauf mit zwei Stories und Fake-Adapter.
**Abhängigkeiten:** T09, F3 (`docs/plans/feature-spec.md`).

### T09c – Probelauf: `--dry-run` spielt den Lauf durch

**[Nachtrag]** Aus Issue #75. Kein anderer Task wartet darauf.

**Ziel:** Vor dem Start ist zu sehen, welche Stories der Lauf baut, wo er enden würde, was er liegen lässt und warum. Nur Code,
kein Modellaufruf.
**Dateien:** neu `.claude/orchestrator/rehearsal.ts`, `test/orchestrator-rehearsal.test.mjs`; geändert
`.claude/orchestrator/{probe,types,worktree,decide,driver,main}.ts`, `test/orchestrator-run-cli.test.mjs`.

**Schritte:**
1. `probe.ts rehearsal` liefert `RehearsalProbe`:
   ```ts
   export interface RehearsalProbe {
     entries: BacklogEntry[];                                        // wie `backlog`
     status: Record<string, string>;                                 // jede Story-ID des Checkouts → Status
     hotspots: Record<string, { id: string; question: string }[]>;   // je `ready`-Story die offenen Hotspots
   }
   ```
   Ein Hotspot gehört zu einer Story, wenn er offen ist (`isOpenHotspot`) und entweder seine ID in der Story-Datei steht oder
   einer seiner `refs`. Gelesen wird die ganze Datei mit Frontmatter. Fehlt `events.yaml`, ist die Liste leer.
   `question` ist `firstSentence` der Frage. `worktree.ts` bekommt `probeRehearsal` neben `probeBacklog`.
2. Die Auswahl der nächsten Story wandert aus dem Driver als reine Funktion nach `decide.ts`: `nextEntry(entries, taken:
   ReadonlySet<string>, only: string[] | null): BacklogEntry | null` – der erste Eintrag, der nicht vergeben ist, keine `openDeps`
   hat und in `only` steht, falls gesetzt. Driver und Probelauf benutzen dieselbe. T16 ersetzt sie durch den Scheduler.
3. `rehearse({ probe, only, limits }): Rehearsal`, rein, ohne Dateizugriff:
   ```ts
   export interface Rehearsal {
     order: BacklogEntry[];
     stop: { reason: StopReason; detail: string };
     left: { id: string; why: string }[];
     hotspots: { story: string; id: string; question: string }[];
   }
   ```
   Schleife: `nextEntry` mit den `openDeps` abzüglich der schon durchgespielten Stories, dann das **echte** `stopReason` mit einem
   gedachten `RunState` (Stories aus `newStory`, Phase `done`, `consecutiveBlocked: 0`) und Fakten ohne Störung (`usage: null`). Kommt ein
   Grund, ist Schluss; sonst gilt die Story als `done`, weiter. Keine Grenze wird nachgebaut.
4. `left`: alle `ready`-Stories (bei `--stories` nur die genannten), die nicht in `order` stehen, und jede genannte ID, die nicht
   `ready` ist. `why` ist der erste zutreffende Text:
   - ID gibt es nicht: `does not exist`
   - nicht `ready`: `is <status>, not ready`
   - offene Abhängigkeiten, die der Probelauf nicht erledigt hat, mit Komma verbunden: `waits for ST-005 (not in --stories)`,
     wenn sie `ready` ist und in der Auswahl fehlt; `waits for ST-005 (does not exist)`; `waits for ST-005 (<status>)`, wenn sie
     nicht `ready` ist; sonst `waits for ST-005`
   - sonst: `after the stop`
5. `hotspots` nur für Stories in `order`.
6. Ausgabe von `--dry-run`; ein Abschnitt ohne Einträge entfällt, außer dem ersten:
   ```text
   Order the stories would be built in, if each of them ends done:
     1. ST-001  …                      (Zeile wie heute)
   The run would end there: max-stories – the run has started 6 stories (limit 6)
   Not built by this run:
     ST-007  waits for ST-005 (not in --stories)
   Open questions in the model – a builder may not decide them and could stop there:
     ST-003  HS-12: Who may cancel a paid order?
   ```
   `--max-stories` und die anderen Grenzen gelten wie beim Lauf. Das Budget lässt sich nicht vorhersagen; ist eins gesetzt, sagt eine
   Zeile das. Der Probelauf liest den Checkout, der Lauf startet von der Basis: Die bestehende Warnung zu uncommitteten Stories bleibt.
7. Exit-Code 0, auch mit Einträgen in `left` oder `hotspots`. Der Probelauf ist ein Hinweis, kein Gate, und ein echter Lauf ruft ihn
   nicht auf.

**Akzeptanzkriterien:** Mit einem Fake-Adapter, bei dem jede Story `done` wird, baut der echte Lauf genau die Stories aus `order` in
dieser Reihenfolge und endet mit demselben Grund · `--dry-run` legt weder Branch noch Worktree an und ändert keine Datei · eine Kette
A → B → C erscheint ganz, obwohl B und C heute noch warten.
**Tests:** je Text aus Schritt 4 ein Fall · Grenze `maxStories`, `foundation-gate`, `nothing-left` · Zyklus in `depends_on` endet (alle in
`left`) · Hotspot über die eigene ID, über `refs`, entschieden (fehlt) · der Vergleich mit dem echten Lauf aus den Kriterien.
**Abhängigkeiten:** T09.

### T09d – Reviewer melden Funde für andere Stories

**[Nachtrag]** Aus dem echten Lauf vom 2026-12-16 (ein Feature, fünf Stories, alle `done`). Kein anderer Task wartet darauf.

**Befund:**
- Alle fünf Builder gaben `interactions: []` zurück, obwohl Feld und Regel im Prompt standen. Zwei Funde, die eine andere Story
  betrafen, kamen von einem Reviewer. Dessen JSON hat kein Feld dafür, also standen sie nur in `notes`, und die betroffene Story
  hat sie nicht gesehen.
- In zwei von drei Fix-Runden sagte der `acceptance-tester` `fix` wegen eines einzigen `fixNow`-Minors. Das führte zu einem
  Re-Review. Der Prompt verlangt es so: `fix` heißt dort „the builder must change something".

**Ziel:** Was ein Reviewer über eine andere Story des Features herausfindet, steht im Prompt der nächsten Story. Builder und
Reviewer wissen an konkreten Fällen, was dort hineingehört. Für Minors allein gibt es kein zweites Review.
**Dateien:** geändert `.claude/orchestrator/{types,schemas,machine,driver,step,prompts,decide}.ts`,
`.claude/orchestrator/prompts/{build,review}.md`, `test/fixtures/orchestrator/fake-harness.mjs` (`reviewed`), die Tests der Schritte,
`CHANGELOG.md`, `docs/plans/README.md`. `decide.ts` bekommt nur Kommentare, `decideReview` ändert sich nicht.

**Schritte:**
1. `ReviewOutput` und `REVIEW_SCHEMA` bekommen das Pflichtfeld `interactions`, gleich gebaut wie bei `implement`. Beide Schemas benutzen
   dieselbe Konstante.
2. `semanticErrors`: Die Regel „nicht die eigene Story" gilt für beide Schritte und steht nur einmal im Code. `runStep` gibt
   `story: story.id` auch beim Review mit. Die Meldung heißt für beide: `interactions[0].story: ST-041 is the story of this step – only a
   finding about another story of the feature belongs in interactions`.
3. Das Ereignis `reviewed` bekommt `interactions?: Interaction[]`; der Driver füllt es aus `result.output.interactions`. `transition`
   hängt sie mit `addInteractions` an die Story an, gleich nach `s.reviews.push(review)`: bei jedem Urteil, auch bei `block` und auch,
   wenn noch ein Reviewer fehlt. `ReviewRecord`, `recordReview` und die Datei in `docs/reviews/` ändern sich nicht.
4. Das Feld ist in `IMPLEMENT_FIELDS` und `REVIEW_FIELDS` mit demselben Text erklärt, aus einer Konstante:
   ```text
   - `interactions`: what another story of the feature has to know from this work – each with the `story` (its ID, never the one of this step; one that is not `done` where there is one) and the `effect` in one or two sentences. Three cases always belong here: a case this story leaves to another one; a rule of the model the code does not keep yet because another story builds it; a state the code makes reachable that the command of another story has to respect. General knowledge of the context pack does not need repeating, but that the pack names the rule is no reason to leave out such a case. Empty when there is none, and for a story without a feature.
   ```
5. `REVIEW_FIELDS`, zusätzlich nur für den Reviewer, am Ende derselben Zeile: ` A finding can stand in both lists: in `findings` for this story, here for the other one. In a re-review name only what is new.`
6. `build.md`: Der zweite Satz des Punktes zu `docs/features/` wird: „What your work means for **another** story of the feature goes into
   `interactions` – also what you decided to leave to it; when it needs a domain decision, the pass is `blocked`."
7. `review.md` bekommt nach dem Punkt zu `mergeBlocker` einen neuen: „What you find that another story of the feature has to know goes
   into `interactions`, also when it is no finding against this story or only a minor one. It changes nothing about the verdict."
8. `siblingsPart`: Der Schlusssatz wird „Reports of the builders and reviewers of those stories, not decisions: check them against the
   code. They change neither the story nor a documented rule." Überschrift, Zeilenform, Reihenfolge und Grenze bleiben. Die Kommentare an
   `Interaction`, `SiblingFinding`, `StoryRun.interactions` und `siblingFindings` nennen auch die Reviewer.
9. Urteil: In `review.md` wird der Punkt zu `verdict` zu: „`verdict`: `pass` – nothing has to be checked again before the merge;
   `fix` – there is a blocker, a major or a merge blocker, new or still open; `block` – this cannot be solved within the story (put the
   question in `questions`). Minors alone are a `pass`, also with `fixNow`: the builder fixes those and the story merges without a second
   review. So a gap you want to see again – a scenario without a real test, a failing test, a violated rule – is a `major`, never a `fixNow` minor."
   In `REVIEW_FIELDS` wird der zweite Satz von `verdict` zu: „`fix` needs at least one blocker, major or merge blocker, new or
   `still-open`; `fixNow` minors alone are a `pass`; `block` needs a question."
10. `semanticErrors` nimmt ein `fix` mit `fixNow`-Minors allein **weiter an**, und `decideReview` schickt den `acceptance-tester` dann weiter
    noch einmal hin (5.4, Zeile 3). Ein Retry dafür wäre teurer als das Re-Review, und ein falsch eingestufter Regelbruch ginge sonst
    ungeprüft durch. Die Agent-Dateien der Reviewer bleiben unverändert; sie sagen schon, dass eine Lücke `major` ist.

**Akzeptanzkriterien:** Meldet der Reviewer von Story A etwas über Story B desselben Features, steht es im Prompt des Builders und der
Reviewer von B · Meldungen eines Builders und seiner Reviewer zur selben Story stehen beide da, gleicher Text nur einmal · ein Review mit
`block` verliert seine Meldungen nicht · `pass` mit einem `fixNow`-Minor des `acceptance-tester` gibt eine Fix-Runde und danach den
Merge ohne weiteres Review · `fix` mit demselben Minor gibt wie heute ein Re-Review · ein alter Zustand bleibt gültig.
**Tests:** je Schritt 1 bis 3 ein Fall; der Text aus Schritt 4 steht wortgleich in beiden Prompts, der Zusatz aus 5 nur im Review;
Ablauf mit zwei Stories und Fake-Adapter, bei dem nur der Reviewer meldet; die beiden Fälle `pass` und `fix` mit einem Minor. Der Test
„the review rules got no new rule" aus T09b wird durch einen für Schritt 7 ersetzt. `test/orchestrator-machine.test.mjs` bleibt bis
auf neue Fälle unverändert.
**Abhängigkeiten:** T09b.

### T10 – Claude-Adapter

**Ziel:** Derselbe Lauf funktioniert mit `--harness claude`.
**Dateien:** neu `.claude/orchestrator/harness/claude.ts`, `test/orchestrator-claude.test.mjs`,
`test/fixtures/orchestrator/claude` (ausführbares Node-Skript, über `PATH` gefunden).

**Schritte:**
1. Aufruf, Prompt über stdin:
   `claude -p --agent <agent> --output-format stream-json --verbose --json-schema <schema> --permission-mode <modus> --disallowedTools Agent,AskUserQuestion,SendMessage,CronCreate,RemoteTrigger,ScheduleWakeup`
   plus `--session-id <uuid>` oder `--resume <id>`, optional `--model`, `--effort`, `--max-budget-usd`.
   **[Nachtrag]** `stream-json` statt `json`, weil nur dort die Zeilen `type: "rate_limit_event"` stehen (gemessen, siehe
   Anhang). Gelesen wird zeilenweise; gebraucht werden nur die letzte Zeile `type: "result"` – sie hat die Felder aus 1.3 –
   und das letzte `rate_limit_info`. Unbekannte und nicht lesbare Zeilen werden übergangen; fehlt die Ergebniszeile: `crash`.
2. Ergebnis: `output = structured_output`; `usage` aus **`usage`**. Kosten: `total_cost_usd` minus dem zuletzt für diese
   Session gespeicherten Wert, denn nach `--resume` ist er kumuliert.
3. Fehler: `api_error_status` 401/403 → `auth`, 429/529 → `rate-limit`, `subtype: error_max_budget_usd` → `budget`,
   `error_max_structured_output_retries` → `ok: true` mit `output: undefined`, sonst `crash`. Frist: SIGTERM, nach 10 s
   SIGKILL → `timeout`.
   **[Nachtrag]** Bei `rate-limit`: `retryAfterMs = resetsAt * 1000 - jetzt + 60 000` (mindestens 60 000), wenn das letzte
   `rate_limit_info` `status: "rejected"` und eine Zahl in `resetsAt` (Unix-Sekunden) hat, sonst `null`. Umgekehrt ist ein
   Fehler mit `status: "rejected"` immer `rate-limit`, auch ohne `api_error_status`. Aus dem Text der Meldung wird keine
   Zeit gelesen.
4. `denials` aus `permission_denials`.
5. `preflight`: Version ≥ 2.1.259; `hasTrustDialogAccepted` für das Repo in `~/.claude.json` (bzw.
   `$CLAUDE_CONFIG_DIR`) ist `true`, sonst `error`: „start `claude` once in <root> and accept the trust dialog – without
   it the allow rules are ignored". Fehlen Allow-Regeln für `git add`, `git commit` oder die Testbefehle: `warning`.
   **Regeln werden nie geschrieben.**

**Akzeptanzkriterien:** Alle Ablauftests aus T08 und T09 laufen auch über den Claude-Adapter mit dem Fake-Programm · die
Kosten einer fortgesetzten Session werden nicht doppelt gezählt.
**Tests:** Argumente je Fall, jedes Fehlerbild, nicht vertrautes Repo, **[Nachtrag]** Limit mit und ohne `resetsAt`, `allowed`
trotz 429 (→ `null`), Strom ohne Ergebniszeile.
**Von Hand:** ein echter Lauf wie in T08. Läuft dabei ein Nutzungslimit voll, kommen die echten Zeilen ohne IDs als Fixture
in den Test; bis dahin ist der abgelehnte Fall nur angenommen.
**[Nachtrag 2026-12-16, gemessen oder entschieden mit Claude Code 2.1.348; geht dem Text oben vor]**
1. **StructuredOutput.** Ein Agent mit `tools:`-Liste liefert trotz `--json-schema` kein `structured_output`, solange
   `StructuredOutput` nicht in der Liste steht; `story-builder` hat keine Liste und liefert es. Darum steht
   `StructuredOutput` in `tools:` von `.claude/agents/code-reviewer.md` und `acceptance-tester.md` (die OpenCode-Agenten bleiben,
   wie sie sind; ein Test hält beides fest). `preflight` meldet einen `error`, wenn einer der drei Agenten in `.claude/agents`
   fehlt oder eine Liste ohne `StructuredOutput` hat. Fehlt `structured_output` in einem erfolgreichen Ergebnis, gilt
   `extractJson(result)` aus `opencode.ts`; findet auch das nichts, ist `output` undefined.
2. **Aufruf.** Zusätzlich immer `--strict-mcp-config`, dazu `--mcp-config <cwd>/.mcp.json`, wenn die Datei existiert (sonst
   lädt jeder Schritt die persönlichen MCP-Konnektoren des Nutzers). `--disallowedTools`: `Agent,AskUserQuestion,SendMessage,
   CronCreate,RemoteTrigger,ScheduleWakeup,Workflow,EnterWorktree,ExitWorktree,Monitor,PushNotification`. `cwd` ist
   `request.cwd`, der Prompt geht über stdin, die Umgebung ist `process.env` plus die Werte aus `open()` plus `request.env`.
   `--max-budget-usd` zählt nur den einzelnen Aufruf, auch nach `--resume`; ein `request.budgetUsd` über 0 geht unverändert
   hin. Ist es 0 oder kleiner, startet der Adapter keinen Prozess und gibt `budget` zurück (Detail „the budget of the run is
   used up", `session` wie im Auftrag): `claude --max-budget-usd 0` endet mit Exit 1 ohne Ergebniszeile, und `stopReason`
   prüft das Budget nur vor einer neuen Story – eine laufende bekäme sonst zweimal `crash` und würde zu Unrecht blockiert.
   stdout und stderr werden als Strom in UTF-8 gelesen (`setEncoding`), damit ein Zeichen zwischen zwei Chunks heil bleibt.
3. **Ergebniszeile, in dieser Reihenfolge.** Eigener Abbruch (`signal`) ist `aborted`, eigene Frist `timeout` – nach SIGTERM
   kommt keine Ergebniszeile; beendet wird die ganze Prozessgruppe. Keine Ergebniszeile: `crash` mit dem Ende von stderr (ein
   unbekannter Agent: Exit 1, stdout leer, der Grund nur auf stderr). `startup_failure_reason: "resume_target_not_found"` oder ein
   Eintrag in `errors`, der mit „No conversation found with session ID" beginnt: `session-not-found`. `subtype:
   error_max_budget_usd` (gemessen, `is_error` ist true): `budget`. `error_max_structured_output_retries` (nicht gemessen):
   `ok: true`, `output` undefined. `is_error: true` ist ein Fehler, auch bei `subtype: "success"` (gemessen mit einem
   unbekannten Modell: `api_error_status` 404) – Zuordnung wie oben, sonst `crash` mit dem Text aus `result` oder `errors`.
   `rate_limit_info.status` kann auch `allowed_warning` sein; nur `rejected` ist ein Limit.
4. **Kosten und Tokens.** Kosten des Aufrufs = Summe von `costUSD` über alle Modelle in `model_usage_since_last_result`
   (gilt je Aufruf, auch nach `--resume`; gemessen). Fehlt das Feld: bei einer neuen Session `total_cost_usd`; bei einer
   fortgesetzten `total_cost_usd` minus dem letzten Wert, den die Adapter-Instanz für die Session kennt – kennt sie keinen, ist
   `costUsd` null. Nie der kumulierte Wert. Tokens aus `usage`; ist `usage` überall 0 (so bei `error_max_budget_usd`), aus
   `model_usage_since_last_result` (`inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`).
5. **preflight.** Für die Warnung zu fehlenden Allow-Regeln zählen `.claude/settings.json` im Repo und die `settings.json` im
   Claude-Konfigurationsordner des Nutzers; `.claude/settings.local.json` zählt nicht, weil sie in den Worktrees fehlt – steht
   eine Regel nur dort, sagt die Warnung das. Bei `permissionMode: dontAsk` gehört auch das Bearbeiten von Dateien zu den
   nötigen Regeln: Erfüllt ist es mit einem Eintrag `Edit` oder `Edit(…)` in `permissions.allow` (der Pfad wird nicht bewertet;
   `Write` allein zählt nicht). Die Warnung nennt ihn `Edit(/**)` und führt ihn vor `git add` auf; bei `acceptEdits` wird nichts
   gemeldet (gemessen, siehe Anhang). `--version` hat wie bei OpenCode eine großzügige Frist (120 s).
6. **main.ts.** Die Sperre für `--harness claude` entfällt; der Adapter wird nach `config.harness` gewählt. In einer Claude- oder
   OpenCode-Session verweigert der Lauf weiter den Start.
7. **Ablauftests.** Statt aller Tests aus T08 und T09 laufen vier Abläufe über den echten Adapter mit dem Fake-Programm:
   `fast`-Story bis `done`; `light`-Story mit Blocker, Fix-Runde in derselben Builder-Session, Re-Review in einer neuen Session;
   ungültige Antwort, dann ein Retry mit `--resume`; unbekannte Session, dann eine neue Session mit vollem Prompt. Die übrigen
   Abläufe laufen nur über den Fake-Adapter, damit die Suite schnell bleibt.

**[Nachtrag, Umsetzung]** Zwei Stellen sind im Code so entschieden: (a) Als vertraut gilt ein Repo, wenn `hasTrustDialogAccepted`
für **den Git-Hauptordner** in `.claude.json` des Konfigurationsordners (`$CLAUDE_CONFIG_DIR`, sonst `~/.claude.json`) `true` ist
– gemessen, nur dieser eine Eintrag zählt (siehe Anhang): ein vertrauter Ordner über dem Repo zählt nicht, bei einem Projekt in
einem Unterordner zählt der Eintrag des Repos, nicht der des Unterordners. Der Adapter sucht genau einen Ordner nach (und dessen
`realpath`): den Hauptordner des Repos von `root` – bei einem Worktree der des Haupt-Checkouts, über das gemeinsame `.git` –, ist
`root` kein Git-Repo, `root` selbst. (b) Ein Ergebnis mit
`rate_limit_info.status: "rejected"` ist immer `rate-limit`, auch mit `api_error_status` 401; sonst entscheidet
`api_error_status`.

**Abhängigkeiten:** T07; für die Ablauftests T09.

### T11 – Konflikte, Abschluss, Push, PR

**Ziel:** Ein Lauf über mehrere Stories endet in einem PR, und ein Konflikt geht an den Builder zurück.
**Dateien:** neu `.claude/orchestrator/finish.ts`, `test/orchestrator-finish.test.mjs`; geändert `merge.ts`,
`driver.ts` und für den Nachtrag zu den Meldungen `decide.ts`.

**Schritte:**
1. Konfliktrunde nach 5.8, Schritt 2.
2. `finish`: `verify.ts` ohne `--reuse` auf dem Integrationsbranch; Zusammenfassung nach `<run>/summary.md`; bei
   `finish.push` `git push -u origin <integration>`; bei `finish.pullRequest` und `review.pullRequest: "gh"`
   `gh pr create --body-file`, als Entwurf, wenn Verify rot ist. Gibt es für den Branch schon einen PR: `gh pr edit`.
   Ohne gemergte Story kein Push und kein PR.
3. Zusammenfassung: gemergte Stories · blockierte mit Grund und Branch · Fragen mit Pfad des Dokuments · Entscheidungen
   mit Default · notierte Minors und unbelegte Kriterien · Begriffe und ADR-Vorschläge · verweigerte Befehle (für neue
   Allow-Regeln) · Zeit, Tokens und Kosten je Story und Schritt · **[Nachtrag]** wackelnde Tests mit Story (aus `notes` und der
   Basisprüfung) · **[Nachtrag]** eine Zeile „first pass: n of m merged stories" (`fixRounds = 0` beim Merge) · bei Jira der Hinweis `/backlog push`.
4. Schlägt Push oder PR fehl: Status `stopped`, `resume` versucht nur diesen Teil erneut.

**[Nachtrag, echter Lauf 2026-12-16] Überholte Entscheidungen.** Der Builder entscheidet in einer Fix-Runde manchmal neu, was er vorher
anders entschieden hat; beide Einträge stehen in `decisions`. Die Zusammenfassung listet sie je Story in der Reihenfolge der
Durchgänge und schreibt darüber, dass bei einem Widerspruch die spätere gilt. Der Code rät nicht, welche überholt ist.

**[Nachtrag, echter Lauf 2026-12-16-6] Nur Meldungen, die noch jemand braucht.** Mit T09d kamen aus fünf Stories 26 Meldungen, viele
sagen dasselbe in anderen Worten. Im Prompt von ST-009 betrafen 5 von 20 gezeigten Zeilen die Story selbst, alle anderen eine Story,
die schon `done` war; 6 weitere fielen der Grenze zum Opfer. Der Code vergleicht keine Texte, er filtert nach dem Zustand:
- **Prompt:** `siblingFindings` lässt eine Meldung über eine **andere** Story weg, wenn diese im Lauf `done` ist. Meldungen über die
  eigene Story bleiben immer, Reihenfolge und `MAX_SIBLINGS` auch. Der Zustand behält alles.
- **Zusammenfassung** („Interactions found", T09b): Eine Zeile bekommt eine Meldung, wenn die betroffene Story im Lauf nicht `done` ist
  oder nicht zum Lauf gehört, oder wenn sie in `run.stories` **vor** der meldenden Story steht – dann hat sie beim Bauen niemand gelesen.
  Der Rest ist eine Zahl: „n more were about stories built later in this run – their builders had them in the prompt". Mit T16
  ist die Reihenfolge in `run.stories` kein Beleg mehr; dort zählt, ob die betroffene Story beim Melden schon `done` war.
- **Tests:** je Fall einer; dazu eine Story ohne übrige Meldungen: Der Teil fehlt dann ganz.

**[Nachtrag, Auftrag zu T11, 2026-12-16] Konfliktrunde (A).** Gemessen in einem Wegwerf-Repo (siehe Anhang):
1. Scheitert der Rebase an Konflikten, bricht der Orchestrator ihn ab (`git rebase --abort`) und versucht dasselbe als
   `git merge --no-commit --no-ff <integration>`. Die Dateien für `merge-conflict` kommen aus **diesem** Merge, nicht aus dem
   Rebase (der nennt nur den ersten Commit).
2. Läuft dieser Merge sauber (ein Branch, der eine Änderung selbst zurücknimmt, bricht nur den Rebase), folgt
   `git commit --no-edit` und es geht mit den Gates weiter – ohne Builder, ohne Fix-Runde.
3. Es wird gemerged statt rebased, wenn `story.mergedIn` gesetzt ist **oder** `git rev-list --merges <integration>..HEAD`
   nicht leer ist (nach einem Merge-Commit legt ein Rebase die gelöste Auflösung erneut vor).
4. Mit `mergedIn` und Konflikt bleibt der Merge stehen, kein `--abort`; jeder andere Fehler bricht ab und ist `failed`.
   Endet eine Konfliktrunde blockiert (Builder meldet `blocked`/`spec-wrong`, der Schritt scheitert, `fix-rounds` ist erreicht),
   bricht der Driver den stehenden Merge im Worktree ab (`abortStandingMerge`) und vermerkt es in den Notizen.
   Der Driver wendet für „conflict" `merge-conflict`, für „failed" `step-failed` an.
5. `runGates`: Existiert `MERGE_HEAD`, läuft kein anderes Gate; das Ergebnis ist ein einziges `committed` rot („the merge is not
   finished", offene Dateien, „stage them by name and finish with git commit --no-edit"). Ein leerer `git status` bei gesetztem
   `MERGE_HEAD` (alles auf die eigene Seite gelöst) zählt wie offene Marker. Mit `mergedIn` ist `committed` auch rot, wenn eine
   geänderte Textdatei eine Zeile `<<<<<<< ` **und** eine Zeile `>>>>>>> ` hat (nicht `git diff --check`).
6. Prompt: „finish the merge with `git commit --no-edit`", „do not abort the merge"; die Regel „Nachricht beginnt mit ST-NNN" gilt für diesen
   einen Commit nicht. Ein Absturz in einer „conflict"-Order bleibt „conflict" (neue Session, voller Prompt), jede andere
   Order wird „resume" (T13 ändert das).
7. `resolvedOf`: Es zählt der letzte Schritt des Reviewers, der jetzt fällig ist.

**[Nachtrag, Auftrag zu T11] Abschluss und Zusammenfassung (B, C).**
- `finish.ts` läuft im Driver nur, wenn der Status sonst `finished` wäre und die Basis nicht rot ist; ohne gemergte Story entsteht nur
  `summary.md`. Die Verify-Option `reuse` (Standard `true`, hier `false`) lässt `--reuse` weg; Log `<run>/final-verify.log`, danach
  `resetFlakyLog`; wackelnde Dateien über `appendFlaky` (ignoriert → Hauptcheckout, sonst Integrationsworktree und Commit vor dem Push).
  Rotes Verify: Status bleibt `finished`, PR als Entwurf, erste Zeile der Zusammenfassung sagt es, Exit 0. Ctrl+C im Abschluss:
  `stopped`/`interrupted`.
- Push: `git push -u origin refs/heads/<b>:refs/heads/<b>` aus dem Integrationsworktree, nie `--force`; verweigert für den
  Default-Branch und für alles außer `marathon/…`; Frist `gateTimeoutMinutes`. Kein `origin`: kein Push, kein PR, eine Zeile in
  Zusammenfassung und Terminal, Status `finished`. PR nur nach erfolgreichem Push und nur bei `finish.pullRequest` und
  `review.pullRequest: "gh"`; offener PR über `gh pr list --head <b> --state open --json url,number,isDraft` (nicht `gh pr view`, das findet auch
  geschlossene); bei rotem Verify wird ein offener PR, der noch kein Entwurf ist, nach `gh pr edit` mit `gh pr ready <n> --undo` zum
  Entwurf (Grün ändert den Entwurfsstatus nie – ihn zu verlassen ist Sache des Nutzers; ein Fehler ist `finish-failed`); sonst `gh pr create --base <Default-Branch> --head <b> --title … --body-file …` (`--draft` bei rotem Verify);
  Titel „Marathon <run>: <n> stories". `gh` ohne Shell, `GH_PROMPT_DISABLED=1`, mit Frist. Die URL steht in `run.pr`.
- Scheitern Push oder PR: `stopped` mit dem neuen `StopReason` `finish-failed`; `finishRun` ist eine eigene, wiederholbare Funktion
  (T13 ruft sie beim Fortsetzen auf; das Fortsetzen selbst ist nicht gebaut). `RunState.finish?: { push, pullRequest }` wird beim
  Start aus der Konfiguration (mit `--no-push`) gesetzt; ein altes `run.json` ohne das Feld bleibt gültig und folgt der Konfiguration.
- Zusammenfassung: reine Funktion (Zustand und Fakten rein, Text raus, leere Abschnitte fehlen, Englisch), Notizen nach Präfix sortiert
  (sonst „Other notes"), Fragen = offene der blockierten Stories plus `domain`/`product`-Fragen aller `ReviewRecord`s, Tabelle mit
  Uncached/Cached-Tokens, `costUsd` null oder 0 bei Tokens = „no price" (nie „$0"), „first pass: n of m" nach Stories ohne
  Implement-Schritt mit `round > 0`, wackelnde Tests der Basis aus `base-verify` im Log, der ganze Text durch `redactor`, Modelltext
  in einer Zeile mit entschärftem `@name` und `#12`, PR-Text über 60000 Zeichen an einer Zeilengrenze gekürzt (`summary.md` bleibt
  vollständig), Jira-Hinweis nur bei `backlog.provider: "jira"`.

**Akzeptanzkriterien:** Zwei Stories, die dieselbe Zeile ändern, landen nach einer Konfliktrunde beide auf dem
Integrationsbranch · nach einer Konfliktrunde läuft in den Spuren `light` und `full` der `code-reviewer` noch einmal · nie ein
Push auf den Default-Branch, nie `--force`.
**Tests:** Konflikt gelöst; Konflikt bis `fix-rounds`; Push gegen ein lokales Bare-Repo; `gh` als Fake im `PATH`.
**Abhängigkeiten:** T08b, T09.

### T11b – the builder runs no gate; the gate reuses only its own run

**Why.** In a real `kataster run` (OpenCode, story ST-211) the full suite ran far more often than needed. The builder ran
`npm test`, `npm run typecheck` and `verify.ts` itself, on uncommitted code, so gate 5 (`verify.ts --reuse`) could not
reuse that run ("the last run was on uncommitted code") and ran everything again: the builder's own runs plus two full
gates of about 130 s each (the gate after the pass, the merge gate – which already reused when it could). Worse, gate 5
trusted `.claude/state/last-verify.json` in the story's worktree, and the builder can write that file or run `verify.ts`
itself: a green result could be faked or left over, and only the final check (no reuse) would catch it, after the stories
are merged.

**Goal.** The builder never runs the full suite; the gate after a builder pass always runs for real; the merge gate reuses
only a run the orchestrator made itself.

**Changes.**

1. `prompts/build.md` – the builder runs only the tests it works on and the type check, never `verify.ts`, the whole suite
   or the browser tests. A checklist item that only says the suite, the type check or the gate is green is ticked and named
   in `criteria` with a `note`: the gate proves it.
2. `gates.ts` – `GateContext` gets `reuse` (false after a builder pass, true at the merge) and `ownVerify` (a file in the
   run's directory, `verify-<ID>.json`, which a builder cannot write). Gate 5 passes `--reuse` only when `reuse` is set
   *and* `ownVerify` exists, and then copies it over the worktree's state file first, so a forged file is overwritten. After
   every run the worktree's state file is copied to `ownVerify`, or `ownVerify` is removed when `verify.ts` left none. A
   copy that fails is a red verify gate ("the verify state could not be kept"), never a throw. `runVerify` keeps its default
   (`reuse` true): the check of the base and the final check do not go through `runGates`.
3. `driver.ts` / `merge.ts` – the verifying step passes `reuse: false`, the merge passes `reuse: true`; both name
   `store.path("verify-<ID>.json")`. `MergeContext` gets `ownVerify`.
4. `hooks/protect-files.ts` – a Write/Edit/MultiEdit of `.claude/state/last-verify.json` is blocked: only `verify.ts` writes
   it. The OpenCode plugin calls the same hook, so it needs no change.
5. Tests: `orchestrator-gates-reuse.test.mjs` (the rule), `orchestrator-run-reuse.test.mjs` (a whole run with a forged state),
   `protect-files.test.mjs`, `orchestrator-step.test.mjs` (the `build.md` rule).

### T12 – Fragen-Dokument und Antworten

**Ziel:** Blockierte Stories sammeln ihre Fragen in einem Dokument, und `kataster run answers` macht damit weiter.
**Dateien:** neu `.claude/lib/questions-doc.ts`, `.claude/orchestrator/questions.ts`,
`test/orchestrator-questions.test.mjs`; geändert `.claude/lib/adopt-questions.ts`, `main.ts`, `driver.ts`, `merge.ts`.

**Schritte:**
1. `parseAnswers`, `classifyAnswer`, `talkNote` samt Hilfsfunktionen nach `lib/questions-doc.ts` verschieben und
   re-exportieren. `classifyAnswer` braucht nur `{ options, recommended }`.
2. Store `questions.json`: `{ version: 1, run, questions: [{ id: "Q-001", story, blocking, kind, question, evidence,
   options, recommended, answer, appliedAt }] }`. Für `still-open`, `fix-rounds` und `review-block` ohne eigene Frage
   erzeugt der Code eine: Text ist der offene Fund, Optionen `A` „noch eine Runde, so beheben: <Vorschlag>" (empfohlen)
   und `B` „Fund akzeptieren und notieren". **Bei einem Merge-Blocker gibt es `B` nicht**; die zweite Option ist dort
   „Story zurück in die Planung".
3. Dokument im Format des Adopt-Marathons: Frontmatter `kataster: story-questions`, Überschrift `### Q-001 · domain ·
   story \`ST-003\` · blocks`, Evidence, Recommended, Options, `**Answer:**`. Wörter `ok`, Buchstabe, Freitext, `talk`
   wie dort. Blockierende zuerst. Beim Neuschreiben bleibt Getipptes erhalten.
4. `answers`: Eine Story geht weiter, wenn **alle** ihre blockierenden Fragen beantwortet sind. `talk` gilt als offen.
   Ereignis `answered`. Nicht blockierende Antworten gehen nur nach `OPEN_QUESTIONS.md`.
5. Ist der Integrationsbranch noch offen: gleicher Lauf, `status` wieder `running`, gleicher PR. Ist er gemergt
   (`git merge-base --is-ancestor` gegen `origin/<default>` oder `gh pr view --json state` = `MERGED`): neuer Lauf, die
   Stories starten mit `fresh: true`.
6. Beim Merge schreibt der Orchestrator die Antworten als Zeilen in `OPEN_QUESTIONS.md`.
7. **[Nachtrag, echter Lauf 2026-12-16] Fragen aller Review-Runden.** Der `code-reviewer` fragte in Runde 1 und 2 nach dem
   Format der Buchnummer (`domain`) und gab in Runde 3 ohne Frage frei. Die Review-Datei zeigt nur die letzte Runde, die
   Frage stand danach nur noch in `run.json`. Das Dokument nimmt deshalb die `domain`- und `product`-Fragen **jedes**
   `ReviewRecord` der Story, nicht nur der letzten Runde, auch bei einer gemergten Story (`blocking: false`). Gleicher
   Text (ohne Groß-/Kleinschreibung und doppelte Leerzeichen) vom selben Reviewer steht einmal da; ähnliche Fragen führt
   der Code nicht zusammen. Test: Frage in Runde 1, keine in Runde 2, Story gemergt → die Frage steht im Dokument.

**Akzeptanzkriterien:** `spec`-Blockaden stehen im Dokument mit dem Hinweis auf `/review-stories` und werden durch
`answers` nicht fortgesetzt · dieselbe Antwort zweimal anzuwenden ändert nichts · die Adopt-Tests laufen unverändert.
**Tests:** alle Antwortformen, Teilantworten, offener und gemergter Lauf, Merge-Blocker ohne Akzeptieren-Option.
**Abhängigkeiten:** T11.

**Decided while building.**

- *Paths (E20).* The store is `<run>/questions.json`, written through the store under the lock of `run.json`; the document
  is `.kataster/questions-<run>.md` in the main checkout. Both are written when a story blocks and when the run ends (also
  on a stop). Text after `**Answer:**` survives every rewrite; applied questions are one line each under *Applied*. IDs are
  stable per run: the same story, source and normalised text keeps its ID, and a question that blocks again after it was
  answered is open again under that ID, with *Earlier answer* shown.
- *No question for* `invalid-output`, `step-failed`, `setup`, and `spec` without a builder question: they stand under
  *Blocked without a question*. `answers` never continues them, and never a `spec` block; an answer to a `spec` question is
  recorded in `OPEN_QUESTIONS.md` only.
- *Merge blockers* are read from `mergeBlocker` of the finding, never from text. With one, `B` is "back to planning"
  (`blocked`, `spec`). The same `B` where there is nothing to accept: `fix-rounds` over red checks or a conflict.
- *One more round.* The story goes to `implementing` with `order: { kind: "answers", answers, then }` (`then`: the open
  findings or the red checks); every decision of the story not yet written travels along. `fixRounds` is not reset and
  counts the round. A round the limit stopped over a conflict goes to `merging` instead, because the merge was aborted:
  `extraRound: true` lets that one conflict pass the limit. A `question` block resets `fixRounds` as before (5.2).
- *`OPEN_QUESTIONS.md`* is never written on a story branch. Answers of a story that merges go into `ST-NNN: done`; all
  others into `ST-NNN: answered questions` in the integration worktree. A story that blocks again and never merges has its
  earlier answers in the run's state and document only. A row that is there is not added twice.
- *Merged* means: the integration branch is gone, or has commits of its own and is an ancestor of the default branch
  (`origin/` when there is one), or `gh pr view` says `MERGED` (squash merge). A failing `gh` is an error and nothing is
  applied.
- *New run.* The continued stories, fresh, with the harness, the delivery settings and a raised lane of the old run. The
  old blocked worktree is detached so that its branch can be renamed (nothing in it is deleted). The old `run.json` is
  unchanged; its store gets `appliedAt`, and `answered` is in both logs. A red base takes `appliedAt` back. Accepting a
  finding here cannot merge the old work: the story is built again and only told that the finding is accepted. With nothing
  to continue no run is started, and answers that only a merged branch could hold are reported, not marked applied.
- `answers` refuses while a story of the run is half way (`resume`, T13), takes the driver lock and refuses inside a harness
  session like `run`. It prints one line per question and exits 0 without a run when nothing is applied.
- *Decided by the user* (review of PR #105). Every full prompt names what the user answered about the story, recorded
  answers too: per normalised question text the last one, without the ID. A builder prompt leaves out what its order
  already lists under *Answers*. A new run therefore carries the recorded answers over, and those applied with the same
  call. An accepted finding's ID is kept in `StoryRun.accepted` and is no earlier finding of a later review; a new run does
  not take the field over, its IDs count anew.
- *Answers are joined by question text,* never by ID: a new run counts from `Q-001` again.
- *Budget.* A new run keeps the old run's `budgetUsd` and counts from zero. In the same run `answers` refuses (exit 1),
  before anything is applied, when a story would go on and the budget is used up; `--budget-usd <n>` is the new limit of
  the whole run and is kept in the state of the run that goes on.
- *Blocked in a row* is reset only when a story goes on (`round`, `accept`): answering a non-blocking question after
  `max-failures` starts nothing.
- *Nothing applied* writes the document again, unless it cannot be read as a whole or answers an unknown ID. On a merged
  branch with no story to continue the finished `OPEN_QUESTIONS.md` rows are printed. Option `B` says that after a merged
  pull request the story is built again.

### T13 – Fortsetzen, Abbruch

**Ziel:** Ein Lauf überlebt Absturz, Strg+C und einen abgelaufenen API-Schlüssel ohne Verlust, und eine blockierte Story
lässt sich erneut versuchen.
**Dateien:** geändert `driver.ts`, `main.ts`, `step.ts`, `store.ts`, `machine.ts`, `merge.ts`, `answers.ts`, `finish.ts`; neu
`resume.ts`, `test/orchestrator-resume*.test.mjs`, `test/orchestrator-retry*.test.mjs`, `test/orchestrator-interrupt*.test.mjs`.

**Schritte:**
1. Erstes SIGINT: keine neuen Schritte, laufende dürfen enden. Zweites: `signal` auslösen, Kinder beenden. Beide Male
   `status: "stopped"`, Grund `interrupted`.
2. `resume` je Phase: `implementing` → `order: resume` (bei `gates`, `findings`, `conflict`, `answers` bleibt der
   Auftrag), neue Session, Arbeitsbaum bleibt, wie er ist · `verifying` → Gates neu · `reviewing` → offene Reviewer ·
   `merging` → angefangenen Rebase abbrechen; ist der Story-Branch schon im Integrationsbranch, nur die Buchführung
   nachholen, sonst von vorn.
3. `retry` nach 5.2.
4. **[Addendum, review of T11b, 2026-12-16] Protect the run directory from a builder.** The story worktrees lie outside
   the repository (`../.<repo>-worktrees`), and `protect-files.ts` judges a path relative to the project it runs in – for a
   builder that is the worktree. The run directory in the main checkout (`.claude/state/orchestrator/`: `run.json`, the
   log, the gate logs, `verify-<ID>.json` from T11b) is therefore not protected from a builder, and with `Edit(/**)` it may
   write there; a forged `verify-<ID>.json` would let the merge gate reuse a run that never happened. `protect-files.ts`
   also blocks every Write/Edit/MultiEdit whose **absolute** path contains `/.claude/state/orchestrator/`, whichever project
   the hook runs in; the message names `kataster run` as the only writer. A shell write is out of reach of the hook, as for
   every protected file. Test: from a worktree as the project, an absolute path into another checkout's run directory is
   blocked; a path that only resembles it (`/.claude/state/orchestrator-notes/x`) is not.

**Akzeptanzkriterien:** SIGKILL an jeder Phasengrenze, danach `resume`: gleicher Endzustand wie ohne Abbruch · kein
doppelter Merge, kein doppelter Commit `ST-NNN: done` · `auth` mitten im Lauf → `stopped`, nach `resume` fertig ·
**[Addendum]** a builder cannot edit a file in the main checkout's run directory.
**Tests:** Abbruch nach jedem Schreiben des Stores (der Prozess beendet sich selbst).
**Abhängigkeiten:** T11.

**Decided while building.**

*Ctrl+C.*

- `DriverDeps` has a second signal, `drain`. The first SIGINT or SIGTERM sets it: no new step starts, the step in hand ends,
  its event is applied, and the run stops as `interrupted`; a wait (rate limit, provider down) ends at once, and the finish does not
  start its next part. The second sets `signal`, which ends the children; the third exits with 130.
- The terminal signals the whole process group, so what runs in `spawnSync` dies with the first Ctrl+C. While draining, a
  failed setup, a merge that ends `failed` or `integration-red`, and a red gate other than `verify` are no event: the story
  stays in its phase. A signal reaches its handler only after `spawnSync` has returned, so the driver waits a turn of the
  event loop before it reads `drain`. A base check whose setup Ctrl+C ended is not a red base.
- The `kataster` command starts the orchestrator with `spawn` and ignores SIGINT itself; with `spawnSync` the first Ctrl+C
  ended the command and gave the terminal back while the run went on.

*Children that outlive the driver.*

- Every detached child is written to `.claude/state/orchestrator/children.json` (pid and start time), under a lock, and
  taken out when its group is gone. On Linux the start time is the boot ID and field 22 of `/proc/<pid>/stat`, elsewhere
  `ps -o lstart=` with `LC_ALL=C`: `ps` computes the date from the boot time, which moves with every correction of the
  clock (measured under WSL2: 3 s within 6 s), and the orphaned builder would pass for a stranger and go on. Whoever takes the driver's claim ends what is recorded before anything
  else runs, also when there was no claim left. A pid that runs with another start time, or whose start time cannot be
  compared, is left alone. Windows: nothing is recorded.

*`resume`.*

- `resume [<run>] [--budget-usd <n>]`; without a run the newest one that is not `finished`. Harness, limits and `finish` are
  the run's. It refuses, before anything changes: a finished run, a merged or gone integration branch, a used-up budget
  while a story is under way, and a story whose worktree and branch are both gone.
- `resume` and `retry` also refuse while an `index.lock` lies in the integration worktree or in the worktree of a story
  they take up: a killed git leaves it, every commit would fail and use up the fix rounds. Nothing deletes it.
- The integration worktree is added again when gone, a standing merge is aborted, and what is left over is stashed
  (`--include-untracked`), never reset. A missing story worktree is added again; a `blocked` story's merge is aborted; a
  `done` story's worktree is removed.
- A review step that the run stopped (`result: "stopped: …"`) does not count in `nextRound`: the review after `resume`
  is the same round, not a repeat of the one that asked for the fix. Its record stays, for the cost.
- The machine event `resumed` (working phases; in `planned` it changes nothing): in `implementing`, `build` becomes
  `resume` and the builder session is dropped. Per phase: `planned` removes what a cut-off setup left (refused when it
  holds a commit other than `ST-NNN: start`); `reviewing` stashes what the reviewer left; `merging` aborts a rebase and a
  merge and stashes; `implementing` with findings writes the review files that are still missing.
- `mergeStory` looks first whether the branch is merged already (a merge commit on the first-parent line since
  `baseCommit` whose second parent is the branch tip). Without `ST-NNN: done` after it the trees are compared again, then the
  books are made up; with it only the event `merged` is applied.
- A crash or timeout of a step turns only `build` into `resume`; every other order keeps its detail. A step that crashed
  has no record, so its number is used again and its step file is overwritten.
- `consecutiveBlocked` is written in the same update as the event that blocks or finishes the story.

*`retry`.*

- `retry ST-NNN [--budget-usd <n>]` takes the newest run in which the story is blocked, with the checks of `resume`, and
  refuses while another story of that run is half way. `question` points to `answers`, `spec` to `/review-stories` and a
  new run.
- The builder is asked again for what it still owes (this corrects 5.2, which said `order: resume`): the stalled checks,
  findings or conflict of `fix-rounds`, the open findings of `still-open` and `review-block`, and the order of a builder step
  that failed. Without that, findings that no reviewer looks at again would be merged unfixed. A pending conflict goes to
  `merging`, because the merge was aborted with the block.
- The question the orchestrator asked about the block is closed: answer `kataster run retry`.

*`protect-files`.*

- The run directory is judged by the absolute path. OpenCode's `patch` tool names its files in the patch text, so the plugin
  had asked the hook about none of them; it now asks about each. An accepted ADR cannot be judged from a path, so a `patch`
  of one passes as before.

### T13b – Usage limit, rate limit, cost

**Built in a shortened form (2026-12-17).**

**Goal:** a run waits out a usage limit, goes on properly after a rate limit and counts cost the harness does not name.

1. **Usage limit.** `limits.usageLimitWaitMinutes` (number ≥ 0, default 330, 0 = never). A `run.json` without it gets the
   default when read. It applies to a `rate-limit` whose `retryAfterMs` is longer than what is left of
   `rateLimitWaitMinutes`; `unavailable` is as before. The wait does not count against `rateLimitWaitMinutes`, is no
   attempt and runs against the clock in slices of at most 60 s; the first Ctrl+C ends it. Too long, 0, or a limit that
   is back right after the wait with no successful call in between: stop with `harness-unavailable`, the detail names the
   reset time and `kataster run resume`. A terminal line, a `usage-limit` entry in `log.jsonl`, the time in `run status`,
   `waitedMs` in the `StepRecord`.
2. **After a `rate-limit`.** With `reply.session`: a new session with the full prompt, `build` becomes `resume`, other
   orders stay, a review begins again. Without: the same prompt. `unavailable` keeps the same session.
3. **Budget: the price only.** Where the harness reports no cost, or 0 for tokens it used, `runStep` computes it per
   reply with `resolvePrice` and `costOf` (`lib/metrics.ts`) for the step's configured model; without a price the value
   stays. With `budgetUsd` set, the checks warn about OpenCode steps without a price. The budget is still checked only
   before a new story; no new flag.

**Left out:** checking the budget before every step, `budgetTokens` changes.
**Depends on:** T13.

### T14 – Metrics and run export

**Built in a simpler form than first planned (2026-12-17).**

**Goal:** time and tokens per step are on the story without the model's doing anything.

1. **No markers, no `collectPass`, no transcripts.** `orchestrator/metrics.ts` builds the `Entry` rows from `story.steps`:
   only model steps, key `<run>|<n>`, phase `implementierung` (`implement` in round 0), `fixes` (later rounds) or
   `review-<agent>`. Harness `claude` is `claude-code`; provider and model are split as `priceOfChoice` does (`splitModel`).
   `agentMs` is `ms` without `waitedMs`, `userWaitMs` is 0, `harnessCostUsd` is `usage.costUsd`.
2. **`MetricsFile.steps`** (`RunStep`: a `StepRecord` plus the run's name; the gates and the merge too), no doubles by
   `run|n`. Reading and writing keep the field, whoever rewrites the file; files without it stay valid. `lib/` imports
   nothing from `orchestrator/`.
3. The story's reviews go in through `appendReview`, the verdict from `verdictWords`.
4. Written only in `books()` (`merge.ts`), in the commit `ST-NNN: done` on the integration branch – no commit on the story
   branch. The merge step is in it with the time up to there. An ignored file (`commitMetrics: false`) goes into the main
   checkout like the flaky log. Making up the books after a cut writes nothing twice.
5. **Report.** A story's report has a table of its steps. The overview has, over all stories with steps, cost, tokens and
   time per kind (build, fix, `code-reviewer`, `acceptance-tester`, gates, merge) with the share of cost and of time in
   percent, the share of stories without a fix round (`withoutFixRound`, shared with the summary) and the wait on its own
   line. An entry without a model counts its `harnessCostUsd` as cost.
6. **`kataster run export <run> --out <dir>`** calls `export-run.ts` once per session (`--harness`, `--repo`) – a builder's
   session over several rounds is one file – and writes `index.json` with story, step, round and file of every model
   step. A session that is not found is a warning and stands in the index without a file. Format, redaction and check are
   the export's. Inside a harness session the command refuses, like `run`. A relative `--out` belongs to the directory the
   command was called in (`KATASTER_CALLER_CWD`, set by `src/cli.mjs`).

**Left out:** a warning when the tokens of an entry and its step differ (they come from the same record); a commit on the
story branch.
**Depends on:** T09.

### T15 – `touches` in story and skills

**Built (2026-12-17).**

**Goal:** stories name the paths they are expected to change.

1. Field `touches`: a list of unique strings, a path or glob relative to the repository, e.g. `src/orders/**`
   (`story.schema.json`, `story-template.md`, `user-stories/SKILL.md`; `backlog.ts` keeps unknown keys, nothing to add).
2. Linter (`touchesProblems` in `lib/discovery.ts`): `error` for an absolute path, `..`, a backslash or an empty entry, and
   for a value that is not a list of strings; `warning` – only for `draft`, `review` and `ready-for-human-review` – when the
   field is missing or the directory in front of the first wildcard does not exist (for a concrete path that does not
   exist: the directory it goes into – a new file in an existing module is the usual case). `ready`, `in-progress` and
   `done` get no new warning.
3. `feature/SKILL.md` (section 5): one sentence – find them with `characterize.ts --story` and the repo map, a module folder
   rather than single files.
4. `touches` is planning, not a specification: no review holds a story to it.

**Depends on:** –.

### T16 – Parallel stories

**Built (2026-12-17).**

**Goal:** up to four stories without overlap run at the same time; they are merged one after the other.
**Files:** new `orchestrator/scheduler.ts` (pure), `orchestrator/mutex.ts`, `test/orchestrator-scheduler.test.mjs`,
`test/orchestrator-parallel*.test.mjs`, `test/orchestrator-worktree-async.test.mjs`, `test/fixtures/orchestrator/parallel.mjs`;
changed `driver.ts`, `step.ts`, `worktree.ts`, `machine.ts`, `decide.ts`, `rehearsal.ts`, `main.ts`.

1. **Keys.** `conflictKeys`: the aggregate (`AGG-…`) if set, plus every `touches` entry. No `touches` (missing or `[]`) or
   `type: tech-task`: `["*"]`. `newStory` stores them in `StoryRun.conflictKeys` when the story enters the run.
2. **`overlaps`.** `*` meets everything, the same aggregate meets itself, an aggregate and a path never meet. Two paths or
   globs meet when the fixed part in front of the first wildcard (`*?[{`), cut back to a `/`, of one begins like the other's,
   compared at a `/`; an empty one meets everything. *Deviation from the first plan:* the second clause "or an existing file
   satisfies both (`matchesAny`)" is left out – a file that satisfies both patterns starts with both fixed parts, so the
   prefix rule already holds for it and the file list would add nothing.
3. **`pickNext`** (one place; `nextEntry` is it with nothing running and stays for callers that run nothing; the rehearsal
   uses `pickNext`). Candidates: the stories of the run that are `planned` again (after `answers` or `retry`), then the
   entries nobody has taken, without an open dependency or a `(human)` item, named in `--stories` if set. The first that
   overlaps with no running story starts; at most `run.parallel` run. A story with `*` waits until nothing runs; later ones may
   pass it, `parallel` times at most, then nothing starts in front of it (the counter lives in the driver's memory – a restart
   begins at 0). A story holds its keys from `started` (the driver's runner, setup included) to `done` or `blocked`.
4. **Runners.** One runner (`runStory`) per story, `startMore` fills the run: first the stories a `resume` found under way, each
   with its stored slot, then what `pickNext` chooses. `stopReason` keeps only *new* stories from starting – while any runs,
   the loop waits for the next to end and chooses again; the reason counts when nothing runs. A halt (`setHalt`, first wins)
   lets every runner end its step and start none; waits of steps (rate limit, lock, usage limit) end with it, calls to the model
   do not. A runner that throws halts the run; the others are waited for, then `adapter.close()`, then the error goes on.
5. **Slots.** The lowest free one of `0 … parallel-1`, given when the runner starts, kept in the story until `done`.
6. **Locks** (`Mutex`, in the process): the merge always, the gates when `gates.exclusive`, in that order. After the wait halt
   and abort are checked again and the story is read anew; the wait is no part of a step's time. The backlog is probed without
   a lock; a probe that fails while a merge is under way is made again after it.
7. **Setup.** `prepareWorktreeAsync` (an asynchronous `spawn`, same shell, directory, environment, timeout and message) sets a
   story up. The blocking `prepareWorktree` stays for the integration worktree, `resume` and `answers`, where nothing else runs.
8. **Usage limit.** One reset time for the run (`UsageGate`): no model step and no story starts before it; gates and merges go
   on; one line in the terminal per reset time. Short rate limits stay with each step.
9. **`touches` compared.** After a finished implement step the files changed against the integration branch are compared with
   `touches` (`touchDeviations`): a note on the story, which the summary lists under *Other notes*. Backlog, repo map, reviews,
   metrics and the story's own file do not count; no `touches`, no comparison. It stops nothing – also with `--parallel 1`.
10. **`--parallel n`** (1 to 4) over `orchestrator.maxParallel`; the value is `run.parallel`. Default 1: everything behaves as before.

**Tests:** table for `overlaps` · 200 random backlogs with a fixed seed (never overlapping, every story starts, a `*` story is
passed at most `parallel` times) · runs with a harness whose calls the test lets end: overlapping stories run one after the
other, `touches: []` runs alone, two stories that end together are merged one after the other (the second after a rebase, with a
gate run of its own, gates never two at a time), one runner halts and `resume` loses neither, Ctrl+C with three builders under
way and `resume`, a runner that throws, a usage limit at one of four runners · the setup of two stories at the same time.
**Depends on:** T13b, T15.

### T16b – One name: `kataster staffellauf`

**Built (2026-12-17).**

**Goal:** the unattended run has one name, *Staffellauf* (German for relay race: every story hands the baton to the next). It replaces
`kataster run` now and the name *marathon* for building stories with T18.

1. **Command.** `kataster staffellauf …` takes everything `kataster run …` takes (`--dry-run`, `status`, `answers`, `resume`, `retry`,
   `export`, …). `kataster run` stays as an alias with the same behaviour and exit codes, without a warning: it shipped in 0.15.0.
2. **Texts.** Usage, terminal output, summary, questions document, pull request, hook messages, agents, skills, `README.md`, `guide/`,
   `templates/` and `AGENTS.md` name only the new command; the README mentions the alias once. Older changelog entries and
   finished tasks in the plans stay as they are.
3. **Branch.** A new run works on `staffellauf/<date>` (`runName` has a `prefix`). `finish.ts` pushes that and `marathon/`, so a run
   started before the upgrade can be resumed and finished.
4. **Not renamed:** `.claude/orchestrator/`, `.claude/state/orchestrator/`, the key `orchestrator` in `project.json`, the export format
   `kataster.run`, `kataster export-run`, and `/adopt --marathon`, which drafts slices and builds no story.
5. **`/marathon`** keeps its name until T18 points it to `kataster staffellauf`; it is not renamed, because it is to be retired.

**Acceptance criteria:** both commands give the same output and exit code for `--dry-run`, `status` and wrong use · a new run creates
`staffellauf/<date>` and pushes only that · a stored run on `marathon/<date>` resumes and finishes · a search for `kataster run` in the
payload, `README.md` and `guide/` finds only the note on the alias.
**Depends on:** T16 and the pull request for protected changes (#111), which touches the same files. Before T18 and the next release.

### T17 – Messung

**Ziel:** Belegen, dass der Orchestrator mindestens so gut baut und prüft wie der heutige Marathon.
**Dateien:** neu `docs/analysis/orchestrator-messung.md` und `docs/analysis/orchestrator-messung/`.

**Schritte:**
1. **Reviews:** die 14 ersten Durchgänge und 6 Delta-Fälle aus `docs/analysis/reviews-kontrolllauf.md` mit den
   JSON-Reviews, dazu ein Kontrolllauf mit den Agents von `main`. Vergleich Fund für Fund, Merge-Blocker getrennt. Das
   Quell-Repo wird nur als Kopie benutzt.
2. **Läufe:** in einer Kopie von `kataster-marathon-test` dieselben Stories mit `/marathon`, mit `kataster run` seriell und
   mit `--parallel 3`. Zeit, Tokens, Kosten, Fix-Runden, Blockaden, Konflikte.
   **[Nachtrag]** Dazu aus T14 der Anteil der Reviews, der Anteil fürs Bauen und der Anteil der Stories ohne Fix-Runde. Zum
   Einordnen die Zahlen des Erfahrungsberichts mit `/marathon`: 54 % der Kosten je Story zwischen den Phasen, 15 % Bauen,
   57 % der Stories im ersten Durchgang fertig. Andere Stories, anderes Projekt – ein Anhaltspunkt, keine Schwelle.
   **[Nachtrag, #75] Hypothese:** Der Topf zwischen den Phasen ist vor allem die steuernde Hauptsitzung. `kataster run` hat keine,
   also sinken die **gesamten Kosten je Story** gegenüber `/marathon`. Gemessen wird diese Summe, nicht der Topf: Der ist bei
   `kataster run` von selbst leer, und die Kosten könnten in die Schritte gewandert sein, weil jeder seinen Kontext neu aufbaut. Der
   Bericht sagt, ob die Hypothese hält. Dazu je blockierter Story ein Satz, ob die Frage beim Lesen der Stories vor dem Lauf zu
   erkennen gewesen wäre (für D1 in `docs/plans/issue-feedback.md`).
3. Auswerten, ob Batches (E19) und das Fortsetzen der Builder-Session lohnen.
   **[Nachtrag]** Die 6 Delta-Fälle zusätzlich einmal nur mit dem Fix-Diff statt des ganzen Diffs (T09, Schritt 6). Nur wenn
   dabei kein Merge-Blocker fehlt, den der Lauf mit ganzem Diff findet, kommt das Weglassen als eigener Task infrage.
4. Vor dem Start nennt der Ausführende Umfang und Modelle; **Michi gibt die Kosten frei**.

**Akzeptanzkriterien (Schwelle für T18):** Kein Merge-Blocker, den der Kontrolllauf findet, fehlt bei den JSON-Reviews ·
jeder Lauf endet ohne Eingriff · kein Merge mit rotem Gate. Wird sie verfehlt, bleibt `/marathon` Standard und der
Bericht nennt die Ursache.
**Tests:** keine neuen.
**Abhängigkeiten:** T10, T12, T14, T16.

### T18 – Migration von `/marathon` und Doku

**Gebaut (2026-12-17).**

**[Nachtrag]** Seit T16b heißt der Befehl `kataster staffellauf`; wo hier `kataster run` steht, ist er gemeint.

**Ziel:** `kataster run` ist der empfohlene unbeaufsichtigte Weg und vollständig dokumentiert.
**Dateien:** geändert `marathon/SKILL.md`, `.opencode/commands/marathon.md`, `README.md`, `guide/concepts.md`,
`AGENTS.md`, `templates/` (AGENTS-Block), `CHANGELOG.md`, `src/detect.mjs` (`buildProfile`: Block `orchestrator` mit
`harness` und `maxParallel`).

**Schritte:**
1. `/marathon` nennt zuerst `kataster run` und läuft weiter wie bisher. **Es startet den Befehl nicht selbst** (E5).
2. README: Einrichtung, Rechte je Harness, Konfiguration, Fragen beantworten, Fehlerbilder. Guide: das Zustandsdiagramm.
3. `AGENTS.md`: ein Absatz „Orchestrator" mit E1, E5, E9, E12, E14 und den Coderegeln aus Abschnitt 3.
4. ~~`maxParallel` im Default auf 3, wenn T17 das trägt.~~ **Entfällt** (entschieden 2026-12-17): `maxParallel` bleibt 1.

**Akzeptanzkriterien:** Ein `upgrade` ändert an einem bestehenden Projekt ohne den Block nichts am Verhalten von
`/implement`, `/marathon` und `/adopt` · `install.test.mjs` prüft, dass `ALLOW` nichts unter `orchestrator/` nennt.
**Tests:** Installation, Upgrade von 0.14.0, `doctor`.
**Abhängigkeiten:** T16b. T17 blockiert T18 nicht mehr (entschieden 2026-12-17); `/marathon` bleibt, wird nicht abgekündigt.

### T19 – Findings from the first real runs

**Goal:** shorter summaries, more stories side by side, nothing found by a run gets lost.
1. Tests are neither a deviation from `touches` nor a conflict key (`isTestPath`); the linter warns about a test entry.
2. One note per story for what was changed outside `touches`, in a section of its own.
3. A later pass reports only what is new; reviewers are told what the story already reported.
4. Findings of earlier runs reach the story they are about (`earlierFindings`).
5. `--max-stories` for `answers`, `resume` and `retry`.

### T21 – The metrics report: trend, and the cost on another model

**Goal:** the report answers two questions of the field report (idea 5): do stories get more expensive, and why – and
what would the same work cost on another model. Independent of the orchestrator; it stands here because the list of tasks does.
1. `report --as-model <model|provider/model>`: every entry's tokens at that model's prices (`resolvePrice`; a name
   without a price is refused). A column in the stories table and a section with the parts and the total.
2. A section *Trend*: the stories in the order they were started, in at most eight groups of at least three – cost,
   tokens, requests per story, tokens per request, tracked files of the repository at the end of the group.
3. An unassigned entry's range starts at 1970 for a session's first finalisation: `--since` and the order take its end,
   and a pot whose start is unknown shows `–`.

### T22 – ADR hygiene

**Goal:** a read-only query names what there is to tidy in the decision log, and the `architect` skill says how to turn
that into proposals (idea 11). Nothing of it is a gate; independent of the orchestrator, like T21.
1. `q adr hygiene`: undecided (`proposed`), changed in place (an accepted ADR with a dated section), broken
   replacements, same topic (candidates from mentions and shared title words).
2. `architect/HYGIENE.md`: sort each group, merge or supersede; the user decides each proposal and alone accepts.

---

## 7. Migrationspfad

| Bestand | Was passiert |
|---|---|
| `/implement` (Einzel-Story, manuell) | Unverändert. Der Orchestrator benutzt nur dessen Skripte; `verify.ts` ändert sich ohne `--json` nicht |
| `story-worker`, `WORKER.md`, `worker.ts` | Unverändert, solange `/marathon` besteht |
| `/marathon` | Bleibt bis T18 Standard, danach eine Minor-Version als Alternative. Entfernen (über `OBSOLETE`, samt `lease.ts` und `marathon-guard.ts`-Anteil) ist ein eigener späterer Schritt mit eigener Entscheidung |
| `/adopt --marathon` | Nicht betroffen; nur die Antwort-Funktionen ziehen in eine gemeinsame Datei |
| Story-Dateien | Kein Umbau. `touches` ist optional; ohne das Feld läuft eine Story nur allein |
| Laufender Marathon beim Upgrade | Zuerst beenden. `kataster run` verweigert den Start, solange einer offen ist, und umgekehrt |
| `project.json` | Ohne Block `orchestrator` gelten die Defaults |
| Rechte | `upgrade` fügt **keine** Regeln hinzu. Der Builder braucht weniger als ein Marathon: Dateien bearbeiten, `git add`, `git commit`, Testbefehle. Merge, Push und PR macht der Orchestrator |
| Review-Dateien | Gleiche Namen, gleiche Form; Leser von `docs/reviews/` merken keinen Unterschied |

Manuell und automatisch zugleich geht: Der Orchestrator fasst den Haupt-Checkout nicht an. Dieselbe Story manuell zu
bauen, während ein Lauf sie hält, verhindert Git, weil ihr Branch in einem Worktree ausgecheckt ist.

---

## 8. Risiken

| Risiko | Wie der Plan es abfängt |
|---|---|
| **JSON-Reviews finden weniger.** Ein geänderter Review-Prompt hat schon einmal Merge-Blocker gekostet (verworfener Branch `reviews-optimierung`) | Agent-Texte bleiben bis auf den Anhang unverändert; Messung mit Kontrolllauf vor dem Umstieg (T17); `/marathon` bleibt so lange Standard |
| **Das LLM verändert seine Gates** | Gate `protected-paths` läuft zuerst und mit Code aus dem Haupt-Checkout |
| **Das LLM schwächt Tests ab, damit es grün wird** | Kein Gate erkennt das sicher. Titel, Story-Text und Belege sind geprüft, den Inhalt prüft der `acceptance-tester`. In der schnellen Spur bleibt das Restrisiko beim PR |
| **Frontmatter-Hooks laufen headless nicht** | Nachprüfen statt verhindern (E14) |
| **OpenCode ändert seine Server-API** | Nur Endpunkte ohne `experimental`, alles in einer Datei, Mindestversion in `preflight`, Test-Server als Vertrag. OpenCode nennt die API in der Beschreibung selbst noch „experimental" |
| **OpenCode-Modelle halten das Schema nicht ein** | Schema im Prompt, tolerantes Auslesen, ein Retry, dann `blocked`. Schwache Modelle fallen so früh auf |
| **Fehlende Rechte: Der Schritt läuft, kann aber nichts** | `preflight` prüft Vertrauen und Regeln; `denials` stehen in der Zusammenfassung |
| **[Nachtrag] Eine rote Basis oder ein Nutzungslimit kostet die Nacht** | Prüfung der Basis vor der ersten Story (T08b); Warten bis zur Reset-Zeit (T13b). Ein ausgeschalteter Rechner bleibt ein Fall für `resume` |
| **Ein Anbieterausfall blockiert den ganzen Backlog** | `auth` und `rate-limit` stoppen den Lauf, nicht die Story. Der abgelaufene OpenCode-Schlüssel auf diesem Rechner war genau dieser Fall |
| **Parallele Tests stören sich** (Ports, Datenbank) | Gates laufen nacheinander (`gates.exclusive`), `KATASTER_SLOT` für eigene Ports. Testläufe **während** des Bauens sind nicht getrennt; Projekte mit fester Testdatenbank bleiben bei `maxParallel: 1` |
| **Falsche `touches`** | Nur eine Planungshilfe: Rebase, Gates und Konfliktrunde fangen den Rest; Abweichungen werden gemeldet |
| **Parallele Stories passen textlich, aber nicht inhaltlich zusammen** | Gates laufen nach dem Rebase auf genau dem Stand, der gemergt wird |
| **Absturz mitten in Git** | Jede Phase ist wiederholbar, Merge wird am Commit-Graph erkannt (T13) |
| **Der Orchestrator umgeht ein `deny`** | Nicht vorab erlaubt, Start in Harness-Sessions verweigert, nie `--force`, nie Push auf den Default-Branch, kein Löschen von Branches |
| **Zwei Wege zum selben Ziel veralten auseinander** | Paritätstest für die Review-Regel, wortgleiche Bauregeln per Test, befristete Parallelzeit |
| **Mehr Startkontext ohne Batches** | Messpunkt in T17 |

---

## 9. Offene Fragen an Michi

Ohne Antwort gilt die Empfehlung; kein Task wartet darauf, außer der Kostenfreigabe in T17.

1. **Soll der Lauf am Ende selbst pushen und den PR öffnen?** Empfehlung: **ja**, wie beim Marathon heute. `--no-push`
   und `finish.push: false` schalten es ab.
2. **Reicht für `chore`/`task` eine Begründung, wenn ein Checklistenpunkt nicht testbar ist?** Empfehlung: **ja**, mit
   Auflistung im PR. Die strenge Variante würde für jeden Punkt einen Test erzwingen, auch für „Doku angepasst".
3. **Welches OpenCode-Modell baut und welches prüft in den echten Läufen (T08, T17)?** Das Repo legt keines fest, und die
   Messungen zu Reviews stammen von Claude-Modellen. Empfehlung: **beim Bauen frei wählen, beim Review das stärkste
   verfügbare**. Davor muss der OpenCode-Schlüssel (`opencode-go`) erneuert werden.
4. **Soll `/marathon` nach einer Übergangszeit entfallen?** Empfehlung: **ja, frühestens eine Minor-Version nach T18**,
   wenn `kataster run` in echten Projekten gelaufen ist.

---

## Anhang: Was geprüft ist und was nicht

**Gemessen** (kleine Testaufrufe außerhalb des Repos, 2026-12-15): die Felder des Claude-Ergebnisses, `--json-schema`,
`--resume`, Vertrauen im Worktree, Hooks; bei OpenCode Serverstart, Anmeldung, Session mit einem `subagent`-Agent,
Antwort, Rechte-Nachfrage mit Ablehnung, `deny` für `question`/`subagent` beim Anlegen (beide Werkzeuge fehlen dann),
Umgebungsvariablen je Session, Fertig-Erkennung über `busy`/`idle`, Abbruch (`outcome: "interrupted"`), 404 bei
unbekannter Session und das Fehlerbild bei abgelaufenem Schlüssel. Die Typen aus Abschnitt 4 sind mit `tsc --strict`
geprüft. Beide Schemas nimmt Claude Code an, und `lib/json-schema.ts` versteht sie.

**[Nachtrag] Gemessen mit Claude Code 2.1.348 im Abo (zwei Aufrufe mit Haiku, 2026-12-15):** `claude -p --output-format
stream-json --verbose` liefert schon bei einem erlaubten Aufruf eine Zeile `type: "rate_limit_event"` mit `rate_limit_info`:
`status: "allowed"`, `resetsAt` in Unix-Sekunden, `rateLimitType: "five_hour"`. Die letzte Zeile ist `type: "result"` mit
`api_error_status`, `usage`, `modelUsage`, `total_cost_usd`, `permission_denials`; mit `--json-schema` steht dort auch
`structured_output`. Das Verhalten von `flaky.jsonl` (T08b, Schritt 2) ist in einem Wegwerf-Repo nachgestellt.

**[Nachtrag] Gemessen oder entschieden am 2026-12-16 mit Claude Code 2.1.348** (aus dem Auftrag zu T10 übernommen, im PR nicht erneut gemessen): ein Agent mit `tools:`-Liste liefert mit `--json-schema` nur dann
`structured_output`, wenn `StructuredOutput` in der Liste steht, einer ohne Liste liefert es · `--max-budget-usd` zählt den
einzelnen Aufruf, auch nach `--resume`; `error_max_budget_usd` hat `is_error: true` und `usage` aus lauter Nullen, die Zahlen stehen in
`model_usage_since_last_result` · `model_usage_since_last_result` (mit `costUSD` je Modell) gilt je Aufruf, `total_cost_usd` und
`modelUsage` sind nach `--resume` kumuliert · unbekannter Agent: Exit 1, kein Ergebnis auf stdout, der Grund auf stderr · unbekannte
Session bei `--resume`: `startup_failure_reason: "resume_target_not_found"` und ein `errors`-Eintrag „No conversation found with
session ID …" · unbekanntes Modell: `subtype: "success"`, `is_error: true`, `api_error_status: 404` · nach SIGTERM kommt keine
Ergebniszeile · `rate_limit_info.status` ist `allowed`, `allowed_warning` oder `rejected` · ohne `--strict-mcp-config` lädt ein
Schritt die MCP-Konnektoren des Nutzers.

**[Nachtrag] Gemessen am 2026-12-16 mit Claude Code 2.1.348 (Korrekturen zu T10):** Mit `--permission-mode dontAsk` und ohne Edit-Regel wird
jedes Schreiben verweigert (`Write` und `Edit`); mit `Edit(/**)` in `.claude/settings.json` gehen beide, auch in einem Worktree,
eine eigene `Write`-Regel ist nicht nötig; mit `acceptEdits` geht das Schreiben ohne Regel · Vertrauen: es zählt nur der Eintrag des
Git-Hauptordners (`git rev-parse --show-toplevel`); ein vertrauter Ordner über dem Repo zählt nicht, bei einem Projekt in einem
Unterordner zählt der Eintrag des Hauptordners, der des Unterordners nicht, und ein Worktree eines vertrauten Repos ist vertraut ·
`claude --max-budget-usd 0` endet mit Exit 1 ohne Ergebniszeile („must be a number greater than 0") · zusammengesetzte Befehle
(`git add -A && git commit …`, eine Pipe nach dem Testbefehl) laufen in `dontAsk` mit den einfachen Allow-Regeln der Teilbefehle ·
der Adapter lief am 2026-12-16 mit dem echten Claude Code 2.1.348 und Haiku (strukturierte Antwort, `--resume`, unbekannte
Session, Kosten je Aufruf). Der erste ganze Lauf mit Claude Code lief am 2026-12-16
(2026-12-16-7): eine Story der Spur `fast` und eine der Spur `full` mit beiden Reviewern, beide `done`, keine Fix-Runde, gut 4 Minuten,
1,18 $ Listenpreis. Nicht vorgekommen und weiter ungemessen: eine Fix-Runde, ein Re-Review und das Nutzungslimit mit dem echten
Claude Code. Nachgestellt (kein Messwert des Programms): `chunk.toString("utf8")`
je Chunk macht aus „Grüße" „Gr��ße", wenn ein Zeichen zwischen zwei Chunks liegt.

**[Nachtrag] Gemessen am 2026-12-16 für T11 (Wegwerf-Repo außerhalb des Projekts, Git 2.x, bei der Umsetzung erneut nachgestellt):**
(A1) Ein Rebase hält am ersten Commit an, der kollidiert, und nennt dort weniger Dateien (`f.txt`) als der Merge des ganzen Branches
(`f.txt`, `g.txt`) – die Dateien für `merge-conflict` kommen darum aus dem Merge. (A2) Nimmt der Branch eine Änderung selbst zurück,
scheitert nur der Rebase; `git merge --no-commit --no-ff` läuft sauber und `git commit --no-edit` schließt ihn ab. (A3) Nach einem
Merge-Commit auf dem Branch legt `git rebase` die gelöste Auflösung erneut vor (`git rev-list --merges` zählt 1); `git merge --no-edit`
geht. (A6) Löst man alle Dateien auf die eigene Seite, ist `git status --porcelain` leer, `MERGE_HEAD` bleibt; `git commit -- <Datei>` scheitert
mit „cannot do a partial commit during a merge". Nicht gemessen: ein echter Builder in einer Konfliktrunde, ein echtes Remote mit
Pre-Push-Hook des Projekts, das echte `gh` (der Fake im Test kennt nur `pr list|create|edit`).

**Nur dokumentiert oder angenommen, nicht ausprobiert:** die Claude-Fehlerart `error_max_structured_output_retries` · die Codes
403, 429 und 529 · **[Nachtrag]** `rate_limit_info` mit `status: "rejected"` bei
erreichtem Limit, und ob es das Ereignis auch mit API-Schlüssel statt Abo gibt · ob das Kataster-Plugin im Worktree lädt · mit OpenCode ein
ganzer Implement-Schritt headless (mit Claude Code ist er gemessen, siehe Nachtrag). T06, T08 und T10 prüfen das von Hand; weicht etwas ab, wird nur der jeweilige Adapter
angepasst.
