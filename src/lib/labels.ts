// Hebrew labels for values that are stored in English (convex/schema.ts).
import type { Doc } from "@/convex/_generated/dataModel";

export const ROLE_LABELS: Record<Doc<"staff">["role"], string> = {
  agent: "סוכן/ת",
  on_call: "תורן/ית",
  accountant: "הנהלת חשבונות",
  manager: "מנהל/ת מרכז השירות",
  admin: "מנהל/ת מערכת",
};

export const OFFICE_LABELS: Record<Doc<"staff">["office"], string> = {
  tel_aviv: "תל אביב",
  haifa: "חיפה",
};
