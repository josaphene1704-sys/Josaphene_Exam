// Reading a client expense report (spec.md §3.4 step 1, architecture.md §2.3): CSV, Excel or PDF
// in any layout → rows of text cells, each with its row number in the file (a PDF: its line
// number). Code only: no model, no database. The model later maps these rows to expense lines
// (lib/normalize.ts).
//
// - Limits (architecture.md §6.3): 10MB per file, 5,000 rows with content.
// - Every cell becomes text as the client sees it: dates of Excel cells as yyyy-mm-dd, numbers
//   with their display format ("₪1,740.00"), so the code can later check every value the model
//   returns against the row it came from.
// - CSV: comma, semicolon or tab, UTF-8 or Windows-1255 (Hebrew Excel exports). Read here, not by
//   the Excel library, so "06/11/2026" stays text and is never turned into a US date.
// - PDF: its text layer, line by line (lib/pdfText.ts). A scan with no text is refused.
import * as XLSX from "xlsx";
import { pdfLines } from "./pdfText";
import { fileKind, MAX_FILE_BYTES, MAX_ROWS, SheetError, type SheetRow } from "./reportFiles";

export { SheetError, type SheetErrorCode } from "./reportFiles";

export const MAX_CELL_CHARS = 300;

/** UTF-8 when it is valid UTF-8, else Windows-1255 (Hebrew Windows). The BOM is dropped. */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1255").decode(bytes);
  }
  return text.replace(/^\uFEFF/, "");
}

/** The separator of the first lines: the one found most often outside quotes. */
function delimiterOf(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 5);
  let best = ",";
  let bestCount = 0;
  for (const d of [",", ";", "\t"]) {
    let count = 0;
    for (const line of lines) {
      let quoted = false;
      for (const ch of line) {
        if (ch === '"') quoted = !quoted;
        else if (ch === d && !quoted) count++;
      }
    }
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

/** CSV records → cells. Quoted fields may hold the separator, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  let body = text;
  let delimiter: string;
  const sep = /^sep=(.)\r?\n/i.exec(body); // Excel's "sep=;" first line
  if (sep) {
    delimiter = sep[1];
    body = "\n" + body.slice(sep[0].length); // keeps the row numbers of the file
  } else {
    delimiter = delimiterOf(body);
  }
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** An Excel cell as the client sees it. Dates as yyyy-mm-dd (read as UTC: no time zone shift). */
function cellText(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.v === undefined || cell.v === null) return "";
  if (cell.t === "d" && cell.v instanceof Date) {
    const d = cell.v;
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  return cell.w ?? String(cell.v);
}

const ZIP = [0x50, 0x4b, 0x03, 0x04]; // .xlsx
const OLE = [0xd0, 0xcf, 0x11, 0xe0]; // .xls (Excel 97-2003)
const startsWith = (bytes: Uint8Array, sig: number[]) => sig.every((b, i) => bytes[i] === b);

/**
 * The first sheet of an Excel file, row by row, keeping the file's row numbers. Only a real
 * Excel file is parsed: the library also reads text, HTML and other formats, which are refused.
 */
function readWorkbook(bytes: Uint8Array, kind: "xlsx" | "xls"): { first: number; grid: string[][] } {
  if (!startsWith(bytes, kind === "xlsx" ? ZIP : OLE)) throw new SheetError("UNREADABLE_FILE");
  let wb: XLSX.WorkBook;
  try {
    // sheetRows: stop reading far past the limit (blank rows included), so a huge sheet is refused, not parsed
    wb = XLSX.read(bytes, { type: "array", cellDates: true, UTC: true, sheetRows: MAX_ROWS * 2 + 1 });
  } catch {
    throw new SheetError("UNREADABLE_FILE");
  }
  const ws = wb.SheetNames.length > 0 ? wb.Sheets[wb.SheetNames[0]] : undefined;
  if (!ws?.["!ref"]) throw new SheetError("EMPTY_FILE");
  const full = XLSX.utils.decode_range(ws["!fullref"] ?? ws["!ref"]);
  if (full.e.r - full.s.r + 1 > MAX_ROWS * 2) throw new SheetError("TOO_MANY_ROWS");
  const range = XLSX.utils.decode_range(ws["!ref"]);
  const grid: string[][] = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const cells: string[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      cells.push(cellText(ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined));
    }
    grid.push(cells);
  }
  return { first: range.s.r + 1, grid };
}

/**
 * A CSV or Excel file → its rows with content. Blank rows are skipped, the row numbers stay those
 * of the file. Throws SheetError: unsupported, too large, too many rows, unreadable or empty.
 */
export function readSheet(bytes: Uint8Array, fileName: string): SheetRow[] {
  const kind = fileKind(fileName);
  if (!kind || kind === "pdf") throw new SheetError("UNSUPPORTED_FILE");
  if (bytes.byteLength > MAX_FILE_BYTES) throw new SheetError("FILE_TOO_LARGE");
  const { first, grid } = kind === "csv" ? { first: 1, grid: parseCsv(decodeText(bytes)) } : readWorkbook(bytes, kind);
  return toRows(first, grid);
}

/** Any report file (CSV, Excel or PDF) → its rows with content. The same errors as readSheet, and SCANNED_PDF. */
export async function readReport(bytes: Uint8Array, fileName: string): Promise<SheetRow[]> {
  if (fileKind(fileName) !== "pdf") return readSheet(bytes, fileName);
  if (bytes.byteLength > MAX_FILE_BYTES) throw new SheetError("FILE_TOO_LARGE");
  return toRows(1, await pdfLines(bytes));
}

function toRows(first: number, grid: string[][]): SheetRow[] {
  const rows: SheetRow[] = [];
  for (const [i, raw] of grid.entries()) {
    const cells = raw.map((c) => c.replace(/\s+/g, " ").trim().slice(0, MAX_CELL_CHARS));
    while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
    if (cells.length === 0) continue;
    rows.push({ row: first + i, cells });
    if (rows.length > MAX_ROWS) throw new SheetError("TOO_MANY_ROWS");
  }
  if (rows.length === 0) throw new SheetError("EMPTY_FILE");
  return rows;
}
