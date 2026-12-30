import { type Charge, checkCharges, FIELDS, type FieldName, loadChargeBook, type RawCharge } from "../src/charges.ts";
import { loadPartners } from "../src/convert.ts";
import { builtInLayout } from "../src/layout.ts";
import { InputError, type Problem } from "../src/problem.ts";

export const book = loadChargeBook();
export const freight = builtInLayout("freight-charges");
export const orders = builtInLayout("orders05-part");
export const options = { partners: loadPartners(), createdAt: new Date("2026-12-20T08:30:00Z") };
export const TODAY = "2026-12-29";

export function raw(line: number, values: Partial<Record<FieldName, string>> = {}): RawCharge {
  return {
    line,
    values: {
      site: "FID-01", bol: "BOL-1", carrier: "PUFFIN FREIGHT", reference: `REF-${line}`, code: "DETENTION",
      quantity: "2", unitRate: "75", amount: "150", currency: "USD", incurredOn: "2026-12-14", note: "", ...values,
    },
  };
}

export const check = (rows: readonly RawCharge[]) => checkCharges(rows, book, freight, { today: TODAY });

/** The rows as charges, failing the test if any row was refused. */
export function charges(rows: readonly RawCharge[]): readonly Charge[] {
  const result = check(rows);
  const errors = result.problems.filter(({ severity }) => severity === "error");
  if (errors.length > 0) throw new Error(errors.map(({ message }) => message).join("; "));
  return result.charges;
}

export function problemsOf(run: () => unknown): readonly Problem[] {
  try {
    run();
  } catch (error) {
    if (error instanceof InputError) return error.problems;
    throw error;
  }
  throw new Error("nothing was refused");
}

export const messages = (problems: readonly Problem[]): string => problems.map(({ line, message }) => `${line ?? "-"}: ${message}`).join("\n");

/** Values that tend to be damaged on the way through a spreadsheet or a fixed-width file. */
export const awkward: readonly RawCharge[] = [
  raw(1, { bol: "0070012", reference: "0000481516-01" }),
  raw(2, { bol: "0070012", reference: "12345678901234567890", note: "Tom & Jerry's <dock>, \"door 3\"" }),
  raw(3, { bol: "00000000000000000001", reference: "1E5", code: "D01", quantity: "0.1", unitRate: "0.2", amount: "0.02" }),
  raw(4, { bol: "BOL-é", reference: "=1+1", note: "Größe übermaß 東京 🚚" }),
  raw(5, { carrier: "KELP CARTAGE", code: "D01", quantity: "1.3333", unitRate: "75", amount: "100.00", reference: "+49" }),
  raw(6, { site: "ORC-01", quantity: "1", unitRate: "99999999999.99", amount: "99999999999.99", reference: "2026-12-01" }),
  raw(7, { quantity: "3", unitRate: "0.0333", amount: "0.10", reference: "TRUE", note: "x".repeat(70) }),
];

if (FIELDS.length !== 11) throw new Error("add the new field to these helpers");
