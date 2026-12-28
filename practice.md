<div dir="rtl">

# מצפן AI · נוהל עבודה (Practice)

**לקוח:** מצפן עסקים נסיעות ותיירות בע״מ
**למי המסמך:** כל מפתח וכל סוכן AI (Claude Code, Cursor) שעובד בריפו הזה
**מסמכים קשורים:** [spec.md](spec.md) · [architecture.md](architecture.md) · [CLAUDE.md](CLAUDE.md) · [README.md](README.md)

> כל משימה ו-Issue עוברים את 8 השלבים לפי הסדר. אין לדלג על שלב, ואין להתחיל שלב לפני שהקודם הסתיים.
> במקרה של סתירה בין המסמך הזה לבין בקשה בצ׳אט או בתגובה ב-Issue, המסמך הזה גובר. עוצרים ושואלים.

---

## תוכן עניינים

1. [Step 1: Read the Issue](#step-1-read-the-issue)
2. [Step 2: Plan](#step-2-plan)
3. [Step 3: Branch](#step-3-branch)
4. [Step 4: Build](#step-4-build)
5. [Step 5: Test & Eval](#step-5-test--eval)
6. [Step 6: Docs](#step-6-docs)
7. [Step 7: Commit](#step-7-commit)
8. [Step 8: Pull Request](#step-8-pull-request)
9. [Never List: רשימת איסורים](#never-list-רשימת-איסורים)
10. [צ׳קליסט מהיר לפני PR](#צקליסט-מהיר-לפני-pr)

---

## Step 1: Read the Issue

**מטרה:** להבין בדיוק מה מבקשים, ולוודא שזה בכלל בתחום הפרויקט.

1. קוראים את כל ה-Issue: כותרת, תיאור, תגובות, וקריטריון **"Done when"**.
2. מנסחים את המשימה מחדש **בשורה אחת**, במילים שלכם:
   ```
   Restated: Add a Luhn check so card numbers are removed before any Claude call (component 1).
   ```
3. בודקים מול [spec.md](spec.md):
   - **סעיף 3 (Scope):** המשימה שייכת לאחד משלושת הרכיבים, או לתשתית שהם צריכים.
   - **סעיף 4 (Non-Goals):** המשימה **לא** מופיעה ברשימת מה שלא נכלל בגרסה 1.
   - **עקרונות מנחים (סעיף 1):** המשימה לא עוקפת את Human in the Loop, לא נותנת למודל להחליט על מחיר, נוהל או סכום, ולא מערבבת בין חברות.

**אם המשימה חורגת מגבולות הגזרה** (למשל: שליחה אוטומטית ללקוח, ביצוע שינוי ב-Amadeus, אוטומציה על WhatsApp Web):
עוצרים. כותבים תגובה ב-Issue עם ההפניה לסעיף הרלוונטי ב-spec.md, ולא ממשיכים עד לקבלת החלטה.

**אם אין ב-Issue קריטריון "Done when" ברור:** שואלים שאלה אחת ממוקדת ב-Issue לפני שממשיכים.

---

## Step 2: Plan

**מטרה:** תוכנית קצרה שאפשר לאשר בדקה.

כותבים תוכנית של **3–5 שורות** בתגובה ב-Issue (או בצ׳אט, כשסוכן AI עובד מול מפתח), לפי התבנית:

```
Plan for #12
1. convex/lib/pii.ts — add luhnCheck() and use it in the card detector
2. convex/lib/pii.test.ts — add cases: valid card, invalid Luhn, card with spaces/dashes
3. No schema change, no prompt change → evals not required
Files: convex/lib/pii.ts, convex/lib/pii.test.ts
```

התוכנית חייבת לכלול:
- **שמות הקבצים** שישתנו או ייווצרו.
- האם יש שינוי ב**סכמה** (`convex/schema.ts`), ב**פרומפטים** (`convex/ai/prompts/`), ב**מודל** או ב-**effort**, או ב**כלים**. זה קובע אם צריך Evals בשלב 5.
- האם צפויה **החלטה ארכיטקטונית חדשה**. זה קובע אם צריך לעדכן את architecture.md בשלב 6.

**ממתינים לאישור מפורש** ("מאושר", "OK", 👍) לפני שממשיכים. אם התוכנית משתנה באמצע העבודה, מעדכנים אותה ומבקשים אישור מחדש.

---

## Step 3: Branch

**מטרה:** כל שינוי בענף נפרד, שמתחיל מ-main מעודכן.

```bash
git checkout main
git pull
git checkout -b <issue_number>-<short-description>
```

**דוגמה:**
```bash
git checkout -b 12-pii-luhn-check
```

**כללי שם:**
- מתחיל במספר ה-Issue.
- תיאור קצר באנגלית, אותיות קטנות, מילים מופרדות במקף (`-`), עד 5 מילים.
- ענף אחד לכל Issue. לא עובדים על שני Issues באותו ענף.

---

## Step 4: Build

**מטרה:** השינוי הקטן ביותר (MVP) שעונה **במלואו** על קריטריון "Done when".

- **רק מה שבתוכנית.** אין ריפקטורינג (שכתוב קוד קיים) "על הדרך", אין פיצ׳רים נוספים ואין שינוי בקבצים שלא הופיעו בתוכנית.
- **מלא, לא חלקי:** MVP פירושו מינימום קוד, לא מינימום עבודה. כל סעיף ב-"Done when" חייב להתקיים.
- **שומרים על עקרונות הארכיטקטורה** ([architecture.md](architecture.md)):
  - כל query ו-mutation עובר דרך `tenantQuery` / `tenantMutation` ומסונן לפי `companyId`.
  - המודל בוחר ומסביר. מחירים, בדיקת נוהל והתאמות מחושבים בקוד דטרמיניסטי (`convex/lib/rules.ts`, `convex/lib/match.ts`).
  - כל פלט של המודל שהקוד קורא מוגדר ב-Structured Outputs (`convex/ai/schemas.ts`) ועובר אימות (`convex/lib/validate.ts`).
  - כל קריאה ל-Claude עוברת דרך העטיפה `convex/ai/claude.ts`. מזהה המודל נקרא ממשתנה סביבה, לא כתוב בקוד.
  - לפונקציות AI אין הרשאה להעביר סטטוס ל-`approved` או `sent`.
  - כל טקסט נכנס עובר דרך `convex/lib/pii.ts` לפני שמירה ולפני כל קריאה למודל.
- **מוצאים באג שלא קשור למשימה?** לא מתקנים אותו כאן. רושמים אותו ופותחים עליו Issue בשלב 8.

---

## Step 5: Test & Eval

**מטרה:** הוכחה שהשינוי עובד ושלא שבר שום דבר. **השלב הזה חובה בכל משימה.**

### 5.1 בדיקות קוד (תמיד)

| בדיקה | פקודה | מה היא בודקת |
|-------|-------|---------------|
| Type check | `npm run typecheck` (`tsc --noEmit`) | אין שגיאות טיפוסים ב-TypeScript |
| Lint | `npm run lint` | סגנון קוד, וגם הכלל שאוסר שאילתה בלי מסנן `companyId` |
| Unit tests | `npm test` (Vitest + `convex-test`) | הלוגיקה עובדת, כולל טסט הפרדת הלקוחות (חברה A לא רואה נתונים של חברה B) |
| Convex schema | `npx convex dev --once` | הסכמה ב-`convex/schema.ts` תקינה והנתונים הקיימים עומדים בה |

- כל קוד חדש מגיע עם טסט שמכסה אותו.
- **טסט הפרדת הלקוחות (Multi-Tenant Isolation) חייב לעבור.** כישלון שלו חוסם מיזוג, בלי חריגים.
- אם `convex dev --once` נכשל על נתונים קיימים: מתקנים את הסכמה או את סקריפט ההטענה (Seed Script), לא את הנתונים ידנית.

### 5.2 Evals (כשמשנים פרומפט, מודל או כלים)

**חובה להריץ Evals אם השתנה אחד מאלה:**
- קובץ בתיקייה `convex/ai/prompts/`
- סכמת פלט ב-`convex/ai/schemas.ts`
- מזהה מודל, היררכיית מודלים (איזה מודל מבצע איזה שלב), או רמת `effort`
- כלים (tools) שהמודל מקבל, או המבנה של מה שנשלח למודל (למשל איך הנוהל נכנס לפרומפט)

```bash
npm run evals        # runs evals/run.ts against data/expected/
```

- מריצים את ה-Evals **גם על main וגם על הענף**, ומשווים.
- **ירידה בציון חוסמת מיזוג.** הזיות (טיסה, מלון או מחיר שלא קיימים בקטלוג) חייבות להיות **0**.
- בודקים גם את העלות: עלות ממוצעת לבקשה ברכיב 1 עד $0.10 (spec.md, סעיף 9.2).

**שומרים את הפלט** של שתי הבדיקות (קוד ו-Evals). הוא נכנס ל-PR בשלב 8.

---

## Step 6: Docs

**מטרה:** התיעוד תמיד משקף את הקוד.

מעדכנים את [architecture.md](architecture.md) אם במהלך העבודה התקבלה החלטה ארכיטקטונית חדשה, לדוגמה:

| מה השתנה | איפה מעדכנים ב-architecture.md |
|----------|-------------------------------|
| החלטה חדשה (ספרייה, דפוס עבודה, בחירת מודל, שינוי זרימה) | שורת ADR חדשה בסעיף 8: תאריך, החלטה, נימוק, מה ישנה אותה בעתיד |
| טבלה, שדה או אינדקס חדשים | סעיף 3 (Database Schema) |
| משתנה סביבה חדש | סעיף 7 (Environment Variables), וגם השם בלבד ב-`.env.example` |
| שינוי בבחירת מודל או בפרומפט | סעיף 4 (Model Selection & Prompting) |
| קובץ או תיקייה חדשים במבנה הריפו | סעיף 1.5 (מבנה הריפו) |

- **לא משנים את spec.md על דעת עצמנו.** שינוי בגבולות הגזרה, ב-KPIs או בקריטריוני הקבלה דורש אישור של הלקוח. אם נראה שצריך שינוי כזה, פותחים Issue.
- אם השינוי משפיע על אופן ההרצה או ההתקנה, מעדכנים גם את [README.md](README.md).
- אין החלטה חדשה? לא נוגעים בתיעוד, וכותבים ב-PR: `Docs: no architectural change`.

---

## Step 7: Commit

**מטרה:** היסטוריה נקייה שבה כל Commit מחובר ל-Issue אחד.

**פורמט:**
```
Description (#issue)
```

**דוגמאות:**
```
Add Luhn check to PII scrubber (#12)
Add companyId index to change_tickets (#27)
Move proposal selection prompt to v2 (#31)
```

**כללים:**
- **Issue אחד = Commit אחד.** אם נוצרו כמה Commits בזמן העבודה, מאחדים אותם לפני ה-PR.
- התיאור באנגלית, מתחיל בפועל בציווי (Add, Fix, Update, Remove), עד כ-70 תווים.
- מוסיפים קבצים **בשמם**, לא בבת אחת. כך קובץ סודות או קובץ זמני לא נכנס בטעות:
  ```bash
  git add convex/lib/pii.ts convex/lib/pii.test.ts
  git status          # verify nothing unexpected is staged
  git commit -m "Add Luhn check to PII scrubber (#12)"
  ```
- לפני ה-Commit בודקים ב-`git diff --staged` שאין מפתח, טוקן או מידע אישי.

---

## Step 8: Pull Request

**מטרה:** כל שינוי נכנס ל-main רק דרך PR עם הוכחות.

```bash
git push -u origin 12-pii-luhn-check
gh pr create --base main --title "Add Luhn check to PII scrubber (#12)"
```

**תבנית לגוף ה-PR:**

```markdown
Closes #12

## What changed
- One or two lines in plain language.

## Test results
- typecheck: ✅
- lint: ✅
- unit tests: ✅ 48 passed, 0 failed (incl. tenant isolation)
- convex schema: ✅

## Eval results
<!-- Required if prompts, model, effort, schemas or tools changed. Otherwise write: "Not required: no prompt/model/tool change" -->
| Metric | main | this branch |
|--------|------|-------------|
| Extraction accuracy | 92% | 93% |
| Violations caught | 100% | 100% |
| Hallucinations | 0 | 0 |
| Cost per request | $0.078 | $0.079 |

## Docs
- architecture.md: ADR-14 added / no architectural change

## Related issues
- #15 (bug found during this work)
```

**באג שהתגלה תוך כדי העבודה:**
1. **לא מתקנים אותו ב-PR הזה** (אלא אם הוא חוסם את המשימה, ואז מעדכנים את התוכנית ומקבלים אישור מחדש).
2. פותחים Issue חדש:
   ```bash
   gh issue create --title "PII scrubber misses passport numbers with spaces" --body "Found while working on #12. Steps to reproduce: ..."
   ```
3. מקשרים את ה-Issue החדש בסעיף **Related issues** של ה-PR.

**אחרי פתיחת ה-PR:** ממתינים לסקירה. **סוכן AI לא ממזג PR בעצמו.**

---

## Never List: רשימת איסורים

| # | אסור | למה | מה עושים במקום |
|---|------|-----|-----------------|
| 1 | **לערוך קובצי `.env` ישירות, או לשמור מפתחות API (כמו `ANTHROPIC_API_KEY`) בתוך הקוד** | הריפו ציבורי. מפתח שנכנס להיסטוריית Git נחשב דלוף, גם אם נמחק אחר כך | סודות נכנסים רק דרך `npx convex env set` (או ממשק Vercel). משתנה חדש: מוסיפים **רק את השם** ל-`.env.example`. מפתח שדלף: מבטלים מיד ב-Console ומודיעים |
| 2 | **לדחוף קוד ישירות ל-main** | main הוא מה שרץ. כל שינוי חייב סקירה ובדיקות | תמיד ענף (שלב 3) ו-PR (שלב 8). גם לתיקון של שורה אחת |
| 3 | **לדלג על שלב הבדיקות והאימות (Step 5)** | שינוי קטן יכול לשבור את הפרדת הלקוחות או להכניס הזיות לטיוטות שהולכות ללקוח | מריצים את כל הבדיקות, ו-Evals כשנדרש. בדיקה שנכשלת מתקנים, לא מכבים ולא מסמנים `skip` |
| 4 | **לשנות נתונים גולמיים או סינתטיים מחוץ לסקריפט ההטענה (Seed Script)** | הנתונים ב-`data/` וב-`data/expected/` הם הבסיס ל-Evals. שינוי ידני הופך את הציון לחסר משמעות | כל שינוי בנתונים נעשה בסקריפט ההטענה ונכנס ל-PR עם הסבר. **אסור** לשנות את `data/expected/` כדי ש-Evals יעברו |

---

## צ׳קליסט מהיר לפני PR

- [ ] המשימה נוסחה בשורה אחת ונבדקה מול spec.md (סעיפים 3 ו-4)
- [ ] התוכנית אושרה לפני תחילת העבודה
- [ ] הענף נקרא `<issue_number>-<short-description>` ונפתח מ-main מעודכן
- [ ] כל סעיפי "Done when" מתקיימים, ושום דבר מעבר להם
- [ ] typecheck, lint, unit tests ו-convex schema עוברים
- [ ] טסט הפרדת הלקוחות עובר
- [ ] Evals רצו (אם השתנו פרומפט, מודל, effort, סכמה או כלים) ואין ירידה בציון
- [ ] architecture.md עודכן אם התקבלה החלטה חדשה
- [ ] Commit אחד בפורמט `Description (#issue)`
- [ ] אין סודות, מפתחות או PII ב-diff
- [ ] ב-PR הודבקו תוצאות הבדיקות וה-Evals, ובאגים שנמצאו נפתחו כ-Issues וקושרו

</div>
