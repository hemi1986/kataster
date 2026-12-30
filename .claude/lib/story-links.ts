/** The relative links of a Markdown file when story files change their folder. Pure: `archive-stories.ts` is the reader and writer. */
import { posix } from "node:path";
import { STORIES_PATH } from "./story-path.ts";

export interface Relink {
  /** The file's repository path before and after – the same for a file that stays. */
  from: string;
  to: string;
  /** Old repository path → new one, of every file that moves. */
  moves: ReadonlyMap<string, string>;
  exists: (path: string) => boolean;
}

export interface Relinked {
  text: string;
  count: number;
  /** Links of a moved file that point to nothing known: left as they are. */
  unresolved: string[];
}

const CODE = "(`+)[^`](?:.*?[^`])?\\1(?!`)";
const TARGET = "<[^<>]*>|[^\\s()<>]+(?:\\([^\\s()]*\\)[^\\s()<>]*)*";
const LINK = new RegExp(`${CODE}|(\\]\\(\\s*)(${TARGET})|^( {0,3}\\[(?!\\^)[^\\]]+\\]:\\s*)(<[^<>]*>|\\S+)(?=\\s*(?:["'(].*)?$)`, "g");
const FENCE = /^\s*(`{3,}|~{3,})/;

const decoded = (path: string): string => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

/** The new target of one link, the same string when it stays, or null when it leads nowhere. */
function retarget(target: string, r: Relink): string | null {
  const [, path, suffix] = /^([^?#]*)(.*)$/s.exec(target)!;
  if (!path || path.startsWith("//") || /^[a-z][a-z\d+.-]*:/i.test(path)) return target;
  const absolute = path.startsWith("/");
  const old = absolute ? posix.normalize(path.slice(1)) : posix.join(posix.dirname(r.from), path);
  const known = decoded(old).replace(/\/$/, "");
  const moved = r.moves.get(known);
  if (!moved && (absolute || r.from === r.to)) return target;
  if (!moved && (known.startsWith("..") || !r.exists(known))) return null;
  const now = moved ? posix.join(posix.dirname(moved), posix.basename(old)) : old;
  if (absolute) return `/${now}${suffix}`;
  if (posix.join(posix.dirname(r.to), path) === now) return target;
  const next = posix.relative(`/${posix.dirname(r.to)}`, `/${now}`) || ".";
  return `${next}${path.endsWith("/") ? "/" : ""}${suffix}`;
}

export function relink(text: string, r: Relink): Relinked {
  let count = 0;
  let fence: string | null = null;
  const unresolved: string[] = [];
  const lines = text.split("\n").map((line) => {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
      return line;
    }
    if (mark) {
      fence = mark;
      return line;
    }
    return line.replace(LINK, (whole, _code, inline, inlineTarget, reference, referenceTarget) => {
      const lead: string | undefined = inline ?? reference;
      if (lead === undefined) return whole;
      const written: string = inlineTarget ?? referenceTarget;
      const angled = written.startsWith("<") && written.endsWith(">");
      const target = angled ? written.slice(1, -1) : written;
      const next = retarget(target, r);
      if (next === null) unresolved.push(target);
      if (next === null || next === target) return whole;
      count += 1;
      return `${lead}${angled ? `<${next}>` : next}`;
    });
  });
  return { text: lines.join("\n"), count, unresolved };
}

/** Whether a text still names the old path of a moved file outside a link `relink` could follow. */
export function mentionsMoved(text: string, moves: ReadonlyMap<string, string>): boolean {
  for (const m of text.matchAll(/stories\/((?:done\/)?[^\s/()<>"'`\]#|]+\.md)/g)) if (moves.has(`${STORIES_PATH}/${m[1]}`)) return true;
  return false;
}
