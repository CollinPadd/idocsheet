import { readFileSync } from "node:fs";
import { object, parseJson, string } from "caretparse";
import type { Charge, ChargeBook, RawCharge } from "./charges.ts";
import type { Idoc, Segment } from "./flat.ts";
import type { Layout } from "./layout.ts";
import { InputError, type Problem, quote } from "./problem.ts";

const partners = object({ MANDT: string(), SNDPOR: string(), SNDPRT: string(), SNDPRN: string(), RCVPOR: string(), RCVPRT: string(), RCVPRN: string() });

export type Partners = Readonly<Record<string, string>>;

export function loadPartners(path: string | URL = new URL("../data/partners.json", import.meta.url)): Partners {
  return parseJson(partners, readFileSync(path, "utf8"), { file: "partners.json" });
}

export interface IdocOptions {
  readonly partners: Partners;
  readonly createdAt: Date;
  /** IDoc numbers count up from here. Default 1. */
  readonly firstNumber?: number;
}

/** Makes one IDoc per shipment and carrier, in the order they first appear. */
export function toIdocs(layout: Layout, charges: readonly Charge[], options: IdocOptions): Idoc[] {
  const { partners: ends, createdAt, firstNumber = 1 } = options;
  if (charges.length === 0) throw new InputError("there are no charges to send");
  const stamp = createdAt.toISOString().replace(/[-:T]/g, "");
  const shipments = new Map<string, Charge[]>();
  for (const charge of charges) {
    const key = JSON.stringify([charge.site, charge.bol, charge.carrier]);
    const list = shipments.get(key);
    if (list) list.push(charge);
    else shipments.set(key, [charge]);
  }
  return [...shipments.values()].map((list, index) => ({
    control: {
      TABNAM: "EDI_DC40",
      ...ends,
      DOCNUM: String(firstNumber + index).padStart(16, "0"),
      DIRECT: "2",
      IDOCTYP: layout.basicType,
      MESTYP: layout.messageType,
      CREDAT: stamp.slice(0, 8),
      CRETIM: stamp.slice(8, 14),
    },
    segments: [{
      name: "Z1FCSHP",
      fields: { SITE: list[0]?.site ?? "", BOLNR: list[0]?.bol ?? "", CARRIER: list[0]?.carrier ?? "" },
      children: list.map((charge): Segment => ({
        name: "Z1FCCHG",
        fields: {
          CHGREF: charge.reference,
          CHGCODE: charge.code,
          CARCODE: charge.codeAsWritten,
          CHGQTY: charge.quantity,
          CHGRATE: charge.unitRate,
          CHGAMT: charge.amount,
          CURCY: charge.currency,
          INCDT: charge.incurredOn.replaceAll("-", ""),
          CHGTXT: charge.note,
        },
        children: [],
      })),
    }],
  }));
}

/** Turns IDocs back into rows, which then go through the same rules as a sheet. */
export function fromIdocs(idocs: readonly Idoc[], book: ChargeBook): RawCharge[] {
  const rows: RawCharge[] = [];
  for (const { segments } of idocs) {
    for (const shipment of segments) {
      for (const { fields, line = rows.length + 1 } of shipment.children) {
        const get = (name: string): string => fields[name] ?? "";
        const problems: Problem[] = [];
        const carrier = shipment.fields["CARRIER"] ?? "";
        const written = get("CARCODE");
        const meaning = written === "" ? undefined : book.resolve(carrier, written);
        if (meaning !== undefined && get("CHGCODE") !== "" && meaning !== get("CHGCODE")) {
          problems.push({ severity: "error", line, field: "code", message: `CHGCODE is ${quote(get("CHGCODE"))}, but the carrier's code ${quote(written)} means ${meaning}` });
        }
        const day = get("INCDT");
        rows.push({
          line,
          problems,
          values: {
            site: shipment.fields["SITE"] ?? "",
            bol: shipment.fields["BOLNR"] ?? "",
            carrier,
            reference: get("CHGREF"),
            code: written === "" ? get("CHGCODE") : written,
            quantity: get("CHGQTY"),
            unitRate: get("CHGRATE"),
            amount: get("CHGAMT"),
            currency: get("CURCY"),
            incurredOn: /^0*$/.test(day) ? "" : day.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3"),
            note: get("CHGTXT"),
          },
        });
      }
    }
  }
  if (rows.length === 0) throw new InputError("there are no charges in this file");
  return rows;
}
