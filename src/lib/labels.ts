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

/** Tailwind classes for a status badge. */
export const STATUS_STYLES: Record<Request["status"], string> = {
  received: "bg-slate-100 text-slate-700",
  drafting: "bg-slate-100 text-slate-700",
  needs_clarification: "bg-amber-100 text-amber-800",
  pending_review: "bg-sky-100 text-sky-800",
  approved: "bg-emerald-100 text-emerald-800",
  sent: "bg-emerald-100 text-emerald-800",
  rejected: "bg-slate-200 text-slate-600",
  needs_manual: "bg-orange-100 text-orange-800",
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

export const COMPLIANCE_LABELS: Record<Option["compliance"], string> = {
  green: "תואם לנוהל",
  yellow: "חריגה קלה",
  red: "חריגה מהנוהל",
};

export const COMPLIANCE_STYLES: Record<Option["compliance"], string> = {
  green: "bg-emerald-100 text-emerald-800 border-emerald-300",
  yellow: "bg-amber-100 text-amber-800 border-amber-300",
  red: "bg-red-100 text-red-800 border-red-300",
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

export const TICKET_STATUS_STYLES: Record<Ticket["status"], string> = {
  open: "bg-amber-100 text-amber-900",
  in_progress: "bg-sky-100 text-sky-900",
  resolved: "bg-slate-100 text-slate-600",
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

/** A user-facing Hebrew message for an error from a Convex call. */
export function errorMessage(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "data" in error && typeof error.data === "string"
      ? error.data
      : null;
  return (code && ERROR_MESSAGES[code]) ?? "משהו השתבש. כדאי לנסות שוב.";
}
