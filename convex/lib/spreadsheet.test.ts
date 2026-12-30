import { describe, expect, test } from "vitest";
import * as XLSX from "xlsx";
import { MAX_FILE_BYTES, MAX_ROWS, fileKind, reportBaseName } from "./reportFiles";
import { SheetError, decodeText, parseCsv, readSheet } from "./spreadsheet";

function xlsx(rows: unknown[][], format?: (ws: XLSX.WorkSheet) => void): Uint8Array {
  const ws = XLSX.utils.aoa_to_sheet(rows, { cellDates: true, UTC: true } as XLSX.AOA2SheetOpts);
  format?.(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Report");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

const text = (s: string) => new TextEncoder().encode(s);

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof SheetError) return error.code;
    throw error;
  }
  return undefined;
}

describe("fileKind and the report name", () => {
  test("CSV, Excel and PDF only", () => {
    expect(fileKind("report.CSV")).toBe("csv");
    expect(fileKind("report.xlsx")).toBe("xlsx");
    expect(fileKind("old.xls")).toBe("xls");
    expect(fileKind("report.pdf")).toBe("pdf");
    expect(fileKind("report.docx")).toBeNull();
    expect(fileKind("no-extension")).toBeNull();
  });

  test("the same report in another format has the same base name", () => {
    expect(reportBaseName("Galil-Report-2026-11.csv")).toBe(reportBaseName("galil-report-2026-11.XLSX"));
  });
});

describe("CSV", () => {
  test("comma, semicolon or tab; quoted separators, quotes and line breaks", () => {
    expect(parseCsv('a,"b,c","say ""hi"""\n1,2,3')).toEqual([
      ["a", "b,c", 'say "hi"'],
      ["1", "2", "3"],
    ]);
    expect(parseCsv("a;b;c\r\n1;2,5;3")).toEqual([
      ["a", "b", "c"],
      ["1", "2,5", "3"],
    ]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsv('a,"two\nlines"\n1,2')).toEqual([
      ["a", "two\nlines"],
      ["1", "2"],
    ]);
  });

  test("Excel's sep= line sets the separator and keeps the row numbers", () => {
    const rows = readSheet(text("sep=;\nDate;Amount\n06/11/2026;1,740"), "r.csv");
    expect(rows).toEqual([
      { row: 2, cells: ["Date", "Amount"] },
      { row: 3, cells: ["06/11/2026", "1,740"] },
    ]);
  });

  test("dates stay as written, blank rows are skipped with the row numbers kept", () => {
    const rows = readSheet(text('\uFEFFתאריך,סכום\n\n06/11/2026,"₪3,288"\n'), "r.csv");
    expect(rows).toEqual([
      { row: 1, cells: ["תאריך", "סכום"] },
      { row: 3, cells: ["06/11/2026", "₪3,288"] },
    ]);
  });

  test("UTF-8, or Windows-1255 when it is not UTF-8", () => {
    expect(decodeText(text("\uFEFFשלום"))).toBe("שלום");
    // "שלום" in Windows-1255
    expect(decodeText(new Uint8Array([0xf9, 0xec, 0xe5, 0xed]))).toBe("שלום");
  });
});

describe("Excel", () => {
  test("dates as yyyy-mm-dd, numbers as displayed, the file's row numbers", () => {
    const bytes = xlsx(
      [["Travel expenses, November 2026"], [], ["שם", "תאריך", "סכום"], ["יואב לוי", new Date(Date.UTC(2026, 10, 6)), 1740]],
      (ws) => {
        ws.C4.z = '"₪"#,##0.00';
        ws.B4.z = "dd/mm/yyyy";
      },
    );
    expect(readSheet(bytes, "r.xlsx")).toEqual([
      { row: 1, cells: ["Travel expenses, November 2026"] },
      { row: 3, cells: ["שם", "תאריך", "סכום"] },
      { row: 4, cells: ["יואב לוי", "2026-11-06", "₪1,740.00"] },
    ]);
  });

  test("long cells are cut, spaces collapsed", () => {
    const rows = readSheet(xlsx([["a   b", "x".repeat(1000)]]), "r.xlsx");
    expect(rows[0].cells[0]).toBe("a b");
    expect(rows[0].cells[1]).toHaveLength(300);
  });

  test("not a real Excel file (text, a broken zip, a CSV named .xls) → UNREADABLE_FILE", () => {
    expect(codeOf(() => readSheet(text("Date,Amount\n1,2"), "r.xlsx"))).toBe("UNREADABLE_FILE");
    expect(codeOf(() => readSheet(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), "r.xlsx"))).toBe("UNREADABLE_FILE");
    expect(codeOf(() => readSheet(text("Date,Amount\n1,2"), "r.xls"))).toBe("UNREADABLE_FILE");
  });
});

describe("limits", () => {
  test("unsupported file", () => {
    expect(codeOf(() => readSheet(text("x"), "r.docx"))).toBe("UNSUPPORTED_FILE");
    expect(codeOf(() => readSheet(text("%PDF-1.7"), "r.pdf"))).toBe("UNSUPPORTED_FILE"); // PDFs go through readReport
  });

  test("over 10MB", () => {
    expect(codeOf(() => readSheet(new Uint8Array(MAX_FILE_BYTES + 1), "r.csv"))).toBe("FILE_TOO_LARGE");
  });

  test("over 5,000 rows with content (CSV and Excel)", () => {
    const csv = Array.from({ length: MAX_ROWS + 1 }, (_, i) => `row ${i},1`).join("\n");
    expect(codeOf(() => readSheet(text(csv), "r.csv"))).toBe("TOO_MANY_ROWS");
    const sheet = Array.from({ length: MAX_ROWS + 1 }, (_, i) => [`row ${i}`, 1]);
    expect(codeOf(() => readSheet(xlsx(sheet), "r.xlsx"))).toBe("TOO_MANY_ROWS");
    expect(readSheet(text(csv.split("\n").slice(0, MAX_ROWS).join("\n")), "r.csv")).toHaveLength(MAX_ROWS);
  });

  test("an empty file", () => {
    expect(codeOf(() => readSheet(text("\n\n , \n"), "r.csv"))).toBe("EMPTY_FILE");
  });
});
