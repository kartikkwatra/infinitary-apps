import { fileURLToPath } from "node:url";

export { insideFile, insideFolder } from "../../src/core/session/insideReads";
/**
 * What src/core/workspace/folderReads.integration.test.ts runs in a Node
 * process of its own, built beside the read process's entry
 * (`builtToRunAlone`), so this module finds that entry next to itself.
 */
export { forkChildProcess } from "../../src/core/sql/forkChildProcess";
export { readFoldersApart } from "../../src/core/workspace/folderReads";
export { childFolders, pathKind, textAt } from "../../src/core/workspace/heldReads";

export const readProcessEntry = fileURLToPath(new URL("./folderReadProcess.mjs", import.meta.url));
