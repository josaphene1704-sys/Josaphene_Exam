// PDF reports (spec.md §3.4: "Excel, CSV או PDF"). The HELIX report is a real Excel "Save as PDF"
// of a right-to-left Hebrew sheet (evals/reportToPdf.ps1).
import { describe, expect, test } from "vitest";
import helixPdf from "../../data/reconciliation/raw/helix-expense-report-2026-11.pdf?inline";
import { MAX_FILE_BYTES, SheetError } from "./reportFiles";
import { readReport } from "./spreadsheet";

const bytesOfDataUrl = (dataUrl: string) => Uint8Array.from(atob(dataUrl.split(",")[1]), (c) => c.charCodeAt(0));

/** A one-page PDF with no text at all: what a scanned report looks like to the code. */
const NO_TEXT_PDF = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (error) {
    if (error instanceof SheetError) return error.code;
    throw error;
  }
  return undefined;
}

describe("a PDF report made by Excel (Hebrew, right to left)", () => {
  test("one row per line, in reading order: header, then the 10 expense lines", async () => {
    const rows = await readReport(bytesOfDataUrl(helixPdf), "helix.pdf");
    expect(rows.map((r) => r.row)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(rows[0].cells[0]).toBe("שם הנוסע");
    expect(rows[0].cells.at(-1)).toBe('סכום בש"ח');
    // Hebrew words in reading order, a Latin run kept left to right, the amount its own cell
    expect(rows[1].cells[0]).toBe("יונתן ברק");
    expect(rows[1].cells.join(" | ")).toContain("מלון Meridian Stays לונדון, 3 לילות");
    expect(rows[1].cells.join(" | ")).toContain("7/11/2026");
    expect(rows[1].cells.at(-1)).toBe("1710");
    expect(rows[5].cells[0]).toBe("Laura Chen");
  });
});

describe("PDFs that are refused", () => {
  test("a scan (no text layer) → SCANNED_PDF: never sent to the model as an image", async () => {
    expect(await codeOf(readReport(NO_TEXT_PDF, "scan.pdf"))).toBe("SCANNED_PDF");
  });

  test("not a PDF, or a broken one → UNREADABLE_FILE", async () => {
    expect(await codeOf(readReport(new TextEncoder().encode("Date,Amount\n1,2"), "r.pdf"))).toBe("UNREADABLE_FILE");
    expect(await codeOf(readReport(new TextEncoder().encode("%PDF-1.7\ngarbage"), "r.pdf"))).toBe("UNREADABLE_FILE");
  });

  test("over 10MB", async () => {
    expect(await codeOf(readReport(new Uint8Array(MAX_FILE_BYTES + 1), "r.pdf"))).toBe("FILE_TOO_LARGE");
  });
});
