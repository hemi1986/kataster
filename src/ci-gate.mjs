/**
 * `doctor`'s check that CI runs the gate: the commands `verify.ts` runs locally (`commands.lint`, `typecheck`, `test`
 * of the profile) should be run by the project's CI too. A text search, not a reading of the pipeline – a command a
 * script runs is not seen – so a finding is only ever a warning.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const GATE = ["lint", "typecheck", "test"];
const WORKFLOW_DIRS = [".github/workflows", ".forgejo/workflows", ".gitea/workflows"];
const CI_FILES = [".gitlab-ci.yml", ".circleci/config.yml", "azure-pipelines.yml", "bitbucket-pipelines.yml", "Jenkinsfile"];
/** CI that runs the whole gate. */
const VERIFY = "implement/scripts/verify.ts";

/** One space for every run of whitespace, and `npm run x` as `npm x` – the same script, written either way. */
const normalize = (text) => text.replace(/\s+/g, " ").replace(/\b(npm|pnpm|yarn|bun) run /g, "$1 ").trim();

/** Whether the command stands in the text on its own – not inside a longer word (`pnpm test`) or script name (`npm test:e2e`). */
function runs(text, command) {
  for (let at = text.indexOf(command); at !== -1; at = text.indexOf(command, at + 1)) {
    const before = text[at - 1] ?? " ";
    const after = text[at + command.length] ?? " ";
    if (!/\w/.test(before) && !/[\w:-]/.test(after)) return true;
  }
  return false;
}

const gate = (commands) => GATE.filter((key) => typeof commands?.[key] === "string" && commands[key].trim());

/** The keys of the gate whose command stands in none of the CI texts; none when one of them runs `verify.ts`. */
export function missingInCi(commands, texts) {
  if (texts.some((text) => text.includes(VERIFY))) return [];
  const searched = texts.map(normalize);
  return gate(commands).filter((key) => !searched.some((text) => runs(text, normalize(commands[key]))));
}

/** The project's CI files and their content. What cannot be read is no CI file. */
function ciFiles(root) {
  const workflows = WORKFLOW_DIRS.flatMap((dir) => {
    try {
      return readdirSync(join(root, dir))
        .filter((name) => /\.ya?ml$/.test(name))
        .sort()
        .map((name) => `${dir}/${name}`);
    } catch {
      return [];
    }
  });
  return [...workflows, ...CI_FILES].flatMap((file) => {
    try {
      return [{ file, text: readFileSync(join(root, file), "utf8") }];
    } catch {
      return [];
    }
  });
}

/** Null without a CI file or a command of the gate, else whether CI runs the gate and what `doctor` says about it. */
export function ciGateFindings(root, profile) {
  const commands = profile?.commands;
  const keys = gate(commands);
  const files = ciFiles(root);
  if (!keys.length || !files.length) return null;

  const missing = missingInCi(commands, files.map((f) => f.text));
  if (missing.length) {
    const list = missing.map((key) => `\`${commands[key]}\` (commands.${key})`).join(", ");
    return {
      ok: false,
      detail: `${list} not found in ${files.map((f) => f.file).join(", ")} – CI and the local verify can disagree – add it to CI, or ignore this when a script CI calls runs it`,
    };
  }
  const whole = files.filter((f) => f.text.includes(VERIFY));
  if (whole.length) return { ok: true, detail: whole.map((f) => `${f.file} runs verify.ts`).join("; ") };
  const detail = files.flatMap((f) => {
    const runs = keys.filter((key) => !missingInCi({ [key]: commands[key] }, [f.text]).length);
    return runs.length ? [`${f.file}: ${runs.join(", ")}`] : [];
  });
  return { ok: true, detail: detail.join("; ") };
}
