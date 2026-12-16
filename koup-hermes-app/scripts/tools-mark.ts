// Prints a short mark of Koup's tools as Hermes sees them. Hermes asks for them only once, so it must start again when the mark changes.
import { BOTS_TOOL, tools } from "../src/proxy.ts";
console.log(Bun.hash(JSON.stringify([tools, BOTS_TOOL])).toString(36));
