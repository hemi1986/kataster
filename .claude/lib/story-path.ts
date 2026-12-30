/**
 * Which repository path is a story file. A finished story may lie in `docs/stories/done/`; the status decides what a
 * story is, never the folder. Pure and without a root of its own, so `orchestrator/` can use it for any worktree (E9).
 */
export const STORIES_PATH = "docs/stories";
export const ARCHIVE_PATH = `${STORIES_PATH}/done`;

const STORY_PATH = /^docs\/stories\/(?:done\/)?([a-z]+-\d+)(?:-[^/]*)?\.md$/i;

/** The ID a story file has by its path (`docs/stories/done/ST-012-place-order.md` → `ST-012`), or null. */
export const storyIdOfPath = (path: string): string | null => STORY_PATH.exec(path)?.[1].toUpperCase() ?? null;

export const isStoryPath = (path: string): boolean => STORY_PATH.test(path);

export const isStoryPathOf = (path: string, id: string): boolean => storyIdOfPath(path) === id.toUpperCase();

export const isArchivePath = (path: string): boolean => path.startsWith(`${ARCHIVE_PATH}/`);

/** The same file name in the other of the two folders. */
export const twinPath = (path: string): string =>
  isArchivePath(path) ? `${STORIES_PATH}/${path.slice(ARCHIVE_PATH.length + 1)}` : `${ARCHIVE_PATH}/${path.slice(STORIES_PATH.length + 1)}`;
