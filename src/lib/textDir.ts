// Direction of a client's text, for display. The UI is Hebrew (right to left), but a client
// may write in English: shown right to left, its punctuation lands on the wrong side.
// More Hebrew letters than Latin ones → rtl. So an English email that names a Hebrew-named
// traveler stays ltr, and a Hebrew message with flight codes (LY 101, TLV) stays rtl.
// No letters at all (empty box) → rtl, like the rest of the screen.

const HEBREW = /[\u0590-\u05FF]/g;
const LATIN = /[A-Za-z]/g;

export function textDir(text: string): "rtl" | "ltr" {
  const hebrew = text.match(HEBREW)?.length ?? 0;
  const latin = text.match(LATIN)?.length ?? 0;
  return latin > hebrew ? "ltr" : "rtl";
}
