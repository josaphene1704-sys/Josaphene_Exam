<div dir="rtl">

# מצפן AI

שכבת עוזרי AI לסוכני הנסיעות ולהנהלת החשבונות של **מצפן עסקים נסיעות ותיירות בע״מ**. המערכת עובדת לצד Amadeus ו-Priority, מכינה את העבודה ומשאירה את ההחלטה לאדם.

> כל החברות, האנשים והנתונים בריפו בדויים ונבנו לצורכי תרגול בלבד.

---

## סטטוס

**אב-טיפוס של רכיב 1.** סוכן הצעות הנסיעה עובד מקצה לקצה על הנתונים הסינתטיים: קליטת בקשה (קונסולת בדיקה), הסרת מידע רגיש, בניית הצעה מול הנוהל, ומסך עבודה שבו הסוכן מאשר ומעתיק את הטקסט. רכיבים 2 ו-3 עוד לא נבנו.

---

## שלושת הרכיבים

| # | רכיב | מה הוא עושה | מי מאשר |
|---|------|-------------|---------|
| 1 | **סוכן הכנת הצעות** | מפענח בקשת נסיעה חופשית, בודק מול נוהל החברה ומכין טיוטה של 3 אפשרויות עם סימון חריגות | סוכן נסיעות |
| 2 | **עוזר לילה לנוסעים** | עונה בוואטסאפ מחוץ לשעות העבודה, מסביר תנאי שינוי וביטול ומכין פנייה מסודרת לתורן | סוכן תורן |
| 3 | **בודק התאמות חודשי** | מצליב נסיעות, חשבוניות ודוחות הוצאות ומפיק דוח חריגים עם הסבר לכל שורה | מנהלת חשבונות |

**עקרונות:** שום פלט לא יוצא ללקוח בלי אישור אדם. המודל מפענח ומסביר, והקוד מחליט על מחירים, נהלים וסכומים. כל קריאה למודל רואה נתונים של חברה אחת בלבד.

---

## מסמכי הפרויקט

| קובץ | תוכן |
|------|------|
| [spec.md](spec.md) | אפיון מלא: בעיה, KPIs, גבולות גזרה, אבטחה, תקציב, סיכונים וקריטריוני קבלה |
| [architecture.md](architecture.md) | ארכיטקטורה טכנית: שכבות, זרימות מידע, סכמת Convex, בחירת מודלים, משתני סביבה ו-ADR |
| [implementation-plan.md](implementation-plan.md) | תוכנית הטמעה ל-90 יום, כולל מה נדרש מהלקוח בכל שלב |
| [practice.md](practice.md) | נוהל העבודה המחייב: 8 שלבים לכל Issue ורשימת איסורים |
| [CLAUDE.md](CLAUDE.md) | נקודת כניסה לסוכני AI שעובדים בריפו |

---

## Tech Stack

| שכבה | טכנולוגיה |
|------|-----------|
| Frontend | Next.js (React) + TypeScript, על Vercel |
| Backend + DB | Convex (מסד נתונים, פונקציות שרת, cron, webhooks) |
| AI | Claude API: Haiku 5.5, Sonnet 5.6, Opus 5.5 (פירוט ב-architecture.md, סעיף 4) |
| קוד ומשימות | GitHub (Issues, Pull Requests) |

---

## הרצה מקומית

הפקודות לפי [architecture.md](architecture.md), סעיף 7.

```bash
npm install
npx convex dev                                   # starts the Convex dev deployment
npx convex env set ANTHROPIC_API_KEY "sk-ant-..."  # set the key in Convex only
npm run dev                                      # starts the Next.js app on http://localhost:3000
```

האתר צריך את `NEXT_PUBLIC_CONVEX_URL` בקובץ `.env.local`: אותה כתובת כמו `CONVEX_URL` שנכתבה שם על ידי `npx convex dev`. הכתובת ציבורית ואינה סוד. רשימת משתני הסביבה נמצאת ב-`.env.example`. **אין לשמור מפתחות בקוד או בקובצי `.env` בריפו.**

### משתמשים והרשאות

1. נרשמים באתר, בדף **הרשמה**, עם שם משתמש וסיסמה.
2. חשבון חדש לא רואה שום נתון ("החשבון ממתין לשיוך תפקיד"). מי שיש לו גישה ל-Convex נותן לו תפקיד וחברות:

```bash
npx convex run staff:grant '{"username":"dana","role":"agent","companies":["NOVA","GALIL"]}'
npx convex run staff:grant '{"username":"admin","role":"admin","companies":[]}'   # admin: all companies
```

רק `agent`, `manager` ו-`admin` יכולים לאשר הצעה במסך העבודה (ADR-22). `on_call` ו-`accountant` רואים בלבד.

תפקידים: `agent` (סוכן/ת), `on_call` (תורן/ית), `manager` (מנהל/ת מרכז השירות), `accountant` (הנהלת חשבונות), `admin` (מנהל/ת מערכת). קודי החברות נמצאים ב-`data/companies.json`. הרצה חוזרת מעדכנת את ההרשאה, וכל שינוי נרשם ב-`audit_logs` (ADR-21).

### מסך העבודה וקונסולת הבדיקה

- **מסך עבודה** (`/`): בשמאל תור הבקשות של החברה שנבחרה. לחיצה על בקשה מציגה את ההודעה המקורית מול טיוטת התשובה, את האפשרויות (ירוק / צהוב / אדום, עם הציטוט מהנוהל לכל חריגה) ובימין ארבעה כפתורים: **אישור**, **עריכת הטיוטה**, **שאלה ללקוח**, **דחייה**. אפשרות אדומה דורשת סימון "ראיתי את החריגה" לפני אישור. אחרי אישור מופיע טקסט מוכן להעתקה ל-Outlook או ל-WhatsApp. שום דבר לא נשלח מהמערכת.
- **קונסולת בדיקה** (`/test-console`): הזנת בקשה כאילו הגיעה במייל או ב-WhatsApp, מתוך הדוגמאות ב-`data/requests.json` של החברה שנבחרה או כטקסט חופשי. **כל שליחה מפעילה את Claude ועולה כמה סנטים.**
- החברה והבקשה הפתוחה נשמרות בכתובת (`/?company=NOVA&request=...`), כך שאפשר לשלוח קישור לבקשה.

### וואטסאפ (מוכן, לא מחובר)

הקוד לוואטסאפ בנוי ובדוק, אבל **לא מחובר**. עד שמגדירים את פרטי החשבון, הכתובת `https://<deployment>.convex.site/whatsapp/webhook` עונה "WhatsApp is not connected", והכפתור **שליחה בוואטסאפ** במסך העבודה רק מסמן את ההצעה כנשלחה (מצב מדומה). בקשות מוואטסאפ מדמים בקונסולת הבדיקה: ערוץ וואטסאפ, עם מספר הטלפון של הנוסע.

כשמגיעים לחיבור (ADR-23):

1. **מול Meta:** חשבון Meta Business ואימות עסקי, מספר טלפון ייעודי (לא מחובר לאפליקציית וואטסאפ רגילה), אפליקציה ב-Meta for Developers עם WhatsApp, וטוקן קבוע של system user. אפשר גם דרך ספק מתווך (BSP).
2. **פרטים ל-Convex**, רק עם `npx convex env set` ולעולם לא בקוד:

```bash
npx convex env set WHATSAPP_VERIFY_TOKEN "<random string you choose>"
npx convex env set WHATSAPP_APP_SECRET "<Meta app secret>"
npx convex env set WHATSAPP_PHONE_NUMBER_ID "<phone number id>"
npx convex env set WHATSAPP_ACCESS_TOKEN "<system user token>"
npx convex env set WHATSAPP_API_VERSION "<Graph API version shown in the Meta app>"
```

3. **ב-Meta:** בהגדרות ה-webhook מזינים את הכתובת שלמעלה ואת אותו verify token, ונרשמים לשדה `messages`. מעכשיו הודעות נכנסות מופיעות בתור.
4. **שליחה אמיתית:** רק אחרי בדיקה, `npx convex env set WHATSAPP_MODE api`. טקסט חופשי אפשר לשלוח רק תוך 24 שעות מההודעה של הנוסע. אחרי זה צריך הודעת תבנית מאושרת, שעוד לא נבנתה.

מספר שלא שייך לאף נוסע או חברה לא נשמר: נרשמת רק שורה ביומן הפעולות, עם המספר מוסתר.

### בדיקות

```bash
npm run typecheck   # TypeScript type check of the app, convex/ and evals/
npm run lint        # ESLint: Convex rules + tenant rules + Next.js / React hooks rules
npm run build       # Next.js production build
npm test            # Vitest + convex-test, incl. the tenant isolation test
```

typecheck, lint ו-test רצים אוטומטית ב-GitHub Actions על כל Pull Request ([.github/workflows/ci.yml](.github/workflows/ci.yml)). **טסט הפרדת הלקוחות (`convex/tenant.test.ts`) חייב לעבור לפני כל מיזוג** ([practice.md](practice.md), שלב 5).

### Evals (בדיקת איכות מול Claude, בתשלום)

```bash
npm run evals -- --only REQ-01,REQ-04,REQ-05     # 3 requests, a few cents
npm run evals                                    # all 40 requests, up to ~$4
npm run evals -- --select-model claude-opus-5-5  # compare the selection model
```

הפקודה טוענת מחדש את הנתונים הסינתטיים בסביבת הפיתוח, מריצה את הבקשות דרך הסוכן מול Claude, ומשווה ל-`data/expected/requests.json`. היא מדפיסה ציון מול היעדים של [spec.md](spec.md) סעיף 9.2. **כל הרצה עולה כסף**, ולכן היא לא רצה אוטומטית. פירוט המדדים: [architecture.md](architecture.md) סעיף 4.5.

### הטענת הנתונים הסינתטיים

```bash
npx convex run seed:default   # clears the business tables and loads everything from data/
```

הפקודה מוחקת את טבלאות הנתונים העסקיים וטוענת מחדש את כל מה שבתיקייה `data/`: 5 חברות ונהלים, 10 אנשי קשר של חברות, 53 נוסעים, 40 בקשות נסיעה, 120 טיסות ומלונות, ו-57 נסיעות, 60 חשבוניות ו-51 שורות דוח הוצאות לחודש נובמבר 2026. אפשר להריץ אותה שוב ושוב. היא מיועדת לסביבת פיתוח בלבד, ומסרבת לרוץ אם יש במסד חברה שאינה מהנתונים הסינתטיים.

| קובץ | תוכן |
|------|------|
| `data/companies.json` | 5 חברות: הייטק, תעשייה, ייעוץ פיננסי, תוכנה גלובלית, ביוטק |
| `data/policies/*.json` | נוהל לכל חברה: טקסט המקור, הכללים המובנים (`PolicyRules`) וציטוט מהמקור לכל כלל |
| `data/company_contacts.json` | דומיין המייל וטלפון המשרד של כל חברה, לזיהוי החברה של בקשה נכנסת |
| `data/travelers.json` | 53 נוסעים עם מזהה פנימי (`TRV-xxxx`), מייל, טלפון והעדפות (למשל המלון מהנסיעה הקודמת). בלי דרכון ובלי כרטיס אשראי |
| `data/requests.json` | 40 בקשות במייל ובוואטסאפ. השדה `from` הוא השולח (מייל או טלפון), וממנו ה-seed מקשר את הבקשה לנוסע. השדה `tags` מסמן את סוג הבקשה (`partial`, `vague`, `complex`, `after_hours`, `change`, `cancel` ועוד) |
| `data/bookings.json` | 15 הזמנות פעילות לעוזר הלילה: PNR, מקטעים וטקסט תנאי הכרטיס (בעברית ובאנגלית). כולל כל PNR שמופיע בבקשות, ומקרים מכוונים: טיסה שבוטלה, תנאים בלי סעיף שינוי, הזמנה מבוטלת, נוסעת עם שתי הזמנות, ואותו PNR בשתי חברות |
| `data/inventory.json` | 72 טיסות ו-48 מלונות ב-9 יעדים, ינואר-פברואר 2027, עם מחירים ותנאי שינוי וביטול |
| `data/reconciliation/` | נסיעות (Amadeus), חשבוניות (Priority) ודוחות הוצאות של הלקוחות, עם 16 אי-התאמות מכוונות מכל 5 הסוגים |
| `data/expected/requests.json` | התשובה הנכונה לכל אחת מ-40 הבקשות: כוונה, פרטים מחולצים, שדות חסרים, חריגות שכל אפשרות חייבת לסמן ובדיקות של פריטים מהקטלוג. בראש הקובץ מוגדר בדיוק איך כל כלל נבדק. משמש את ה-Evals של רכיב 1 |
| `data/expected/night.json` | 16 תרחישי לילה בוואטסאפ והתוצאה הנכונה לכל אחד: שעות פעילות, אימות, הסלמה (חירום / אימות שנכשל), ההזמנה, וציטוטים שחייבים להופיע. משמש את הטסטים של רכיב 2 ואת ה-Evals שלו |
| `data/expected/reconciliation.json` | התשובה הנכונה לכל אי-התאמה, להתאמות מוצעות ולהפרשים שמתחת לסף. משמש את ה-Evals |

שינוי בנתונים נעשה רק בקבצים האלה ונכנס ל-PR עם הסבר ([practice.md](practice.md), רשימת איסורים 4).

---

## איך עובדים בריפו

כל שינוי מתחיל ב-Issue ועובר את 8 השלבים שב-[practice.md](practice.md): קריאה, תוכנית ואישור, ענף, פיתוח, בדיקות ו-Evals, תיעוד, Commit ו-Pull Request. אין דחיפה ישירה ל-main.

---

## כלי AI בפרויקט

המסמכים והקוד נכתבים בעזרת **Claude Code** ו-**Cursor**, וכל שינוי עובר סקירה ואישור אנושי לפני מיזוג.

</div>
