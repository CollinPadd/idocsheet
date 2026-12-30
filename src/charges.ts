import { readFileSync } from "node:fs";
import { array, object, oneOf, parseJson, string } from "caretparse";
import { type Decimal, equal, formatDecimal, multiply, parseDecimal, places, round } from "./decimal.ts";
import type { Layout } from "./layout.ts";
import { InputError, type Problem, quote } from "./problem.ts";

/** One carrier charge. Amounts are decimal text, never floating-point numbers. */
export interface Charge {
  readonly site: string;
  readonly bol: string;
  readonly carrier: string;
  /** The carrier's own reference for this one charge. Unique per carrier. */
  readonly reference: string;
  /** The standard code. */
  readonly code: string;
  /** The code as the carrier or the office wrote it. */
  readonly codeAsWritten: string;
  readonly quantity: string;
  readonly unitRate: string;
  readonly amount: string;
  readonly currency: string;
  /** `YYYY-MM-DD`. */
  readonly incurredOn: string;
  readonly note: string;
}

export const FIELDS = ["site", "bol", "carrier", "reference", "code", "quantity", "unitRate", "amount", "currency", "incurredOn", "note"] as const;
export type FieldName = (typeof FIELDS)[number];

/** A row as text, before any rule has looked at it. */
export interface RawCharge {
  readonly line: number;
  readonly values: Readonly<Partial<Record<FieldName, string>>>;
  /** Cells whose content could not even be read as text, already explained. */
  readonly problems?: readonly Problem[];
}

// ------------------------------------------------------------ charge book

export interface ChargeCode {
  readonly code: string;
  readonly unit: "hour" | "sailing" | "pallet" | "flat";
  readonly description: string;
}

export interface ChargeBook {
  readonly sites: readonly string[];
  readonly currencies: readonly string[];
  readonly codes: readonly ChargeCode[];
  /** Finds the standard code for whatever a carrier wrote. */
  resolve(carrier: string, written: string): string | undefined;
}

/** `Detention - Delivery`, `DETENTION DELIVERY` and `detention_delivery` are the same words. */
function plain(text: string): string {
  return text.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const rawBook = object({
  sites: array(string()),
  currencies: array(string()),
  codes: array(object({ code: string(), unit: oneOf("hour", "sailing", "pallet", "flat"), description: string(), aliases: array(string()) })),
  carriers: array(object({ carrier: string(), aliases: array(object({ written: string(), code: string() })) })),
});

export function parseChargeBook(text: string, file = "charge-book.json"): ChargeBook {
  const book = parseJson(rawBook, text, { file });
  const codes = new Set(book.codes.map(({ code }) => code));
  const shared = new Map<string, string>();
  const add = (map: Map<string, string>, written: string, code: string): void => {
    const key = plain(written);
    if (!codes.has(code)) throw new InputError(`${file}: ${quote(written)} points to ${quote(code)}, which is not a listed code`);
    if (key === "") throw new InputError(`${file}: ${quote(written)} has no letters or digits`);
    if (map.has(key) && map.get(key) !== code) throw new InputError(`${file}: ${quote(written)} points to both ${map.get(key)} and ${code}`);
    map.set(key, code);
  };
  for (const { code, aliases } of book.codes) for (const written of [code, ...aliases]) add(shared, written, code);
  const byCarrier = new Map<string, Map<string, string>>();
  for (const { carrier, aliases } of book.carriers) {
    const map = new Map<string, string>();
    for (const { written, code } of aliases) add(map, written, code);
    byCarrier.set(plain(carrier), map);
  }
  return {
    sites: book.sites,
    currencies: book.currencies,
    codes: book.codes.map(({ code, unit, description }) => ({ code, unit, description })),
    // A carrier's own meaning wins, because two carriers can use one code for different things.
    resolve: (carrier, written) => byCarrier.get(plain(carrier))?.get(plain(written)) ?? shared.get(plain(written)),
  };
}

export function loadChargeBook(path: string | URL = new URL("../data/charge-book.json", import.meta.url)): ChargeBook {
  return parseChargeBook(readFileSync(path, "utf8"));
}

// ------------------------------------------------------------------ rules

export const TITLES: Readonly<Record<FieldName, string>> = {
  site: "Ship-from site",
  bol: "BOL number",
  carrier: "Carrier",
  reference: "Carrier reference",
  code: "Charge code",
  quantity: "Quantity",
  unitRate: "Rate",
  amount: "Amount billed",
  currency: "Currency",
  incurredOn: "Date incurred",
  note: "Note",
};

/** Where each value goes in the IDoc. */
const PLACES: readonly (readonly [keyof Charge, "Z1FCSHP" | "Z1FCCHG", string])[] = [
  ["site", "Z1FCSHP", "SITE"], ["bol", "Z1FCSHP", "BOLNR"], ["carrier", "Z1FCSHP", "CARRIER"],
  ["reference", "Z1FCCHG", "CHGREF"], ["code", "Z1FCCHG", "CHGCODE"], ["codeAsWritten", "Z1FCCHG", "CARCODE"],
  ["quantity", "Z1FCCHG", "CHGQTY"], ["unitRate", "Z1FCCHG", "CHGRATE"], ["amount", "Z1FCCHG", "CHGAMT"],
  ["currency", "Z1FCCHG", "CURCY"], ["incurredOn", "Z1FCCHG", "INCDT"], ["note", "Z1FCCHG", "CHGTXT"],
];

/** How many characters the IDoc has for a value, so the sheet can say so first. */
export function maxLength(layout: Layout, key: keyof Charge): number {
  const [, segment, name] = PLACES.find(([wanted]) => wanted === key) ?? [];
  const field = layout.byName.get(segment ?? "")?.fields.find((candidate) => candidate.name === name);
  if (!field) throw new InputError(`the ${layout.basicType} layout has no place for ${key}`);
  return field.length;
}

export function isDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text) && Number(text.slice(0, 4)) >= 1900;
}

export interface Checked {
  readonly charges: readonly Charge[];
  readonly problems: readonly Problem[];
}

export interface CheckOptions {
  /** Used only to notice dates in the future. `YYYY-MM-DD`. */
  readonly today?: string;
  /** Charges from earlier files, by `billKey`, each with where it was billed. */
  readonly billed?: ReadonlyMap<string, string>;
}

const carrierName = (text: string): string => text.trim().toUpperCase().replace(/\s+/g, " ");

/** Two charges with the same key are the same bill: one carrier never uses a reference twice. */
export function billKey(carrier: string, reference: string): string {
  return JSON.stringify([carrierName(carrier), reference.trim().toUpperCase()]);
}

/**
 * Lists what an earlier file billed. Only the carrier and reference matter, because sites and
 * codes may have changed since. A row without both is refused: skipping it could let a repeat through.
 */
export function billedIn(rows: readonly RawCharge[], file: string, unit: string): Map<string, string> {
  if (rows.length === 0) throw new InputError(`${file}: there are no charges in this file`);
  const billed = new Map<string, string>();
  for (const { line, values, problems = [] } of rows) {
    const place = `${file}, ${unit} ${line}`;
    for (const field of ["carrier", "reference"] as const) {
      if ((values[field] ?? "").trim() === "" || problems.some((problem) => problem.field === field)) {
        throw new InputError(`${place}: no usable ${TITLES[field].toLowerCase()}, so later bills cannot be compared with it`);
      }
    }
    const key = billKey(values.carrier ?? "", values.reference ?? "");
    if (!billed.has(key)) billed.set(key, place);
  }
  return billed;
}

/** Applies every rule to every row. `charges` holds only the rows without errors. */
export function checkCharges(rows: readonly RawCharge[], book: ChargeBook, layout: Layout, options: CheckOptions = {}): Checked {
  const { today = new Date().toISOString().slice(0, 10), billed } = options;
  const problems: Problem[] = [];
  const good: { line: number; charge: Charge }[] = [];
  const references = new Map<string, number[]>();

  for (const { line, values, problems: unreadable = [] } of rows) {
    const before = problems.length;
    problems.push(...unreadable);
    const skip = new Set(unreadable.map(({ field }) => field));
    const fail = (field: FieldName, message: string): undefined => void problems.push({ severity: "error", line, field, message });
    const text = (field: FieldName): string => (values[field] ?? "").trim();
    const required = (field: FieldName, why = ""): string => {
      const value = text(field);
      if (skip.has(field)) return "";
      if (value === "") fail(field, `${TITLES[field]} is missing${why}`);
      else if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value) || !value.isWellFormed()) fail(field, `${TITLES[field]} has a line break or hidden character in it`);
      else if (value.length > maxLength(layout, field === "code" ? "codeAsWritten" : field)) {
        fail(field, `${TITLES[field]} is ${value.length} characters; the limit is ${maxLength(layout, field === "code" ? "codeAsWritten" : field)}`);
      } else return value;
      return "";
    };
    const amountOf = (field: "quantity" | "unitRate" | "amount", most: number): Decimal | undefined => {
      const value = required(field);
      if (value === "") return undefined;
      const parsed = parseDecimal(value);
      if (!parsed) return fail(field, `${TITLES[field]} ${quote(value)} is not a plain number; write it like 1234.50`);
      if (parsed.units < 0n) return fail(field, `${TITLES[field]} is negative; credits are not handled, so take this row up with the carrier`);
      if (parsed.units === 0n) return fail(field, `${TITLES[field]} is zero`);
      if (places(parsed) > most) return fail(field, `${TITLES[field]} has ${places(parsed)} decimal places; the most allowed is ${most}`);
      if (parsed.units >= 10n ** BigInt(11 + parsed.scale)) return fail(field, `${TITLES[field]} is too large to be right`);
      return parsed;
    };

    const siteText = required("site");
    const site = book.sites.find((known) => known === siteText.toUpperCase());
    if (siteText !== "" && !site) fail("site", `Site ${quote(siteText)} is not in the site list`);
    const bol = required("bol", ", so the charge cannot be matched to a shipment");
    const carrier = carrierName(required("carrier"));
    const reference = required("reference", "; ask the carrier for it, because it is how a repeated bill is caught");
    const codeAsWritten = required("code");
    const code = codeAsWritten === "" ? undefined : book.resolve(carrier, codeAsWritten);
    if (codeAsWritten !== "" && !code) fail("code", `Charge code ${quote(codeAsWritten)} is not known; pick one from the list, or have it added to the charge book`);
    const quantity = amountOf("quantity", 4);
    const unitRate = amountOf("unitRate", 4);
    const amount = amountOf("amount", 2);
    if (quantity && unitRate && amount) {
      // Four places first, then cents: the database keeps four, so both sides agree.
      const expected = round(round(multiply(quantity, unitRate), 4), 2);
      if (!equal(expected, amount)) {
        fail("amount", `Amount billed is ${formatDecimal(amount, 2)}, but ${formatDecimal(quantity)} x ${formatDecimal(unitRate, 2)} is ${formatDecimal(expected, 2)}`);
      }
    }
    const currencyText = required("currency");
    const currency = book.currencies.find((known) => known === currencyText.toUpperCase());
    if (currencyText !== "" && !currency) fail("currency", `Currency ${quote(currencyText)} is not accepted; use ${book.currencies.join(" or ")}`);
    const written = text("incurredOn");
    const incurredOn = skip.has("incurredOn") ? "" : written;
    if (!skip.has("incurredOn")) {
      if (written === "") fail("incurredOn", "Date incurred is missing");
      else if (!isDate(written)) fail("incurredOn", `Date incurred ${quote(written)} is not a date; write it like 2026-12-20`);
      else if (written > today) problems.push({ severity: "warning", line, field: "incurredOn", message: `Date incurred ${written} is in the future` });
    }
    const note = text("note") === "" ? "" : required("note");

    if (carrier !== "" && reference !== "") {
      const key = billKey(carrier, reference);
      const earlier = billed?.get(key);
      if (earlier !== undefined) fail("reference", `Carrier reference ${quote(reference)} was already billed in ${earlier}`);
      const lines = references.get(key);
      if (lines) lines.push(line);
      else references.set(key, [line]);
    }
    const failed = problems.slice(before).some(({ severity }) => severity === "error");
    if (!failed && site && code && currency && quantity && unitRate && amount) {
      good.push({
        line,
        charge: {
          site, bol, carrier, reference, code, codeAsWritten,
          quantity: formatDecimal(quantity), unitRate: formatDecimal(unitRate, 2), amount: formatDecimal(amount, 2),
          currency, incurredOn, note,
        },
      });
    }
  }

  const repeated = new Set<number>();
  for (const [key, lines] of references) {
    if (lines.length < 2) continue;
    const [, reference] = JSON.parse(key) as [string, string];
    for (const line of lines) {
      repeated.add(line);
      const others = lines.slice(0, 6).filter((other) => other !== line).slice(0, 5);
      const shown = others.join(", ") + (lines.length > 6 ? ", ..." : "");
      problems.push({ severity: "error", line, field: "reference", message: `Carrier reference ${quote(reference)} is also on row ${shown}; one of them is a duplicate` });
    }
  }
  const unique = good.filter(({ line }) => !repeated.has(line));

  // Same charge under a second reference: allowed, because it can be true, but worth a look.
  const alike = new Map<string, number>();
  for (const { line, charge: { carrier, site, bol, code, incurredOn, amount } } of unique) {
    const key = JSON.stringify([carrier, site, bol.toUpperCase(), code, incurredOn, amount]);
    const first = alike.get(key);
    if (first === undefined) alike.set(key, line);
    else problems.push({ severity: "warning", line, field: "amount", message: `Looks like row ${first} billed again: same shipment, charge, date and amount under a different reference` });
  }
  problems.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  return { charges: unique.map(({ charge }) => charge), problems };
}

export function hasErrors(problems: readonly Problem[]): boolean {
  return problems.some(({ severity }) => severity === "error");
}

// ------------------------------------------------------------------- JSON

export const JSON_FORMAT = "idocsheet.charges/1";

/** The neutral form other systems import. Every value is text, so no reader can round it. */
export function toJson(charges: readonly Charge[], source: string): string {
  return `${JSON.stringify({ format: JSON_FORMAT, source, charges }, null, 2)}\n`;
}

const rawJson = object({
  format: oneOf(JSON_FORMAT),
  source: string(),
  charges: array(object({
    site: string(), bol: string(), carrier: string(), reference: string(), code: string(), codeAsWritten: string(),
    quantity: string(), unitRate: string(), amount: string(), currency: string(), incurredOn: string(), note: string(),
  })),
});

/** Reads what `toJson` wrote. Lines count charges, from 1. */
export function fromJson(text: string, file = "charges.json"): RawCharge[] {
  return parseJson(rawJson, text, { file }).charges.map(({ code: _, codeAsWritten, ...values }, index) => ({
    line: index + 1,
    values: { ...values, code: codeAsWritten },
  }));
}
