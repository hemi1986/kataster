/**
 * Repository-relative glob matching shared by the architecture rules and the slice resolver.
 * No dependencies, no project knowledge.
 */
import { sep } from "node:path";

export function toPosixPath(path: string): string {
  return path.split(sep).join("/");
}

export function globToRegExp(glob: string): RegExp {
  const pattern = toPosixPath(glob);
  let out = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        i += 1;
        if (pattern[i + 1] === "/") {
          i += 1;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (c === "?") {
      out += "[^/]";
    } else {
      out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${out}$`);
}

const TEST_PATH = /(^|\/)(tests?|__tests__|e2e|specs?)\/|\.(test|spec|test-support)\.[^\/.]+$|_test\.[^\/.]+$|(^|\/)test_[^\/]+$/;

/** Whether a path or a glob names tests – a naming rule across stacks. A directory may be written without its `/`. */
export function isTestPath(path: string): boolean {
  return TEST_PATH.test(path) || TEST_PATH.test(`${path.replace(/\/+$/, "")}/`);
}

export function matchesAny(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(path));
}
