/**
 * Loaded before every test file (`npm test`: `node --import ./test/setup.mjs --test …`). It changes nothing a test
 * asserts; it only makes the suite cheap and lets it clean up. A single file works with and without it:
 * `npm run test:file test/lane.test.mjs` or plain `node --test test/lane.test.mjs` (slower).
 *
 * Nearly all of the suite's time is processes: each test installs a project and starts its scripts and git.
 * - One scratch directory per test file, removed when the file ends. It is `TMPDIR`, so every `mkdtemp` lands in it;
 *   before, a run left hundreds of projects in the temp directory. `KATASTER_KEEP_TMP=1` keeps it and prints where.
 * - In memory (`/dev/shm`) when there is room: git writes many small files. Otherwise the normal temp directory.
 * - A compile cache for the scripts the tests start. Without it every start strips the types of its modules again.
 *   Node 22 does not keep stripped types in it and gains next to nothing; CI shares the suite among runners instead.
 * - Without the personal git configuration, like on a CI machine: a test repository that needs an identity sets its own.
 *   Otherwise a commit that borrows the developer's name is green here and red in CI.
 */
import { mkdtempSync, readFileSync, rmSync, statfsSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";

const SHM = "/dev/shm";
const MIN_FREE = 4 * 1024 ** 3;

/** `/dev/shm` when it has room and may hold programs (the tests put scripts on the PATH), else the temp directory. */
function base() {
  if (process.platform !== "linux") return tmpdir();
  try {
    const mount = readFileSync("/proc/mounts", "utf8").split("\n").map((line) => line.split(" ")).find((m) => m[1] === SHM);
    const { bavail, bsize } = statfsSync(SHM);
    if (mount && !mount[3].split(",").includes("noexec") && bavail * bsize >= MIN_FREE) return SHM;
  } catch {
    // not there or not readable
  }
  return tmpdir();
}

// The runner itself loads this file too; only the processes of the test files need a scratch directory.
if (!process.execArgv.includes("--test")) {
  const scratch = mkdtempSync(join(base(), "kataster-test-"));
  process.env.TMPDIR = scratch;
  process.env.GIT_CONFIG_GLOBAL = devNull;
  process.env.NODE_COMPILE_CACHE ??= join(scratch, "compile-cache");
  process.on("exit", () => {
    if (process.env.KATASTER_KEEP_TMP) {
      console.error(`kept: ${scratch}`);
      return;
    }
    try {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // a process a test left behind still writes there – not worth a red test
    }
  });
}
