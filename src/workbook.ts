import { type CellStyle, openXlsx, saveXlsx, type Cell, type DataValidation, type WriteSheet, writeXlsx } from "hucre/xlsx";
import { type Charge, type ChargeBook, FIELDS, type FieldName, type RawCharge, TITLES } from "./charges.ts";
import { InputError, type Problem, quote } from "./problem.ts";

const SHEET = "Charges";
const FIX = "What to fix";
const RED = "FFC7CE";
const YELLOW = "FFEB9C";

/** Limits that stop a small hostile file from filling the memory. */
const MAX_FILE = 20 * 1024 * 1024;
const MAX_UNPACKED = 200 * 1024 * 1024;
const MAX_ROWS = 50_000;

type Kind = "text" | "id" | "number" | "date";
const KINDS: Readonly<Record<FieldName, Kind>> = {
  site: "text", bol: "id", carrier: "text", reference: "id", code: "text", quantity: "number",
  unitRate: "number", amount: "number", currency: "text", incurredOn: "date", note: "text",
};
const FORMATS: Readonly<Record<FieldName, string>> = {
  site: "@", bol: "@", carrier: "@", reference: "@", code: "@", quantity: "0.####", unitRate: "#,##0.00##",
  amount: "#,##0.00", currency: "@", incurredOn: "yyyy-mm-dd", note: "@",
};
const WIDTHS: Readonly<Record<FieldName, number>> = {
  site: 14, bol: 22, carrier: 20, reference: 24, code: 22, quantity: 10, unitRate: 10, amount: 14, currency: 10, incurredOn: 14, note: 30,
};

// --------------------------------------------------------------- template

const HEAD: CellStyle = {
  font: { bold: true, color: { rgb: "FFFFFF" } },
  fill: { type: "pattern", pattern: "solid", fgColor: { rgb: "1F4E78" } },
  alignment: { vertical: "center", wrapText: true },
  protection: { locked: true },
};

const column = (index: number): string => String.fromCharCode(65 + index);

/** Builds the sheet the office fills in, optionally with charges already in it. */
export async function makeTemplate(book: ChargeBook, charges: readonly Charge[] = [], spare = 500): Promise<Uint8Array> {
  if (!Number.isInteger(spare) || spare < 1 || charges.length + spare > MAX_ROWS) throw new InputError(`a sheet holds 1 to ${MAX_ROWS} rows`);
  const last = charges.length + spare + 1;
  const styles = Object.fromEntries(FIELDS.map((field) => [field, { numFmt: FORMATS[field], protection: { locked: false } }]));
  const rows: Partial<Cell>[][] = [[...FIELDS.map((field) => ({ value: TITLES[field], style: HEAD })), { value: FIX, style: HEAD }]];
  for (let row = 0; row < last - 1; row += 1) {
    const charge = charges[row];
    rows.push(FIELDS.map((field): Partial<Cell> => ({ value: charge ? toCell(field, charge) : null, style: styles[field] as CellStyle })));
  }
  const rule = (field: FieldName, validation: Omit<DataValidation, "range">): DataValidation => {
    const at = column(FIELDS.indexOf(field));
    return { allowBlank: true, showErrorMessage: true, showInputMessage: true, ...validation, range: `${at}2:${at}${last}` };
  };
  const positive = (field: FieldName): DataValidation => rule(field, {
    type: "decimal", operator: "greaterThan", formula1: "0", errorTitle: TITLES[field], errorMessage: "Type a number above zero, such as 75.00.",
  });
  const sheet: WriteSheet = {
    name: SHEET,
    rows,
    columns: [...FIELDS.map((field) => ({ width: WIDTHS[field] })), { width: 60 }],
    freezePane: { rows: 1 },
    protection: { sheet: true, formatCells: true, formatColumns: true, formatRows: true },
    dataValidations: [
      rule("site", { type: "list", formula1: `Lists!$A$1:$A$${book.sites.length}`, errorTitle: "Site", errorMessage: "Pick a site from the list." }),
      // A warning, not a stop: carriers have their own words, and the check translates the ones it knows.
      rule("code", {
        type: "list", formula1: `Codes!$A$2:$A$${book.codes.length + 1}`, errorStyle: "warning", errorTitle: "Charge code",
        errorMessage: "This is not a standard code. Keep it if it is what the carrier wrote.",
      }),
      rule("currency", { type: "list", formula1: `Lists!$B$1:$B$${book.currencies.length}`, errorTitle: "Currency", errorMessage: "Pick a currency from the list." }),
      positive("quantity"), positive("unitRate"), positive("amount"),
      rule("incurredOn", { type: "date", operator: "greaterThanOrEqual", formula1: "36526", errorTitle: "Date incurred", errorMessage: "Type a date, such as 2026-12-20." }),
    ],
  };
  const codes: WriteSheet = {
    name: "Codes",
    rows: [
      ["Charge code", "Quantity is counted in", "What it is for"].map((value) => ({ value, style: HEAD })),
      ...book.codes.map(({ code, unit, description }) => [code, UNITS[unit], description]),
    ],
    columns: [{ width: 22 }, { width: 24 }, { width: 60 }],
    protection: { sheet: true },
  };
  const help: WriteSheet = {
    name: "Help",
    rows: HELP.map((value) => [{ value, style: { alignment: { wrapText: true, vertical: "top" } } }]),
    columns: [{ width: 100 }],
    protection: { sheet: true },
  };
  const lists: WriteSheet = {
    name: "Lists",
    hidden: true,
    rows: Array.from({ length: Math.max(book.sites.length, book.currencies.length) }, (_, row) => [book.sites[row] ?? null, book.currencies[row] ?? null]),
  };
  return writeXlsx({ sheets: [sheet, codes, help, lists] });
}

const UNITS = { hour: "hours", sailing: "sailings", pallet: "pallets", flat: "times it happened" } as const;

const HELP = [
  "Fill in one row on the Charges sheet for each charge on the carrier's bill.",
  "Every column is needed except Note.",
  "Carrier reference is the carrier's own number for that one charge, such as the invoice and line number. It is how a repeated bill is caught.",
  "Charge code has a list to pick from, explained on the Codes sheet. You can also type what the carrier wrote, such as DETENTION.",
  "Quantity x Rate must come to the Amount billed.",
  "When the sheet comes back, red cells need fixing and yellow ones need a second look. The last column says why.",
];

function toCell(field: FieldName, charge: Charge): string | number | Date {
  const value = field === "code" ? charge.codeAsWritten : charge[field];
  // Every accepted number has at most 15 digits, which a spreadsheet number holds exactly.
  if (KINDS[field] === "number") return Number(value);
  return KINDS[field] === "date" ? new Date(`${value}T00:00:00Z`) : value;
}

// ---------------------------------------------------------------- reading

type Book = Awaited<ReturnType<typeof openXlsx>>;
type Sheet = Book["sheets"][number];

export interface Filled {
  readonly rows: readonly RawCharge[];
  /** Returns a copy of the workbook with the problems marked on it. The original is not touched. */
  annotate(problems: readonly Problem[]): Promise<Uint8Array>;
}

const heading = (value: unknown): string => (typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, " ") : "");

/** Reads a filled-in template. Columns are found by their titles, so extra ones do no harm. */
export async function readWorkbook(bytes: Uint8Array): Promise<Filled> {
  if (bytes.length > MAX_FILE) throw new InputError(`the workbook is over ${MAX_FILE / 1024 / 1024} MB`);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new InputError("this is an old .xls file or has a password; save it as .xlsx without one");
  let book: Book;
  try {
    book = await openXlsx(bytes, { readStyles: true, maxDecompressedBytes: MAX_UNPACKED, maxTotalCells: 2_000_000 });
  } catch (error) {
    throw new InputError(`this does not open as an Excel workbook: ${error instanceof Error ? quote(error.message) : "unknown error"}`);
  }
  const sheet = book.sheets.find(({ name }) => heading(name) === heading(SHEET));
  if (!sheet) throw new InputError(`the workbook has no sheet named ${SHEET}; start from the template`);

  const titles = (sheet.rows[0] ?? []).map(heading);
  const columns = {} as Record<FieldName, number>;
  const problems: Problem[] = [];
  for (const field of FIELDS) {
    const wanted = heading(TITLES[field]);
    columns[field] = titles.indexOf(wanted);
    if (columns[field] === -1) problems.push({ severity: "error", line: 1, message: `the column ${quote(TITLES[field])} is missing from the top row` });
    else if (titles.lastIndexOf(wanted) !== columns[field]) problems.push({ severity: "error", line: 1, message: `the column ${quote(TITLES[field])} is there twice` });
  }
  if (problems.length > 0) throw new InputError(problems);
  if (sheet.rows.length > MAX_ROWS + 1) throw new InputError(`the sheet has ${sheet.rows.length} rows; the limit is ${MAX_ROWS}`);

  const rows: RawCharge[] = [];
  for (let index = 1; index < sheet.rows.length; index += 1) {
    const cells = FIELDS.map((field) => [field, cellAt(sheet, index, columns[field])] as const);
    if (cells.every(([, cell]) => isBlank(cell))) continue;
    const line = index + 1;
    const values: Partial<Record<FieldName, string>> = {};
    const unreadable: Problem[] = [];
    for (const [field, cell] of cells) {
      const read = toText(field, cell);
      if (typeof read === "string") values[field] = read;
      else unreadable.push({ severity: "error", line, field, message: `${TITLES[field]} ${read.why}` });
    }
    rows.push({ line, values, problems: unreadable });
  }
  if (rows.length === 0) throw new InputError("the Charges sheet has no rows filled in");

  return {
    rows,
    annotate: async (found) => {
      // Opened again, so that marking one copy never changes another.
      const copy = await openXlsx(bytes, { readStyles: true, maxDecompressedBytes: MAX_UNPACKED, maxTotalCells: 2_000_000 });
      const target = copy.sheets.find(({ name }) => name === sheet.name) as Sheet;
      const existing = titles.indexOf(heading(FIX));
      mark(target, found, columns, existing === -1 ? Math.max(titles.length, ...Object.values(columns).map((at) => at + 1)) : existing);
      return saveXlsx(copy);
    },
  };
}

function cellAt(sheet: Sheet, row: number, at: number): Cell | undefined {
  const detailed = sheet.cells?.get(`${row},${at}`);
  if (detailed) return detailed;
  const value = sheet.rows[row]?.[at] ?? null;
  if (value === null) return undefined;
  const type = value instanceof Date ? "date" : typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string";
  return { value, type } as Cell;
}

function isBlank(cell: Cell | undefined): boolean {
  if (!cell || cell.formula !== undefined) return !cell;
  return cell.value === null || cell.value === undefined || (typeof cell.value === "string" && cell.value.trim() === "");
}

/** Excel keeps 15 digits. Anything past that is noise from binary arithmetic, such as 0.1 + 0.2. */
function digits(value: number): string {
  const text = String(Number(value.toPrecision(15)));
  return text.includes("e") ? value.toFixed(Math.abs(value) < 1 ? 20 : 0) : text;
}

function toText(field: FieldName, cell: Cell | undefined): string | { why: string } {
  if (!cell) return "";
  let value: unknown = cell.value;
  if (cell.formula !== undefined) {
    value = cell.formulaResult ?? cell.value;
    if (value === null || value === undefined) return { why: "is a formula with no saved result; open the file in Excel, save it and send it again" };
    if (cell.formulaResultType === "error") return { why: `shows ${quote(String(value))}` };
  }
  if (cell.type === "error") return { why: `shows ${quote(String(value))}` };
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return { why: "holds TRUE or FALSE" };
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { why: "is not a date Excel can read" };
    return KINDS[field] === "date" ? value.toISOString().slice(0, 10) : { why: "was turned into a date by Excel; format the cell as Text and type it again" };
  }
  if (typeof value === "number") {
    if (KINDS[field] === "date") return { why: `is the number ${digits(value)}, not a date` };
    if (KINDS[field] === "id") {
      return { why: "was stored as a number, so Excel may have dropped leading zeros or rounded long digits; format the cell as Text and type it again" };
    }
    return digits(value);
  }
  return String(value);
}

// ---------------------------------------------------------------- marking

const ours = (style: CellStyle | undefined): boolean => {
  const fill = style?.fill;
  const colour = fill?.type === "pattern" ? (fill.fgColor?.rgb ?? "") : "";
  return colour.endsWith(RED) || colour.endsWith(YELLOW);
};

function mark(sheet: Sheet, problems: readonly Problem[], columns: Readonly<Record<FieldName, number>>, fixColumn: number): void {
  const cells = (sheet.cells ??= new Map<string, Cell>());
  const put = (row: number, at: number, change: (cell: Cell) => Cell): void => {
    const next = change(cells.get(`${row},${at}`) ?? cellAt(sheet, row, at) ?? { value: null, type: "empty" });
    cells.set(`${row},${at}`, next);
    if (next.formula === undefined) (sheet.rows[row] ??= [])[at] = next.value;
  };
  // Clear what an earlier check left behind.
  for (const [key, cell] of cells) {
    const [row = 0, at = 0] = key.split(",").map(Number);
    if (row === 0) continue;
    if (at === fixColumn) cells.set(key, { value: null, type: "empty" });
    else if (ours(cell.style)) {
      const { fill: _, ...style } = cell.style ?? {};
      cells.set(key, { ...cell, style });
    }
  }
  for (let row = 1; row < sheet.rows.length; row += 1) {
    const values = sheet.rows[row];
    if (values && values.length > fixColumn) values[fixColumn] = null;
  }

  put(0, fixColumn, () => ({ value: FIX, type: "string", style: HEAD }));
  const byRow = new Map<number, Problem[]>();
  for (const problem of problems) {
    if (problem.line === undefined) continue;
    const list = byRow.get(problem.line);
    if (list) list.push(problem);
    else byRow.set(problem.line, [problem]);
  }
  for (const [line, found] of byRow) {
    // Warnings first, so that a cell with both ends up red.
    for (const { field, severity } of [...found].sort((a, b) => Number(a.severity === "error") - Number(b.severity === "error"))) {
      const at = field === undefined ? undefined : columns[field as FieldName];
      if (at === undefined) continue;
      put(line - 1, at, (cell) => ({
        ...cell,
        style: { ...cell.style, fill: { type: "pattern", pattern: "solid", fgColor: { rgb: severity === "error" ? RED : YELLOW } } },
      }));
    }
    const text = found.map(({ severity, message }) => (severity === "warning" ? `Check: ${message}` : message)).join("\n");
    put(line - 1, fixColumn, () => ({ value: text, type: "string", style: { alignment: { wrapText: true, vertical: "top" } } }));
  }
}
