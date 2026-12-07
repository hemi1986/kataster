/** Reading JSON the way tool configs are written: with comments and trailing commas. */
import { readFileSync } from "node:fs";

/** `undefined` when the file is missing or still not JSON. */
export function readJsonc(path: string): any {
  try {
    const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
    // Strings first, so that `//` inside one is not taken for a comment.
    const bare = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, str) => str ?? "");
    return JSON.parse(bare.replace(/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g, (_, str, close) => str ?? close));
  } catch {
    return undefined;
  }
}
