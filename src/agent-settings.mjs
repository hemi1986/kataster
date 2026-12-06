/**
 * Per-project `model` / `effort` of the shipped Claude Code agents.
 *
 * `.claude/project.json` may carry
 *
 *   "agents": { "story-worker": { "model": "opus", "effort": "xhigh" } }
 *
 * The installer writes these two values into the agent file's frontmatter when it copies the file, and the manifest
 * keeps the hash of the file as written – so a project changes them without editing an installed file, and an
 * upgrade neither reports a conflict nor loses the choice. Nothing else of an agent can be set this way.
 * OpenCode agents are not touched: a model there needs a provider prefix (see README, "Models and effort").
 */

export const MODEL_ALIASES = ["sonnet", "opus", "haiku", "fable", "inherit"];
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
export const AGENT_KEYS = ["model", "effort"];

/** An alias, or a full model ID / name as `--model` takes it: one token, nothing that could break a frontmatter line. */
const MODEL_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]*$/;

/**
 * What is wrong with an `agents` block. `known` is the list of shipped agent names.
 * Returns `{ agent, key, message }` entries; an agent that is not shipped has `key: null`.
 */
export function agentSettingProblems(agents, known) {
  if (agents === undefined) return [];
  if (agents === null || typeof agents !== "object" || Array.isArray(agents)) {
    return [{ agent: null, key: null, message: "agents must be an object of agent name → { model, effort }" }];
  }
  const problems = [];
  for (const [agent, settings] of Object.entries(agents)) {
    if (!known.includes(agent)) {
      problems.push({ agent, key: null, message: `no shipped agent named ${JSON.stringify(agent)} (${known.join(", ")})` });
      continue;
    }
    if (settings === null || typeof settings !== "object" || Array.isArray(settings)) {
      problems.push({ agent, key: null, message: "must be an object with model and/or effort" });
      continue;
    }
    for (const [key, value] of Object.entries(settings)) {
      if (!AGENT_KEYS.includes(key)) {
        problems.push({ agent, key, message: `${key} cannot be set here – only ${AGENT_KEYS.join(" and ")}` });
      } else if (key === "model" && !(typeof value === "string" && MODEL_TOKEN.test(value))) {
        problems.push({ agent, key, message: `model ${JSON.stringify(value)} is not an alias (${MODEL_ALIASES.join(", ")}) or a model ID` });
      } else if (key === "effort" && !EFFORT_LEVELS.includes(value)) {
        problems.push({ agent, key, message: `effort ${JSON.stringify(value)} is not one of ${EFFORT_LEVELS.join(", ")}` });
      }
    }
  }
  return problems;
}

/** The valid `model` / `effort` of one agent; an invalid value is left out, so the shipped one stays. */
export function validSettings(settings, agent, known) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return {};
  const bad = new Set(agentSettingProblems({ [agent]: settings }, known).map((p) => p.key));
  const out = {};
  for (const key of AGENT_KEYS) if (key in settings && !bad.has(key)) out[key] = settings[key];
  return out;
}

const FRONTMATTER = /^---\n([\s\S]*?)\n---(?=\n|$)/;

/** The top-level frontmatter value of `key`, or undefined. */
export function frontmatterValue(text, key) {
  const match = FRONTMATTER.exec(text);
  if (!match) return undefined;
  const line = match[1].split("\n").find((l) => l.startsWith(`${key}:`));
  return line === undefined ? undefined : line.slice(key.length + 1).trim();
}

/** Writes `model` and `effort` into the frontmatter of an agent file: replaces the line, or adds it. */
export function applyAgentSettings(text, settings) {
  const match = FRONTMATTER.exec(text);
  if (!match) return text;
  let lines = match[1].split("\n");
  const index = (key) => lines.findIndex((l) => l.startsWith(`${key}:`));
  for (const key of AGENT_KEYS) {
    if (settings[key] === undefined) continue;
    const line = `${key}: ${settings[key]}`;
    const at = index(key);
    if (at !== -1) {
      lines[at] = line;
      continue;
    }
    // effort goes after model; with no model line, and for model itself, in front of `color:` or at the end
    const after = key === "effort" ? index("model") : -1;
    const before = index("color");
    const insertAt = after !== -1 ? after + 1 : before !== -1 ? before : lines.length;
    lines = [...lines.slice(0, insertAt), line, ...lines.slice(insertAt)];
  }
  return `---\n${lines.join("\n")}\n---${text.slice(match[0].length)}`;
}
