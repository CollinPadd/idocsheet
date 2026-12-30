/** Runs the commands from the README on the example files, writing to a temporary folder. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.ts";

const folder = mkdtempSync(join(tmpdir(), "idocsheet-"));
const example = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
const out = (name: string): string => join(folder, name);

/** Runs one command and returns what it printed, with the folders left out of file names. */
export async function run(...args: string[]): Promise<string> {
  const lines: string[] = [];
  const keep = (text: string): void => void lines.push(text);
  await main(args, keep, keep);
  return lines.join("\n").replaceAll(folder, "").replaceAll(example("."), "").replace(/Wrote [\\/]/g, "Wrote ");
}

export const steps: readonly (readonly [string, () => Promise<string>])[] = [
  ["check charges-with-mistakes.xlsx", () => run("check", example("charges-with-mistakes.xlsx"), "--out", out("charges-with-mistakes.checked.xlsx"))],
  ["to-idoc charges.xlsx charges.idoc", () => run("to-idoc", example("charges.xlsx"), out("charges.idoc"))],
  ["show charges.idoc Z1FCCHG[CHGCODE=AC-FERRY-WAIT].CHGAMT", () => run("show", out("charges.idoc"), "Z1FCCHG[CHGCODE=AC-FERRY-WAIT].CHGAMT")],
  ["from-idoc charges.idoc back.xlsx", () => run("from-idoc", out("charges.idoc"), out("back.xlsx"))],
  ["to-json back.xlsx charges.json", () => run("to-json", out("back.xlsx"), out("charges.json"))],
  ["find order.idoc 150 --layout orders05-part", () => run("find", example("order.idoc"), "150", "--layout", "orders05-part")],
  ["show order.idoc E1EDP05[KSCHL=ZLFT].BETRG --layout orders05-part", () => run("show", example("order.idoc"), "E1EDP05[KSCHL=ZLFT].BETRG", "--layout", "orders05-part")],
];

if (import.meta.main) for (const [command, step] of steps) console.log(`$ idocsheet ${command}\n${await step()}\n`);
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
