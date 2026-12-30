#!/usr/bin/env node
import { existsSync, realpathSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { parseArgs } from "node:util";
import { ParseError } from "caretparse";
import { billedIn, type Charge, type ChargeBook, checkCharges, fromJson, hasErrors, loadChargeBook, type RawCharge, toJson } from "./charges.ts";
import { fromIdocs, loadPartners, toIdocs } from "./convert.ts";
import { decode, readFlat, writeFlat } from "./flat.ts";
import { builtInLayout, type Layout, loadLayout } from "./layout.ts";
import { describeFound, describeLayout, find, show } from "./locate.ts";
import { describe, InputError } from "./problem.ts";
import { makeTemplate, readWorkbook } from "./workbook.ts";
import { readXml, writeXml } from "./xml.ts";

const USAGE = `idocsheet: carrier charges between Excel and SAP IDocs

  template <new.xlsx>              make a blank sheet for the office
  check <sheet.xlsx>               write <sheet>.checked.xlsx with problems marked
  to-idoc <sheet.xlsx> <new file>  write a flat IDoc, or XML if the name ends in .xml
  from-idoc <idoc> <new.xlsx>      turn a flat or XML IDoc into a sheet
  to-json <sheet or idoc> <new.json>

  find <idoc> <value>              say where a value is and what it belongs to
  show <idoc> <path>               read a field, such as E1EDK05[KSCHL=ZDET].BETRG
  layout                           list every field's position

Options
  --layout <file>     layout for find, show and layout; "orders05-part" is built in
  --book <file>       sites, charge codes and carrier words (default data/charge-book.json)
  --partners <file>   sender and receiver for the control record (default data/partners.json)
  --billed <file>     refuse charges already in this earlier sheet, IDoc or to-json file;
                      repeat it for more files
  --first <number>    first IDoc number to use (default 1)
  --encoding <name>   how a flat IDoc is encoded (default utf-8)
  --out <file>        where check writes its copy
  --force             replace an output file that exists

Exit codes: 0 done, 1 the data has problems, 2 wrong usage or unreadable file.
`;

class UsageError extends Error {}

const MAX_INPUT = 200 * 1024 * 1024;

function read(path: string): Uint8Array {
  const { size } = statSync(path);
  if (size > MAX_INPUT) throw new InputError(`${basename(path)} is over ${MAX_INPUT / 1024 / 1024} MB`);
  return readFileSync(path);
}

function same(a: string, b: string): boolean {
  return existsSync(a) && existsSync(b) && realpathSync.native(a) === realpathSync.native(b);
}

/** Never writes over the input, and writes over anything else only when told to. */
function save(path: string, data: string | Uint8Array, input: string | undefined, force: boolean): void {
  if (input !== undefined && same(path, input)) throw new UsageError(`${path} is the input file; give the output another name`);
  try {
    writeFileSync(path, data, { flag: force ? "w" : "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new UsageError(`${path} already exists; use --force to replace it`);
    throw error;
  }
}

const isWorkbook = (path: string): boolean => /^\.(xlsx|xlsm|xls)$/i.test(extname(path));

/** Rows from a sheet or an IDoc, and what their line numbers count. */
async function load(path: string, book: ChargeBook, layout: Layout, encoding: string): Promise<{ rows: readonly RawCharge[]; unit: string }> {
  if (isWorkbook(path)) return { rows: (await readWorkbook(read(path))).rows, unit: "row" };
  const text = decode(read(path), encoding);
  const xml = /^\ufeff?\s*</.test(text);
  const idocs = xml ? readXml(layout, text, basename(path)) : readFlat(layout, text);
  return { rows: fromIdocs(idocs, book), unit: xml ? "charge" : "line" };
}

/** Everything billed in earlier files. One that cannot be read stops the run, or a repeat could slip by. */
async function loadBilled(paths: readonly string[], book: ChargeBook, layout: Layout, encoding: string): Promise<Map<string, string>> {
  const billed = new Map<string, string>();
  for (const path of paths) {
    const file = basename(path);
    let found: Map<string, string>;
    try {
      const json = extname(path).toLowerCase() === ".json";
      const { rows, unit } = json ? { rows: fromJson(decode(read(path)), file), unit: "charge" } : await load(path, book, layout, encoding);
      found = billedIn(rows, file, unit);
    } catch (error) {
      if (error instanceof InputError && !error.message.startsWith(file)) throw new InputError(`${file}: ${error.message}`);
      throw error;
    }
    for (const [key, place] of found) if (!billed.has(key)) billed.set(key, place);
  }
  return billed;
}

const total = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

export async function main(args: readonly string[], print: (text: string) => void = console.log, complain: (text: string) => void = console.error): Promise<number> {
  try {
    return await run(args, print, complain);
  } catch (error) {
    if (error instanceof InputError || error instanceof ParseError) complain(error.message);
    else if (error instanceof UsageError || (error as NodeJS.ErrnoException).code !== undefined) complain((error as Error).message);
    else throw error;
    return 2;
  }
}

async function run(args: readonly string[], print: (text: string) => void, complain: (text: string) => void): Promise<number> {
  const text = { type: "string" } as const;
  const { values, positionals } = parseArgs({
    args: [...args], allowPositionals: true,
    options: { layout: text, book: text, partners: text, first: text, encoding: text, out: text, billed: { type: "string", multiple: true }, force: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  const [command, ...rest] = positionals;
  if (values.help || command === undefined) {
    print(USAGE);
    return values.help ? 0 : 2;
  }
  const { force = false, encoding = "utf-8", billed: earlier = [] } = values;
  if (earlier.length > 0 && !["check", "to-idoc", "from-idoc", "to-json"].includes(command)) throw new UsageError(`${command} does not use --billed`);
  const take = (count: number): string[] => {
    if (rest.length !== count) throw new UsageError(`${command} needs ${total(count, "argument")}; run idocsheet --help`);
    return rest;
  };
  const freight = builtInLayout("freight-charges");
  const chosen = (): Layout => {
    if (values.layout === undefined || values.layout === "freight-charges") return freight;
    return values.layout === "orders05-part" ? builtInLayout("orders05-part") : loadLayout(values.layout);
  };
  const book = (): ChargeBook => loadChargeBook(values.book);
  /** Reads the --billed files, after making sure this run would not overwrite one or compare a file with itself. */
  const billedBefore = async (path: string, out: string): Promise<Map<string, string>> => {
    for (const file of earlier) {
      if (same(file, path)) throw new UsageError(`${path} is both the input and a --billed file`);
      if (same(file, out)) throw new UsageError(`${out} is a --billed file; give the output another name`);
    }
    return loadBilled(earlier, book(), freight, encoding);
  };
  const clean = async (path: string, out: string): Promise<readonly Charge[] | undefined> => {
    const billed = await billedBefore(path, out);
    const { rows, unit } = await load(path, book(), freight, encoding);
    const { charges, problems } = checkCharges(rows, book(), freight, { billed });
    if (problems.length > 0) complain(describe(problems, unit));
    if (!hasErrors(problems)) return charges;
    complain("Nothing was written. Fix the problems above first.");
    return undefined;
  };

  switch (command) {
    case "template": {
      const [path = ""] = take(1);
      save(path, await makeTemplate(book()), undefined, force);
      print(`Wrote ${path}`);
      return 0;
    }
    case "check": {
      const [path = ""] = take(1);
      const out = values.out ?? path.replace(/(\.checked)?\.[^.\\/]*$/, "") + ".checked.xlsx";
      const billed = await billedBefore(path, out);
      const filled = await readWorkbook(read(path));
      const { charges, problems } = checkCharges(filled.rows, book(), freight, { billed });
      save(out, await filled.annotate(problems), path, force);
      if (problems.length > 0) print(describe(problems, "row"));
      print(`${total(filled.rows.length, "row")}: ${charges.length} ready, ${filled.rows.length - charges.length} to fix. Wrote ${out}`);
      return hasErrors(problems) ? 1 : 0;
    }
    case "to-idoc": {
      const [path = "", out = ""] = take(2);
      const firstNumber = Number(values.first ?? "1");
      if (!Number.isSafeInteger(firstNumber) || firstNumber < 1) throw new UsageError("--first must be a whole number above zero");
      const charges = await clean(path, out);
      if (!charges) return 1;
      const idocs = toIdocs(freight, charges, { partners: loadPartners(values.partners), createdAt: new Date(), firstNumber });
      save(out, extname(out).toLowerCase() === ".xml" ? writeXml(freight, idocs) : writeFlat(freight, idocs), path, force);
      print(`Wrote ${out}: ${total(idocs.length, "IDoc")}, ${total(charges.length, "charge")}`);
      return 0;
    }
    case "from-idoc": {
      const [path = "", out = ""] = take(2);
      const charges = await clean(path, out);
      if (!charges) return 1;
      save(out, await makeTemplate(book(), charges, 100), path, force);
      print(`Wrote ${out}: ${total(charges.length, "charge")}`);
      return 0;
    }
    case "to-json": {
      const [path = "", out = ""] = take(2);
      const charges = await clean(path, out);
      if (!charges) return 1;
      save(out, toJson(charges, basename(path)), path, force);
      print(`Wrote ${out}: ${total(charges.length, "charge")}`);
      return 0;
    }
    case "find":
    case "show": {
      const [path = "", wanted = ""] = take(2);
      const input = decode(read(path), encoding);
      const results = (command === "find" ? find : show)(chosen(), input, wanted);
      if (results.length === 0) {
        complain("Not found.");
        return 1;
      }
      print(results.map(describeFound).join("\n\n"));
      return 0;
    }
    case "layout":
      take(0);
      print(describeLayout(chosen()));
      return 0;
    default:
      throw new UsageError(`unknown command ${command}; run idocsheet --help`);
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
