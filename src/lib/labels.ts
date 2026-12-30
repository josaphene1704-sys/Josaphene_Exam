// Hebrew labels for values that are stored in English (convex/schema.ts), and the badge tone of
// each status (the design system, ADR-36).
import type { Doc } from "@/convex/_generated/dataModel";

/**
 * Subdued badge colors (ADR-36): a light fill, a dark text and a thin border of the same hue.
 * success = compliant / approved · warning = minor exception / needs a look · danger = policy
 * exception / financial mismatch · ai = the system is working · review = waits for a person.
 */
export const TONE_CLASSES = {
  neutral: "border-slate-200 bg-slate-50 text-slate-600",
  success: "border-emerald-200 bg-emerald-50 text-emerald-700",
  warning: "border-amber-200 bg-amber-50 text-amber-700",
  danger: "border-rose-200 bg-rose-50 text-rose-700",
  ai: "border-indigo-200 bg-indigo-50 text-indigo-700",
  review: "border-teal-200 bg-teal-50 text-teal-700",
} as const;

export type Tone = keyof typeof TONE_CLASSES;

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

type Request = Doc<"travel_requests">;
type Option = Doc<"proposals">["options"][number];

export const STATUS_LABELS: Record<Request["status"], string> = {
  received: "התקבלה, בעיבוד",
  drafting: "בונה הצעה",
  needs_clarification: "חסרים פרטים",
  pending_review: "ממתינה לאישור",
  approved: "אושרה",
  sent: "נשלחה",
  rejected: "נדחתה",
  needs_manual: "לטיפול ידני",
};

export const STATUS_TONES: Record<Request["status"], Tone> = {
  received: "ai",
  drafting: "ai",
  needs_clarification: "warning",
  pending_review: "review",
  approved: "success",
  sent: "success",
  rejected: "neutral",
  needs_manual: "danger",
};

export const CHANNEL_LABELS: Record<Request["channel"], string> = {
  email: "מייל",
  whatsapp: "וואטסאפ",
  manual: "הוזן ידנית",
};

export const INTENT_LABELS: Record<NonNullable<Request["intent"]>, string> = {
  new_request: "בקשת נסיעה חדשה",
  change: "שינוי בהזמנה קיימת",
  cancel: "ביטול הזמנה",
  other: "אחר",
};

/** The three levels of spec.md §3.2. */
export const COMPLIANCE_LABELS: Record<Option["compliance"], string> = {
  green: "תואם נוהל",
  yellow: "חריגה קלה, מותרת באישור",
  red: "חריגה מהנוהל, דורשת אישור",
};

export const COMPLIANCE_TONES: Record<Option["compliance"], Tone> = {
  green: "success",
  yellow: "warning",
  red: "danger",
};

/** Missing trip details (convex/lib/dates.ts RequiredField). */
export const FIELD_LABELS: Record<string, string> = {
  destination: "יעד",
  departDate: "תאריך יציאה",
  returnDate: "תאריך חזרה",
};

export const CABIN_LABELS: Record<NonNullable<Doc<"flights_hotels">["cabin"]>, string> = {
  economy: "תיירות",
  premium_economy: "פרימיום אקונומי",
  business: "עסקים",
};

export const PII_LABELS: Record<Request["piiRemoved"][number], string> = {
  card: "פרטי כרטיס אשראי",
  passport: "מספר דרכון",
  national_id: "מספר תעודת זהות",
};

// ---------- the on-call screen (component 2) ----------

type Ticket = Doc<"change_tickets">;

export const TICKET_STATUS_LABELS: Record<Ticket["status"], string> = {
  open: "פתוחה",
  in_progress: "בטיפול",
  resolved: "טופלה",
};

export const TICKET_STATUS_TONES: Record<Ticket["status"], Tone> = {
  open: "warning",
  in_progress: "review",
  resolved: "neutral",
};

export const ACTION_LABELS: Record<Ticket["requestedAction"], string> = {
  change_date: "שינוי תאריך",
  cancel: "ביטול",
  alternative_flight: "טיסה חלופית",
  hotel_night: "לילה במלון",
  other: "אחר",
};

export const ESCALATION_LABELS: Record<NonNullable<Ticket["escalationReason"]>, string> = {
  emergency: "מילת חירום",
  failed_verification: "אימות נכשל פעמיים",
};

export const BOOKING_STATUS_LABELS: Record<Doc<"bookings">["status"], string> = {
  active: "פעילה",
  changed: "שונתה",
  cancelled: "בוטלה",
};

export const DELIVERY_LABELS: Record<NonNullable<Doc<"night_messages">["delivery"]>["status"], string> = {
  simulated: "שליחה מדומה",
  queued: "בתור לשליחה",
  accepted: "נשלחה",
  failed: "השליחה נכשלה",
};

export const CONVERSATION_STATE_LABELS: Record<Doc<"night_conversations">["state"], string> = {
  awaiting_verification: "ממתין לאימות",
  verified: "מאומת",
  ticket_open: "פנייה פתוחה לתורן",
  completed: "הושלם",
};

/** Policy rule keys (convex/schema.ts policyRules) as the on-call agent reads them. */
export const POLICY_RULE_LABELS: Record<string, string> = {
  defaultCabin: "מחלקת ברירת מחדל",
  businessAllowedAboveFlightHours: "מחלקת עסקים לפי משך טיסה",
  maxFlightPrice: "מחיר מרבי לטיסה",
  maxFlightPriceBusiness: "מחיר מרבי במחלקת עסקים",
  flightRouting: "טיסה ישירה או עם עצירה",
  maxLayoverHours: "עצירת ביניים מרבית",
  preferredAirlines: "חברות תעופה מועדפות",
  hotelMaxNightly: "מחיר מרבי ללילה במלון",
  hotelStars: "דירוג מלון",
  preferredHotelChains: "רשתות מלונות מועדפות",
  approvalRequiredAbove: "סכום שמחייב אישור",
};

// ---------- the reconciliation screen (component 3) ----------

type Run = Doc<"recon_runs">;
type Discrepancy = Doc<"discrepancies">;

export const RUN_STATUS_LABELS: Record<Run["status"], string> = {
  queued: "בתור",
  normalizing: "קורא את דוחות הלקוח",
  matching: "מתאים שורות",
  explaining: "מנסח הסברים",
  pending_review: "ממתין לבדיקה",
  approved: "אושר",
  sent: "נשלח ללקוח",
  superseded: "הוחלפה בריצה חדשה",
};

export const RUN_STATUS_TONES: Record<Run["status"], Tone> = {
  queued: "ai",
  normalizing: "ai",
  matching: "ai",
  explaining: "ai",
  pending_review: "review",
  approved: "success",
  sent: "success",
  superseded: "neutral",
};

export const DISCREPANCY_TYPE_LABELS: Record<Discrepancy["type"], string> = {
  charge_without_trip: "חיוב בלי נסיעה",
  trip_without_charge: "נסיעה בלי חיוב",
  amount_diff: "הפרש סכום",
  duplicate_charge: "חיוב כפול",
  missing_in_client_report: "חסר בדוח ההוצאות של הלקוח",
};

export const DECISION_LABELS: Record<Discrepancy["decision"], string> = {
  pending: "ממתין להחלטה",
  confirmed: "מאושר",
  to_fix: "לתיקון",
  not_relevant: "לא רלוונטי",
};

/** A charge that does not match is red; a gap the accountant only needs to look at is amber. */
export const DISCREPANCY_TYPE_TONES: Record<Discrepancy["type"], Tone> = {
  charge_without_trip: "danger",
  trip_without_charge: "warning",
  amount_diff: "danger",
  duplicate_charge: "danger",
  missing_in_client_report: "warning",
};

export const DECISION_TONES: Record<Discrepancy["decision"], Tone> = {
  pending: "warning",
  confirmed: "success",
  to_fix: "danger",
  not_relevant: "neutral",
};

export const SOURCE_LABELS: Record<"trip" | "invoice" | "expense", string> = {
  trip: "Amadeus (נסיעה)",
  invoice: "Priority (חשבונית)",
  expense: "דוח הלקוח",
};

export const REPORT_STATUS_LABELS: Record<Doc<"expense_reports">["status"], string> = {
  uploaded: "הועלה, ייקרא בריצה הבאה",
  normalizing: "בקריאה",
  normalized: "נקרא",
  failed: "לא נקרא",
};

/** Why a client report was not read (reconNormalize.ts, lib/reportFiles.ts) or refused at upload. */
export const REPORT_ERROR_LABELS: Record<string, string> = {
  UNSUPPORTED_FILE: "סוג קובץ שלא נתמך. אפשר להעלות Excel, CSV או PDF.",
  FILE_TOO_LARGE: "הקובץ גדול מ-10MB.",
  TOO_MANY_ROWS: "בקובץ יותר מ-5,000 שורות.",
  UNREADABLE_FILE: "לא הצלחנו לקרוא את הקובץ (פגום או מוגן בסיסמה).",
  EMPTY_FILE: "הקובץ ריק.",
  SCANNED_PDF: "PDF סרוק (תמונה בלי טקסט). צריך PDF שנשמר מ-Excel או מ-Word, או את קובץ ה-Excel עצמו.",
  NO_ROWS: "לא נמצאו בקובץ שורות לקרוא.",
  FILE_MISSING: "הקובץ לא נמצא באחסון.",
  AI_FAILED: "קריאת הדוח נכשלה. אפשר להעלות אותו שוב ולהריץ מחדש.",
  NOT_PROCESSED: "הדוח לא עובד בריצה.",
  TOO_MANY_REPORTS: "הועלו יותר מדי דוחות לחודש הזה.",
  RUN_IN_PROGRESS: "יש ריצה בתהליך לחודש הזה. אפשר להעלות דוח אחרי שהיא תסתיים.",
  RUN_ALREADY_APPROVED: "הדוח של החודש הזה כבר אושר.",
};

/** Why a client report row was not captured (lib/normalize.ts RejectReason). */
export const REJECT_REASON_LABELS: Record<string, string> = {
  row_not_found: "השורה לא נמצאה בקובץ",
  duplicate_row: "השורה הוחזרה פעמיים",
  date_not_in_row: "התאריך לא מופיע בשורה",
  amount_not_in_row: "הסכום לא מופיע בשורה",
  currency_not_in_row: "המטבע לא תואם לשורה",
  pnr_not_in_row: "קוד ההזמנה לא מופיע בשורה",
  traveler_not_in_row: "הנוסע לא מופיע בשורה",
  not_returned: "שורה עם תאריך וסכום שלא נקלטה",
};

/** The reconciliation's own wording for codes shared with other screens. */
export const RECON_ERROR_MESSAGES: Record<string, string> = {
  NOT_FOUND: "הריצה, החריג או הדוח לא נמצאו.",
  NOT_PENDING_REVIEW: "אפשר להחליט ולאשר רק בריצה שממתינה לבדיקה.",
  UNDECIDED_DISCREPANCIES: "יש חריגים בלי החלטה. צריך לסמן החלטה לכל חריג לפני האישור.",
  NOT_APPROVED: "את הדוח אפשר לייצא ולסמן כנשלח רק אחרי אישור.",
  ALREADY_SENT: "הדוח כבר סומן כנשלח.",
  INVALID_PERIOD: "החודש לא תקין.",
  RUN_PENDING_REVIEW: "יש ריצה של החודש שממתינה לבדיקה.",
  ...REPORT_ERROR_LABELS,
};

/** The users screen (convex/staff.ts, ADR-35). */
export const USERS_ERROR_MESSAGES: Record<string, string> = {
  FORBIDDEN: "רק מנהל/ת מערכת או מנהל/ת מרכז השירות מנהלים משתמשים.",
  SELF: "אי אפשר לשנות או לבטל את ההרשאה של עצמך.",
  NO_COMPANY: "צריך לבחור לפחות חברה אחת (רק מנהל/ת מערכת רואה את כל החברות).",
  FORBIDDEN_TARGET: "את ההרשאה של החשבון הזה יכול/ה לשנות רק מנהל/ת מערכת.",
  FORBIDDEN_ROLE: "את התפקיד הזה יכול/ה לתת רק מנהל/ת מערכת.",
  FORBIDDEN_COMPANY: "אפשר לתת רק חברות שבאחריותך.",
  UNKNOWN_COMPANY: "אחת החברות לא נמצאה או לא פעילה.",
  NO_ACCOUNT: "החשבון לא נמצא.",
  NO_ACCESS: "לחשבון הזה כבר אין הרשאה.",
  TOO_MANY_COMPANIES: "נבחרו יותר מדי חברות.",
};

/** Hebrew text for the ConvexError codes the server throws. */
const ERROR_MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: "פג תוקף הכניסה. צריך להיכנס שוב.",
  FORBIDDEN: "אין לך הרשאה לחברה הזו.",
  FORBIDDEN_ROLE: "התפקיד שלך לא מאפשר את הפעולה הזו.",
  NOT_FOUND: "הבקשה, ההצעה או הפנייה לא נמצאו.",
  NOT_PENDING_REVIEW: "ההצעה כבר טופלה (אושרה, נדחתה או נשלחה שאלה ללקוח).",
  RED_NOT_ACKNOWLEDGED: "יש אפשרות עם חריגה מהנוהל: צריך לסמן שראית את החריגה לפני האישור.",
  TEXT_EMPTY: "הטקסט ריק.",
  TEXT_TOO_LONG: "הטקסט ארוך מדי.",
  NOTHING_TO_EDIT: "לא שונה דבר.",
  RATIONALES_COUNT: "מספר ההסברים לא תואם למספר האפשרויות.",
  SENDER_INVALID: "כתובת המייל או הטלפון של השולח לא תקינים.",
  SENDER_OTHER_COMPANY: "השולח שייך לחברה אחרת.",
  NOT_APPROVED: "אפשר לשלוח רק הצעה שאושרה.",
  NOT_WHATSAPP: "הבקשה לא הגיעה בוואטסאפ, ולכן אי אפשר לשלוח אליה מכאן.",
  NO_RECIPIENT: "אין מספר טלפון של נוסע מזוהה.",
  WINDOW_CLOSED: "עברו 24 שעות מההודעה של הלקוח: אפשר לשלוח רק הודעת תבנית מאושרת.",
  WHATSAPP_NOT_CONFIGURED: "וואטסאפ עוד לא מחובר (חסרים פרטי החשבון ב-Convex).",
  TICKET_RESOLVED: "הפנייה כבר טופלה.",
  ALREADY_YOURS: "הפנייה כבר אצלך.",
  TAKEN_BY_OTHER: "תורן/ית אחר/ת כבר לקח/ה את הפנייה. רק מנהל/ת יכול/ה להעביר אותה.",
  NOT_YOURS: "קודם צריך ללחוץ \"לקחתי\": רק מי שלקח/ה את הפנייה יכול/ה לענות או לסגור אותה.",
  NOT_TAKEN: "קודם צריך ללחוץ \"לקחתי\".",
  NO_CONVERSATION: "לפנייה הזו אין שיחת וואטסאפ לענות אליה.",
  TIME_INVALID: "הזמן המדומה לא תקין (יותר משנתיים מהיום).",
};

/** A user-facing Hebrew message for an error from a Convex call. `messages`: a screen's own wording, first. */
export function errorMessage(error: unknown, messages: Record<string, string> = {}): string {
  const code =
    typeof error === "object" && error !== null && "data" in error && typeof error.data === "string"
      ? error.data
      : null;
  return (code && (messages[code] ?? ERROR_MESSAGES[code])) ?? "משהו השתבש. כדאי לנסות שוב.";
}
