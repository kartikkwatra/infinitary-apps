import { afterEach } from "vitest";
import { TEST_PROCESS_MEMORY_BYTES } from "../../scripts/job-cores";
import { holdFileToShare } from "./fileMemoryShare";
import { freeSpentMemory } from "./spentMemory";

holdFileToShare(TEST_PROCESS_MEMORY_BYTES);
// Vitest runs hooks last registered first, so this one, of the first setup file, runs once the
// file's own have let the test go.
afterEach(freeSpentMemory);
