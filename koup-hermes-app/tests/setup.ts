import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Opening Koup's code opens its database, so tests get an empty folder and never the real one.
if (!process.env.KOUP_HERMES_ROOT && !process.env.KOUP_DATA_DIR) process.env.KOUP_HERMES_ROOT = mkdtempSync(join(tmpdir(), "koup-test-"));
