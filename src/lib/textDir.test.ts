import { describe, expect, test } from "vitest";
import { textDir } from "./textDir";

describe("textDir", () => {
  test("English → ltr, Hebrew → rtl", () => {
    expect(textDir("Hello, Please arrange London Jan 18–21. Hotel in Mayfair.")).toBe("ltr");
    expect(textDir("היי, צריך טיסה ללונדון ב-11.1 בבוקר.")).toBe("rtl");
  });

  test("an English email with a Hebrew name stays ltr", () => {
    expect(textDir("Hi שרה כהן,\nHere are three options for your trip to London.")).toBe("ltr");
  });

  test("a Hebrew message with flight codes stays rtl", () => {
    expect(textDir("אפשרות 1: LY 101, TLV→LON, 11.1 06:30, ישירה")).toBe("rtl");
  });

  test("no letters → rtl, like the rest of the screen", () => {
    expect(textDir("")).toBe("rtl");
    expect(textDir("12/1 – 14/1")).toBe("rtl");
  });
});
