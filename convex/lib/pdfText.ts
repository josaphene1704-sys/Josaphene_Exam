// A PDF client report → its lines of text, each split into cells (spec.md §3.4: "Excel, CSV או
// PDF", ADR-31). Code only: the text layer is read with pdf.js (unpdf); the file is never sent to
// the model. A PDF with no text (a scan) is refused: as an image it would reach the model before
// the code could remove card and passport numbers (spec.md §6.4).
//
// - Lines: text items on the same baseline, top to bottom, page after page.
// - Cells: a gap wider than a space (0.3 of the font size; a space is about 0.28) starts a new
//   cell, so a card number and the date next to it stay apart and the PII scrubber sees the card
//   alone. A narrower gap is a space inside the cell.
// - Hebrew: pdf.js already turns each item into reading order. A report that is mostly Hebrew is
//   right to left, so its items are read from right to left, and a run of Latin words inside it
//   (a hotel name, a route) is put back left to right.
import { getDocumentProxy } from "unpdf";
import { MAX_ROWS, SheetError } from "./reportFiles";

export const MAX_PDF_PAGES = 200;
/** Fewer letters and digits than this in the whole file: a scan, not a text PDF. */
const MIN_TEXT_CHARS = 20;

type Item = { str: string; x: number; y: number; width: number; size: number };

const HEBREW = /[\u05D0-\u05EA]/g;
const LATIN = /[A-Za-z]/g;
const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;

/** The items of one line in reading order. */
function readingOrder(items: Item[], rtl: boolean): Item[] {
  const byX = [...items].sort((a, b) => (rtl ? b.x - a.x : a.x - b.x));
  if (!rtl) return byX;
  // Right to left: a run of Latin items ("Meridian" "Stays") is read left to right
  const out: Item[] = [];
  let run: Item[] = [];
  const flush = () => {
    out.push(...run.reverse());
    run = [];
  };
  for (const item of byX) {
    if (count(item.str, LATIN) > 0 && count(item.str, HEBREW) === 0) run.push(item);
    else {
      flush();
      out.push(item);
    }
  }
  flush();
  return out;
}

/** One line → cells: a wide gap starts a new cell, a small one is a space. */
function cellsOf(items: Item[], rtl: boolean): string[] {
  const cells: string[] = [];
  let cell = "";
  let prev: Item | null = null;
  for (const item of readingOrder(items, rtl)) {
    if (prev) {
      // The gap in reading order (right to left: from this item's right edge to the previous left edge)
      const gap = rtl ? prev.x - (item.x + item.width) : item.x - (prev.x + prev.width);
      const font = Math.max(prev.size, item.size, 1);
      if (gap > font * 0.3 || gap < -font * 2) {
        cells.push(cell);
        cell = "";
      } else if (gap > font * 0.1) cell += " ";
    }
    cell += item.str;
    prev = item;
  }
  cells.push(cell);
  return cells.map((c) => c.trim()).filter((c, i, all) => c !== "" || i < all.length - 1);
}

/**
 * The text lines of a PDF, as cells. Throws SheetError: UNREADABLE_FILE (not a PDF, broken or
 * encrypted), SCANNED_PDF (no text), TOO_MANY_ROWS (too many pages or lines), EMPTY_FILE.
 */
export async function pdfLines(bytes: Uint8Array): Promise<string[][]> {
  if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
    throw new SheetError("UNREADABLE_FILE"); // "%PDF"
  }
  let pages: Item[][];
  try {
    // A copy: pdf.js takes over the buffer it is given
    const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
    if (pdf.numPages > MAX_PDF_PAGES) throw new SheetError("TOO_MANY_ROWS");
    pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const content = await (await pdf.getPage(p)).getTextContent();
      const items: Item[] = [];
      for (const it of content.items) {
        if (!("str" in it) || it.str.trim() === "") continue;
        const [a, b, , , x, y] = it.transform as number[];
        items.push({ str: it.str, x, y, width: it.width, size: Math.hypot(a, b) });
      }
      pages.push(items);
    }
  } catch (error) {
    if (error instanceof SheetError) throw error;
    throw new SheetError("UNREADABLE_FILE");
  }

  const all = pages.flat().map((i) => i.str).join("");
  if (count(all, /[\p{L}\p{N}]/gu) < MIN_TEXT_CHARS) throw new SheetError(pages.length > 0 ? "SCANNED_PDF" : "EMPTY_FILE");
  const rtl = count(all, HEBREW) > count(all, LATIN);

  const lines: string[][] = [];
  for (const items of pages) {
    // Top to bottom: items within half a font size of a baseline are one line
    const sorted = [...items].sort((a, b) => b.y - a.y);
    let line: Item[] = [];
    for (const item of sorted) {
      if (line.length > 0 && Math.abs(line[0].y - item.y) > Math.max(line[0].size, 1) / 2) {
        lines.push(cellsOf(line, rtl));
        line = [];
      }
      line.push(item);
    }
    if (line.length > 0) lines.push(cellsOf(line, rtl));
    if (lines.length > MAX_ROWS) throw new SheetError("TOO_MANY_ROWS");
  }
  return lines;
}
