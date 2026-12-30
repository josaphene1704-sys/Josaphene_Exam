// Writes the synthetic raw client reports (evals/rawReports.ts) to data/reconciliation/raw/.
//
//   node evals/writeRawReports.ts
//   powershell -ExecutionPolicy Bypass -File evals/reportToPdf.ps1   # Windows + Excel: HELIX → PDF
//
// Run again only when data/reconciliation/expense_lines.json changes. The files are committed:
// they are what evals:recon uploads, and what a person can upload on the reconciliation screen.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRawReports, type ExpenseLineJson, type TravelerJson } from "./rawReports.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = <T>(...path: string[]) => JSON.parse(readFileSync(join(ROOT, ...path), "utf8")) as T;

const lines = read<ExpenseLineJson[]>("data", "reconciliation", "expense_lines.json");
const travelers = read<TravelerJson[]>("data", "travelers.json");
const dir = join(ROOT, "data", "reconciliation", "raw");
mkdirSync(dir, { recursive: true });
for (const file of buildRawReports(lines, travelers)) {
  writeFileSync(join(dir, file.fileName), file.bytes);
  console.log(`${file.fileName}  ${file.bytes.byteLength} bytes`);
}
