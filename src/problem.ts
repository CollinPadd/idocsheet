/** One thing wrong with the input, in words the person fixing it can use. */
export interface Problem {
  readonly severity: "error" | "warning";
  /** Sheet row or file line, one-based. */
  readonly line?: number;
  /** Column key in the sheet, when one cell is to blame. */
  readonly field?: string;
  readonly message: string;
}

/** Input that cannot be used at all. `problems` says why, one entry each. */
export class InputError extends Error {
  readonly problems: readonly Problem[];

  constructor(problems: readonly Problem[] | string) {
    const list: readonly Problem[] = typeof problems === "string" ? [{ severity: "error", message: problems }] : problems;
    super(describe(list));
    this.name = "InputError";
    this.problems = list;
  }
}

const SHOWN = 20;

export function describe(problems: readonly Problem[], unit = "line"): string {
  const lines = problems.slice(0, SHOWN).map(({ line, severity, message }) => {
    const where = line === undefined ? "" : `${unit} ${line}: `;
    return `${severity === "warning" ? "warning: " : ""}${where}${message}`;
  });
  if (problems.length > SHOWN) lines.push(`...and ${problems.length - SHOWN} more`);
  return lines.join("\n");
}

/** Shows untrusted text on one line: control characters escaped, long text cut. */
export function quote(text: string): string {
  const cut = text.length > 60 ? `${text.slice(0, 57)}...` : text;
  return `"${cut.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
}
