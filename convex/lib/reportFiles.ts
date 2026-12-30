// Client expense report files: the limits, names and read errors (architecture.md §6.3, ADR-31).
// No library here, so mutations can use it without the readers (lib/spreadsheet.ts, lib/pdfText.ts,
// Node actions only).

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_ROWS = 5000;

export type FileKind = "csv" | "xlsx" | "xls" | "pdf";

/** One row with content. `row`: 1-based, as the client sees it in the file. */
export type SheetRow = { row: number; cells: string[] };

/** The file kind by its extension; null = not a supported report. */
export function fileKind(fileName: string): FileKind | null {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName.trim())?.[1]?.toLowerCase();
  return ext === "csv" || ext === "xlsx" || ext === "xls" || ext === "pdf" ? ext : null;
}

export type SheetErrorCode =
  | "UNSUPPORTED_FILE"
  | "FILE_TOO_LARGE"
  | "TOO_MANY_ROWS"
  | "UNREADABLE_FILE"
  | "EMPTY_FILE"
  | "SCANNED_PDF"; // a PDF with no text layer (a scan): refused, never sent to the model as an image

export class SheetError extends Error {
  constructor(readonly code: SheetErrorCode) {
    super(code);
    this.name = "SheetError";
  }
}

/** "nova-report.XLSX" and "nova-report.csv" are the same report in two formats. */
export function reportBaseName(fileName: string): string {
  return fileName.trim().toLowerCase().replace(/\.[a-z0-9]+$/, "");
}
