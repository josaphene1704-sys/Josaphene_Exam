"use client";

// The accountant's reconciliation screen (spec.md §3.4 steps 6, issue #50): for one company and
// month, the client's expense reports, the run, every discrepancy with its explanation and source
// lines, a decision on each (confirmed / to fix / not relevant), approval, then the report to the
// client as Excel and PDF (ADR-32). The report is built only from reconciliation.exportReport,
// which refuses before approval. Nothing is sent from here: the accountant sends the files and
// marks the run as sent. A run waiting for review can be started again (e.g. a corrected client
// report): the old run is replaced, ADR-33. The month is in the URL (?period=2026-11).
// Design system (ADR-36): the discrepancies are one dense table with a filter bar (by decision and
// by type); a row opens to show the whole explanation and the source lines.
import { useMutation, useQuery } from "convex/react";
import {
  Calendar,
  ChevronDown,
  ChevronLeft,
  FileCheck,
  FileSpreadsheet,
  FileText,
  ListFilter,
  Printer,
  RotateCw,
  Send,
  SearchCheck,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { ClientReport, ReviewItem, SourceLine } from "@/convex/lib/reconReport";
import { fileKind, MAX_FILE_BYTES } from "@/convex/lib/reportFiles";
import {
  DECISION_LABELS,
  DECISION_TONES,
  DISCREPANCY_TYPE_LABELS,
  DISCREPANCY_TYPE_TONES,
  RECON_ERROR_MESSAGES,
  REJECT_REASON_LABELS,
  REPORT_ERROR_LABELS,
  REPORT_STATUS_LABELS,
  RUN_STATUS_LABELS,
  RUN_STATUS_TONES,
  SOURCE_LABELS,
  TONE_CLASSES,
  errorMessage,
  type Tone,
} from "@/src/lib/labels";
import { downloadExcel, formatAmount, formatApproved, formatDay, formatPeriod, reportFileName } from "@/src/lib/reconExport";
import { textDir } from "@/src/lib/textDir";
import { Badge, Button, ErrorText, FIELD, ICON, Muted, Panel, Segmented, THEAD, TROW, Td, Th } from "./ui";
import type { Company } from "./WorkScreen";

type Role = Doc<"staff">["role"];
type RunStatus = Doc<"recon_runs">["status"];
type DecisionValue = Doc<"discrepancies">["decision"];
type Decision = Exclude<DecisionValue, "pending">;
type DiscrepancyType = Doc<"discrepancies">["type"];
type Item = ReviewItem<Id<"discrepancies">>;

export const RECON_ROLES: readonly Role[] = ["accountant", "manager", "admin"];
const ACTIVE: readonly RunStatus[] = ["queued", "normalizing", "matching", "explaining"];
const DONE: readonly RunStatus[] = ["approved", "sent"];
const DECISIONS: Decision[] = ["confirmed", "to_fix", "not_relevant"];
const ALL_DECISIONS: DecisionValue[] = ["pending", ...DECISIONS];

const REPORT_STATUS_TONES: Record<Doc<"expense_reports">["status"], Tone> = {
  uploaded: "neutral",
  normalizing: "ai",
  normalized: "success",
  failed: "danger",
};

/** The month that ended, in Israel time: the month the cron of the 3rd reconciles. */
function previousMonth(): string {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit" })
    .format(new Date())
    .split("-")
    .map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

const failMessage = (e: unknown) => errorMessage(e, RECON_ERROR_MESSAGES);

export function ReconScreen({ company, role }: { company: Company; role: Role }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const period = params.get("period") ?? previousMonth();
  const allowed = RECON_ROLES.includes(role);
  const runs = useQuery(api.reconciliation.runs, allowed ? { companyId: company._id } : "skip");
  const [print, setPrint] = useState<ClientReport | null>(null);
  const clearPrint = useCallback(() => setPrint(null), []);

  const openPeriod = (p: string) => router.push(`${pathname}?company=${company.code}&period=${p}`);

  if (!allowed) {
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <Panel title="אין הרשאה">
          <p className="text-sm text-slate-600">את מסך ההתאמות רואים רק הנהלת חשבונות, מנהל/ת מרכז השירות ומנהל/ת מערכת.</p>
        </Panel>
      </main>
    );
  }

  // Newest first by month, then by start: the first run of a month is its latest
  const latest = runs?.find((r) => r.period === period) ?? null;

  return (
    <>
      <main dir="ltr" className="grid flex-1 grid-cols-1 gap-4 p-4 print:hidden lg:grid-cols-[14rem_minmax(0,1fr)] lg:p-6">
        <aside
          dir="rtl"
          className="flex max-h-[calc(100vh-8.5rem)] flex-col self-start overflow-hidden rounded-lg border border-slate-200/80 bg-white shadow-sm"
        >
          <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
            <FileCheck {...ICON} aria-hidden className="text-slate-400" />
            <h2 className="shrink-0 text-sm font-semibold text-slate-900">ריצות התאמה</h2>
            <span className="truncate text-xs text-slate-500">{company.name}</span>
          </header>
          <RunList runs={runs} period={period} onOpen={openPeriod} />
        </aside>
        <div dir="rtl" className="flex min-w-0 flex-col gap-4">
          <Panel>
            <label className="flex flex-wrap items-center gap-3 text-sm">
              <Calendar {...ICON} aria-hidden className="text-slate-400" />
              <span className="font-medium text-slate-800">חודש</span>
              <input
                type="month"
                value={period}
                onChange={(e) => e.target.value && openPeriod(e.target.value)}
                className={`${FIELD} py-1`}
              />
              <span className="text-xs text-slate-500">ההתאמה רצה לבד ב-3 לכל חודש על החודש הקודם. אפשר גם להתחיל ריצה מכאן.</span>
            </label>
          </Panel>
          <ReportsPanel key={`reports-${period}`} company={company} period={period} runStatus={latest?.status ?? null} />
          {runs === undefined ? (
            <Panel>
              <Muted>טוען…</Muted>
            </Panel>
          ) : latest ? (
            <RunView key={latest._id} company={company} runId={latest._id} onPrint={setPrint} />
          ) : (
            <StartPanel company={company} period={period} />
          )}
        </div>
      </main>
      {print ? <ReportPrint report={print} companyCode={company.code} onDone={clearPrint} /> : null}
    </>
  );
}

// ---------- runs list ----------

function RunList({
  runs,
  period,
  onOpen,
}: {
  runs: { _id: Id<"recon_runs">; period: string; status: RunStatus; discrepancies: number | null }[] | undefined;
  period: string;
  onOpen: (period: string) => void;
}) {
  if (runs === undefined) return <p className="p-4 text-sm text-slate-500">טוען…</p>;
  if (runs.length === 0) return <p className="p-4 text-sm text-slate-500">עוד אין ריצות לחברה הזו.</p>;
  const seen = new Set<string>();
  const latest = runs.filter((r) => (seen.has(r.period) ? false : (seen.add(r.period), true)));
  return (
    <ul className="divide-y divide-slate-100 overflow-y-auto">
      {latest.map((r) => (
        <li key={r._id}>
          <button
            type="button"
            onClick={() => onOpen(r.period)}
            aria-current={r.period === period ? "true" : undefined}
            className={`flex w-full flex-col gap-1.5 border-s-2 px-4 py-3 text-start transition-colors ${
              r.period === period ? "border-indigo-600 bg-slate-50" : "border-transparent hover:bg-slate-50"
            }`}
          >
            <span className="flex w-full items-center gap-2">
              <span className="text-sm font-medium text-slate-900">{formatPeriod(r.period)}</span>
              {r.discrepancies !== null ? <span className="ms-auto text-xs tabular-nums text-slate-500">{r.discrepancies} חריגים</span> : null}
            </span>
            <RunBadge status={r.status} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function RunBadge({ status }: { status: RunStatus }) {
  return <Badge tone={RUN_STATUS_TONES[status]}>{RUN_STATUS_LABELS[status]}</Badge>;
}

// ---------- the client's expense reports ----------

function ReportsPanel({ company, period, runStatus }: { company: Company; period: string; runStatus: RunStatus | null }) {
  const reports = useQuery(api.reconciliation.reports, { companyId: company._id, period });
  const generateUploadUrl = useMutation(api.reconciliation.generateUploadUrl);
  const addReport = useMutation(api.reconciliation.addReport);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const locked = runStatus !== null && (ACTIVE.includes(runStatus) || DONE.includes(runStatus));

  const upload = async (file: File) => {
    setError(null);
    if (!fileKind(file.name)) return setError(REPORT_ERROR_LABELS.UNSUPPORTED_FILE);
    if (file.size > MAX_FILE_BYTES) return setError(REPORT_ERROR_LABELS.FILE_TOO_LARGE);
    setBusy(true);
    try {
      const url = await generateUploadUrl({ companyId: company._id });
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!res.ok) throw new Error(`upload ${res.status}`);
      const { storageId } = (await res.json()) as { storageId: Id<"_storage"> };
      const result = await addReport({ companyId: company._id, period, storageId, fileName: file.name });
      if (!result.ok) setError(REPORT_ERROR_LABELS[result.error] ?? failMessage(null));
    } catch (e) {
      setError(failMessage(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <Panel title={`דוחות ההוצאות של הלקוח · ${formatPeriod(period)}`} icon={FileSpreadsheet}>
      {reports === undefined ? (
        <Muted>טוען…</Muted>
      ) : reports.length === 0 ? (
        <p className="text-sm text-slate-600">
          לא הועלה דוח לחודש הזה. בלי דוח, ההתאמה רצה על שורות דוח הלקוח שכבר במערכת (נתוני הדוגמה).
        </p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm">
          {reports.map((r) => {
            const FileIcon = r.fileName.toLowerCase().endsWith(".pdf") ? FileText : FileSpreadsheet;
            return (
              <li key={r._id} className="rounded-md border border-slate-200 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <FileIcon {...ICON} aria-hidden className="text-slate-400" />
                  <span className="font-medium text-slate-900" dir="ltr">
                    {r.fileName}
                  </span>
                  <Badge tone={REPORT_STATUS_TONES[r.status]}>{REPORT_STATUS_LABELS[r.status]}</Badge>
                  {r.lineCount !== null ? (
                    <span className="text-xs text-slate-500">
                      {r.lineCount} שורות נקלטו{r.rowCount !== null ? ` מתוך ${r.rowCount} שורות בקובץ` : ""}
                    </span>
                  ) : null}
                </div>
                {r.error ? <p className="mt-1 text-rose-700">{REPORT_ERROR_LABELS[r.error] ?? r.error}</p> : null}
                {r.rejectedRows.length > 0 ? (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-amber-700">{r.rejectedRows.length} שורות לא נקלטו: צריך לבדוק אותן בקובץ</summary>
                    <ul className="mt-1 list-inside list-disc text-slate-700">
                      {r.rejectedRows.map((x) => (
                        <li key={x.row}>
                          שורה {x.row}: {REJECT_REASON_LABELS[x.reason] ?? x.reason}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Upload {...ICON} aria-hidden className="text-slate-400" />
        <input
          ref={input}
          type="file"
          accept=".csv,.xlsx,.xls,.pdf"
          disabled={busy || locked}
          aria-label="העלאת דוח הוצאות"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
          className="text-sm text-slate-600 file:me-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-50 disabled:opacity-60"
        />
        <span className="text-xs text-slate-500">
          {locked ? "הריצה של החודש בתהליך או אושרה: אי אפשר להעלות עכשיו." : "Excel, CSV או PDF עד 10MB. הדוח נקרא בריצה הבאה, והקובץ נמחק אחרי הקריאה."}
        </span>
      </div>
      {busy ? <p className="mt-1 text-sm text-slate-500">מעלה…</p> : null}
      <ErrorText error={error} />
    </Panel>
  );
}

// ---------- start ----------

function StartPanel({ company, period }: { company: Company; period: string }) {
  const start = useMutation(api.reconciliation.start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Panel title="ריצת התאמה" icon={SearchCheck}>
      <p className="text-sm text-slate-600">אין עדיין ריצה לחודש {formatPeriod(period)}.</p>
      <div className="mt-3">
        <Button
          icon={SearchCheck}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await start({ companyId: company._id, period });
            } catch (e) {
              setError(failMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          התחלת ריצה
        </Button>
      </div>
      <ErrorText error={error} />
    </Panel>
  );
}

// ---------- one run ----------

function RunView({ company, runId, onPrint }: { company: Company; runId: Id<"recon_runs">; onPrint: (r: ClientReport) => void }) {
  const detail = useQuery(api.reconciliation.runDetail, { companyId: company._id, runId });
  if (detail === undefined) {
    return (
      <Panel>
        <Muted>טוען…</Muted>
      </Panel>
    );
  }
  const { run, items, suggested, unmatched, pending } = detail;
  const reviewing = run.status === "pending_review";

  return (
    <>
      <Panel>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-base font-semibold text-slate-900">ריצת התאמה · {formatPeriod(run.period)}</h2>
          <RunBadge status={run.status} />
          {run.approvedAt ? <span className="text-xs text-slate-500">אושר ב-{formatApproved(run.approvedAt)}</span> : null}
          {run.sentAt ? <span className="text-xs text-slate-500">· סומן כנשלח ב-{formatApproved(run.sentAt)}</span> : null}
        </div>
        {ACTIVE.includes(run.status) ? (
          <p className="mt-2 text-sm text-slate-600">
            הריצה בתהליך ({RUN_STATUS_LABELS[run.status]}). המסך יתעדכן לבד. ניסוח ההסברים עובר ב-Batch, ולכן יכול לקחת עד כמה דקות.
          </p>
        ) : null}
        {run.stats ? (
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Stat label="שורות שנבדקו" value={run.stats.totalLines} />
            <Stat label="הותאמו אוטומטית" value={run.stats.exactMatched} />
            <Stat label="התאמות מוצעות" value={run.stats.fuzzyMatched} />
            <Stat label="הפרש מתחת לסף" value={run.stats.withinTolerance} />
            <Stat label="חריגים" value={run.stats.discrepancies} />
          </dl>
        ) : null}
      </Panel>

      {items.length > 0 && !ACTIVE.includes(run.status) ? (
        <DiscrepancyTable company={company} items={items} editable={reviewing} pending={reviewing ? pending : 0} />
      ) : null}

      {suggested.length > 0 ? (
        <Panel title={`התאמות מוצעות (${suggested.length})`} icon={SearchCheck}>
          <p className="mb-2 text-sm text-slate-600">
            שורה בדוח הלקוח שנראית שייכת לחשבונית (אותו נוסע, עד יומיים ועד 3% הפרש), בלי קוד הזמנה תואם. כדאי לוודא שזו אותה הוצאה.
          </p>
          {suggested.map((s, i) => (
            <div key={i} className="mb-3 border-t border-slate-100 pt-3 first:border-0 first:pt-0">
              <p className="text-sm text-slate-700">
                הפרש סכום: <span dir="ltr" className="tabular-nums">{formatAmount(s.amountDiff)}</span> · הפרש תאריך:{" "}
                {s.dayDiff === 0 ? "אותו יום" : Math.abs(s.dayDiff) === 1 ? "יום אחד" : `${Math.abs(s.dayDiff)} ימים`}
              </p>
              <LinesTable lines={[s.invoice, s.expense].filter((l): l is SourceLine => l !== null)} />
            </div>
          ))}
        </Panel>
      ) : null}

      {unmatched.length > 0 ? (
        <Panel title={`שורות בדוח הלקוח בלי חיוב תואם (${unmatched.length})`} icon={TriangleAlert}>
          <p className="mb-2 text-sm text-slate-600">לא נמצאה להן חשבונית, או שנמצאו שתי חשבוניות מתאימות באותה מידה. הן נכללות בדוח ללקוח.</p>
          <LinesTable lines={unmatched} />
        </Panel>
      ) : null}

      {reviewing ? <ApprovePanel company={company} runId={run._id} pending={pending} total={items.length} /> : null}
      {reviewing ? <RerunPanel company={company} period={run.period} decided={items.length - pending} /> : null}
      {DONE.includes(run.status) ? <ExportPanel company={company} runId={run._id} status={run.status} onPrint={onPrint} /> : null}
    </>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-slate-200 px-3 py-2.5">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-xl font-semibold tabular-nums text-slate-900">{value}</dd>
    </div>
  );
}

// ---------- the discrepancies: one dense table ----------

function DiscrepancyTable({ company, items, editable, pending }: { company: Company; items: Item[]; editable: boolean; pending: number }) {
  const [decision, setDecision] = useState<DecisionValue | "all">("all");
  const [type, setType] = useState<DiscrepancyType | "all">("all");
  // The number of each discrepancy stays the one of the whole run, also when filtered
  const numbered = items.map((item, i) => ({ item, no: i + 1 }));
  const shown = numbered.filter(({ item }) => (decision === "all" || item.decision === decision) && (type === "all" || item.type === type));
  const count = (pick: (item: Item) => boolean) => items.filter(pick).length;
  const types = (Object.keys(DISCREPANCY_TYPE_LABELS) as DiscrepancyType[]).filter((t) => items.some((item) => item.type === t));

  return (
    <Panel
      flush
      title={`חריגים (${items.length})`}
      icon={TriangleAlert}
      aside={pending > 0 ? <Badge tone="warning">{pending} ממתינים להחלטה</Badge> : null}
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-2.5">
        <ListFilter {...ICON} aria-hidden className="text-slate-400" />
        <Segmented
          label="סינון לפי החלטה"
          value={decision}
          onChange={setDecision}
          options={[
            { value: "all", label: `הכל · ${items.length}` },
            ...ALL_DECISIONS.map((d) => ({ value: d, label: `${DECISION_LABELS[d]} · ${count((item) => item.decision === d)}` })),
          ]}
        />
        <select
          aria-label="סינון לפי סוג החריג"
          value={type}
          onChange={(e) => setType(e.target.value as DiscrepancyType | "all")}
          className={`${FIELD} py-1 text-xs`}
        >
          <option value="all">כל סוגי החריגים</option>
          {types.map((t) => (
            <option key={t} value={t}>
              {DISCREPANCY_TYPE_LABELS[t]} ({count((item) => item.type === t)})
            </option>
          ))}
        </select>
        <span className="ms-auto text-xs tabular-nums text-slate-500">
          מציג {shown.length} מתוך {items.length}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className={THEAD}>
            <tr>
              <Th className="w-12">#</Th>
              <Th>הזמנה</Th>
              <Th>חיוב Amadeus</Th>
              <Th>חיוב Priority</Th>
              <Th>דוח הוצאות</Th>
              <Th>הפרש</Th>
              <Th>סטטוס התאמה</Th>
              <Th>סיבת אי-התאמה</Th>
              <Th>החלטה</Th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ item, no }) => (
              <DiscrepancyRow key={item._id} company={company} item={item} no={no} editable={editable} />
            ))}
          </tbody>
        </table>
        {shown.length === 0 ? <p className="px-4 py-6 text-center text-sm text-slate-500">אין חריגים שמתאימים לסינון.</p> : null}
      </div>
    </Panel>
  );
}

const COLUMNS = 9;

function DiscrepancyRow({ company, item, no, editable }: { company: Company; item: Item; no: number; editable: boolean }) {
  const decide = useMutation(api.reconciliation.decide);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lines = [item.trip, ...item.invoices, item.expense].filter((l): l is SourceLine => l !== null);
  const first = <K extends "pnr" | "ticketNumber" | "travelerName">(key: K) => lines.find((l) => l[key])?.[key] ?? null;
  const pnr = first("pnr");
  const ticketNumber = first("ticketNumber");
  const traveler = first("travelerName");
  const Chevron = open ? ChevronDown : ChevronLeft;

  return (
    <>
      <tr className={`border-b border-slate-100 align-top transition-colors ${open ? "bg-slate-50/70" : "hover:bg-slate-50/60"}`}>
        <td className="whitespace-nowrap px-2 py-2">
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-label={`פרטים ושורות המקור של חריג ${no}`}
            className="inline-flex items-center gap-1 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <Chevron {...ICON} aria-hidden />
            <span className="text-xs tabular-nums">{no}</span>
          </button>
        </td>
        <Td>
          <div className="font-mono text-xs text-slate-900" dir="ltr">
            {pnr ?? ticketNumber ?? "—"}
          </div>
          {pnr && ticketNumber ? (
            <div className="font-mono text-xs text-slate-400" dir="ltr">
              {ticketNumber}
            </div>
          ) : null}
          {traveler ? <div className="text-xs text-slate-500">{traveler}</div> : null}
        </Td>
        <Td ltr>{item.trip ? formatAmount(item.trip.amount) : "—"}</Td>
        <Td ltr>
          {item.invoices.length > 0
            ? item.invoices.map((l, i) => (
                <div key={i} className="tabular-nums">
                  {formatAmount(l.amount)}
                </div>
              ))
            : "—"}
        </Td>
        <Td ltr>{item.expense ? formatAmount(item.expense.amount) : "—"}</Td>
        <Td>
          {item.currencyMismatch ? (
            <span className="text-xs text-amber-700">מטבעות שונים</span>
          ) : item.amountDiff ? (
            <span dir="ltr" className="font-medium tabular-nums text-slate-900">
              {formatAmount(item.amountDiff)}
            </span>
          ) : (
            "—"
          )}
        </Td>
        <Td>
          <Badge tone={DISCREPANCY_TYPE_TONES[item.type]}>{DISCREPANCY_TYPE_LABELS[item.type]}</Badge>
        </Td>
        <Td nowrap={false} className="min-w-[9rem] max-w-md">
          <button type="button" onClick={() => setOpen(!open)} className="text-start" title="הצגת ההסבר המלא">
            <span className="line-clamp-2 text-xs leading-relaxed text-slate-600">{item.explanation}</span>
          </button>
        </Td>
        <Td>
          {editable ? (
            <div role="group" aria-label={`החלטה על חריג ${no}`} className="inline-flex flex-col gap-0.5 rounded-md border border-slate-200 bg-white p-0.5">
              {DECISIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={item.decision === d}
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      await decide({ companyId: company._id, discrepancyId: item._id, decision: d });
                    } catch (e) {
                      setError(failMessage(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className={`whitespace-nowrap rounded border px-2 py-0.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                    item.decision === d ? TONE_CLASSES[DECISION_TONES[d]] : "border-transparent text-slate-500 hover:bg-slate-50 hover:text-slate-800"
                  }`}
                >
                  {DECISION_LABELS[d]}
                </button>
              ))}
            </div>
          ) : (
            <Badge tone={DECISION_TONES[item.decision]}>{DECISION_LABELS[item.decision]}</Badge>
          )}
        </Td>
      </tr>
      {open || error ? (
        <tr className="border-b border-slate-100 bg-slate-50/70">
          <td colSpan={COLUMNS} className="px-4 pb-4 pt-1">
            {open ? (
              <>
                <div className="rounded-md border border-slate-200 bg-white p-3">
                  <p className="text-sm leading-relaxed text-slate-800">{item.explanation}</p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    {item.explanationSource === "ai" ? <Badge tone="ai">הסבר AI</Badge> : <Badge>הסבר קבוע</Badge>}
                    {item.explanationSource === "ai" ? "ההסבר נוסח על ידי Claude ונבדק בקוד מול השורות." : "הסבר קבוע שנכתב בקוד מאותן שורות."} הסכומים
                    וסוג החריג חושבו בקוד.
                  </p>
                </div>
                <LinesTable lines={lines} />
              </>
            ) : null}
            <ErrorText error={error} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function LinesTable({ lines }: { lines: SourceLine[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="mt-3 overflow-x-auto rounded-md border border-slate-200 bg-white">
      <table className="w-full text-xs">
        <thead className={THEAD}>
          <tr>
            <Th>מקור</Th>
            <Th>אסמכתא</Th>
            <Th>נוסע</Th>
            <Th>PNR</Th>
            <Th>כרטיס</Th>
            <Th>תאריך</Th>
            <Th>סכום</Th>
            <Th>תיאור</Th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i} className={`${TROW} align-top`}>
              <Td>{SOURCE_LABELS[l.source]}</Td>
              <Td ltr>{l.ref ?? "—"}</Td>
              <Td>{l.travelerName ?? "—"}</Td>
              <Td ltr>{l.pnr ?? "—"}</Td>
              <Td ltr>{l.ticketNumber ?? "—"}</Td>
              <Td>{formatDay(l.date)}</Td>
              <Td ltr>{formatAmount(l.amount)}</Td>
              <td className="px-3 py-2 text-slate-600" dir={textDir(l.description)}>
                {l.description}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- approval, export, sent ----------

function ApprovePanel({ company, runId, pending, total }: { company: Company; runId: Id<"recon_runs">; pending: number; total: number }) {
  const approve = useMutation(api.reconciliation.approve);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Panel title="אישור הדוח" icon={FileCheck}>
      <p className="text-sm text-slate-600">
        {pending > 0
          ? `נשארו ${pending} מתוך ${total} חריגים בלי החלטה. אחרי שלכל חריג תהיה החלטה אפשר לאשר.`
          : "לכל החריגים יש החלטה. אחרי האישור אי אפשר לשנות החלטות, ואפשר לייצא את הדוח ללקוח."}
      </p>
      <div className="mt-3">
        <Button
          icon={FileCheck}
          disabled={busy || pending > 0}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await approve({ companyId: company._id, runId });
            } catch (e) {
              setError(failMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          אישור הדוח
        </Button>
      </div>
      <ErrorText error={error} />
    </Panel>
  );
}

/**
 * Start the month again, e.g. after the client sent a corrected report: the run on screen is
 * replaced (superseded) and its decisions are not carried over (ADR-33). Asks once before.
 */
function RerunPanel({ company, period, decided }: { company: Company; period: string; decided: number }) {
  const start = useMutation(api.reconciliation.start);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Panel title="ריצה מחדש" icon={RotateCw}>
      <p className="text-sm text-slate-600">
        למשל אחרי שהלקוח שלח דוח מתוקן: מעלים אותו למעלה ומריצים שוב. הריצה הזו תסומן &quot;הוחלפה בריצה חדשה&quot;, ולא
        יהיה אפשר לאשר אותה.
      </p>
      {confirming ? (
        <div className="mt-3 flex flex-col gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          <p>
            {decided > 0
              ? `ההחלטות שכבר סימנת (${decided}) לא יעברו לריצה החדשה: החריגים יחושבו מחדש וצריך להחליט עליהם שוב.`
              : "החריגים יחושבו מחדש."}{" "}
            להתחיל ריצה חדשה?
          </p>
          <div className="flex gap-2">
            <Button
              icon={RotateCw}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await start({ companyId: company._id, period });
                } catch (e) {
                  setError(failMessage(e));
                  setBusy(false);
                }
              }}
            >
              כן, להריץ מחדש
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
              ביטול
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3">
          <Button variant="secondary" icon={RotateCw} onClick={() => setConfirming(true)}>
            ריצה מחדש
          </Button>
        </div>
      )}
      <ErrorText error={error} />
    </Panel>
  );
}

function ExportPanel({
  company,
  runId,
  status,
  onPrint,
}: {
  company: Company;
  runId: Id<"recon_runs">;
  status: RunStatus;
  onPrint: (r: ClientReport) => void;
}) {
  const exportReport = useMutation(api.reconciliation.exportReport);
  const markSent = useMutation(api.reconciliation.markSent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(failMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="הדוח ללקוח" icon={FileText}>
      <p className="text-sm text-slate-600">
        הדוח כולל את החריגים שסומנו &quot;מאושר&quot; או &quot;לתיקון&quot; ואת שורות הלקוח בלי חיוב תואם. חריגים שסומנו &quot;לא
        רלוונטי&quot; מופיעים רק כמספר בסיכום. המערכת לא שולחת את הדוח: מורידים אותו ושולחים ללקוח.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          icon={FileSpreadsheet}
          disabled={busy}
          onClick={() => run(async () => downloadExcel(await exportReport({ companyId: company._id, runId, format: "excel" }), company.code))}
        >
          ייצוא Excel
        </Button>
        <Button icon={Printer} disabled={busy} onClick={() => run(async () => onPrint(await exportReport({ companyId: company._id, runId, format: "pdf" })))}>
          ייצוא PDF
        </Button>
        {status === "approved" ? (
          <Button variant="secondary" icon={Send} disabled={busy} onClick={() => run(() => markSent({ companyId: company._id, runId }))}>
            סימון: הדוח נשלח ללקוח
          </Button>
        ) : null}
      </div>
      <p className="mt-2 text-xs text-slate-500">PDF: נפתח חלון הדפסה. בוחרים &quot;שמירה כ-PDF&quot; (Save as PDF) כמדפסת.</p>
      <ErrorText error={error} />
    </Panel>
  );
}

// ---------- the PDF: the report, printed ----------

/** The report laid out for print (A4 landscape, globals.css). Shown only when printing; the screen is hidden then. */
function ReportPrint({ report, companyCode, onDone }: { report: ClientReport; companyCode: string; onDone: () => void }) {
  // Once per report: React runs effects twice in development, and live updates re-render the screen
  const printed = useRef<ClientReport | null>(null);
  useEffect(() => {
    if (printed.current === report) return;
    printed.current = report;
    const title = document.title;
    // The browser suggests the page title as the PDF's file name
    document.title = reportFileName(companyCode, report.period, "pdf").replace(/\.pdf$/, "");
    const done = () => {
      document.title = title;
      onDone();
    };
    window.addEventListener("afterprint", done, { once: true });
    // after the report is on the page
    setTimeout(() => window.print(), 0);
  }, [report, companyCode, onDone]);

  return (
    <div dir="rtl" className="hidden p-0 text-[11px] text-black print:block">
      <h1 className="text-xl font-bold">דוח התאמות חודשי · {report.companyName}</h1>
      <p className="mt-1">
        חודש {formatPeriod(report.period)} · אושר ב-{formatApproved(report.approvedAt)} · מצפן עסקים נסיעות ותיירות
      </p>

      <table className="mt-3 w-auto border-collapse">
        <tbody>
          <SummaryRow label="שורות שנבדקו" value={report.stats.totalLines} />
          <SummaryRow label="הותאמו אוטומטית" value={report.stats.exactMatched} />
          <SummaryRow label="התאמות מוצעות" value={report.stats.fuzzyMatched} />
          <SummaryRow label="חריגים שנמצאו" value={report.stats.discrepancies} />
          <SummaryRow
            label="מאושרים · לתיקון · לא רלוונטיים (לא בדוח)"
            value={`${report.decisions.confirmed} · ${report.decisions.to_fix} · ${report.decisions.not_relevant}`}
          />
          {report.byType.map((t) => (
            <SummaryRow key={t.type} label={DISCREPANCY_TYPE_LABELS[t.type]} value={t.count} />
          ))}
          <SummaryRow label="סך החשבוניות בחריגים" value={report.totals.invoices.map(formatAmount).join(" · ") || "0"} ltr />
          <SummaryRow label="סך ההפרשים" value={report.totals.amountDiff.map(formatAmount).join(" · ") || "0"} ltr />
        </tbody>
      </table>

      <h2 className="mt-4 text-base font-bold">חריגים ({report.rows.length})</h2>
      {report.rows.length === 0 ? (
        <p>אין חריגים לדווח.</p>
      ) : (
        <table className="mt-1 w-full border-collapse">
          <thead>
            <tr>
              {["מס׳", "סוג", "החלטה", "נוסע", "PNR", "כרטיס", "תאריך", "חשבוניות", "נסיעה", "דוח הלקוח", "הפרש", "הסבר"].map((h) => (
                <PTh key={h}>{h}</PTh>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.rows.map((r) => (
              <tr key={r.no} className="break-inside-avoid align-top">
                <PTd>{r.no}</PTd>
                <PTd>{DISCREPANCY_TYPE_LABELS[r.type]}</PTd>
                <PTd>{DECISION_LABELS[r.decision]}</PTd>
                <PTd>{r.travelerName ?? ""}</PTd>
                <PTd ltr>{r.pnr ?? ""}</PTd>
                <PTd ltr>{r.ticketNumber ?? ""}</PTd>
                <PTd>{r.date ? formatDay(r.date) : ""}</PTd>
                <PTd ltr>{r.invoiceAmounts.map(formatAmount).join(" + ")}</PTd>
                <PTd ltr>{r.tripAmount ? formatAmount(r.tripAmount) : ""}</PTd>
                <PTd ltr>{r.clientAmount ? formatAmount(r.clientAmount) : ""}</PTd>
                <PTd ltr>{r.amountDiff ? formatAmount(r.amountDiff) : ""}</PTd>
                <td className="border border-slate-400 px-1 py-0.5">{r.explanation}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {report.unmatchedClientLines.length > 0 ? (
        <>
          <h2 className="mt-4 text-base font-bold">שורות בדוח ההוצאות בלי חיוב תואם ({report.unmatchedClientLines.length})</h2>
          <table className="mt-1 w-full border-collapse">
            <thead>
              <tr>
                {["קובץ ושורה", "נוסע", "PNR", "תאריך", "סכום", "תיאור"].map((h) => (
                  <PTh key={h}>{h}</PTh>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.unmatchedClientLines.map((l, i) => (
                <tr key={i} className="break-inside-avoid align-top">
                  <PTd ltr>{l.ref ?? ""}</PTd>
                  <PTd>{l.travelerName ?? ""}</PTd>
                  <PTd ltr>{l.pnr ?? ""}</PTd>
                  <PTd>{formatDay(l.date)}</PTd>
                  <PTd ltr>{formatAmount(l.amount)}</PTd>
                  <td className="border border-slate-400 px-1 py-0.5" dir={textDir(l.description)}>
                    {l.description}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      <p className="mt-4 text-[10px]">הסכומים וסוגי החריגים חושבו בקוד מתוך Amadeus, Priority ודוח ההוצאות. הדוח נבדק ואושר על ידי הנהלת החשבונות.</p>
    </div>
  );
}

function SummaryRow({ label, value, ltr }: { label: string; value: ReactNode; ltr?: boolean }) {
  return (
    <tr>
      <td className="border border-slate-400 px-2 py-0.5 font-medium">{label}</td>
      <td className="border border-slate-400 px-2 py-0.5">{ltr ? <span dir="ltr">{value}</span> : value}</td>
    </tr>
  );
}

const PTh = ({ children }: { children: ReactNode }) => (
  <th className="border border-slate-400 bg-slate-100 px-1 py-0.5 text-start font-semibold">{children}</th>
);
const PTd = ({ children, ltr }: { children: ReactNode; ltr?: boolean }) => (
  <td className="whitespace-nowrap border border-slate-400 px-1 py-0.5">{ltr ? <span dir="ltr">{children}</span> : children}</td>
);
