"use client";

// The on-call agent's screen (spec.md §3.3 steps 6-7, issue #41), mobile first: the open tickets of
// every company the agent covers, urgent first, live; one traveler file; and the three buttons
// (take / send reply to the traveler / resolved). The change itself is done by hand in Amadeus.
// Each company is read through its own tenant query (ADR-27), so isolation stays in the server.
// The open ticket is in the URL (?company=NOVA&ticket=…), so a link opens it directly.
// Design system (ADR-36): a dense table on a wide screen, cards on a phone.
import { useMutation, useQueries, useQuery } from "convex/react";
import {
  ArrowRight,
  Check,
  CircleCheck,
  Clock,
  MessageCircle,
  Phone,
  Scale,
  Send,
  Sparkles,
  Ticket,
  UserCheck,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { TicketDetail, TicketItem, TicketMessage } from "@/convex/changeTickets";
import {
  ACTION_LABELS,
  BOOKING_STATUS_LABELS,
  DELIVERY_LABELS,
  ESCALATION_LABELS,
  POLICY_RULE_LABELS,
  TICKET_STATUS_LABELS,
  TICKET_STATUS_TONES,
  errorMessage,
} from "@/src/lib/labels";
import { textDir } from "@/src/lib/textDir";
import { Badge, Button, ErrorText, FIELD, ICON, Meta, Muted, Panel, Quote, THEAD, Th } from "./ui";
import type { Company } from "./WorkScreen";

type Role = Doc<"staff">["role"];
type Item = TicketItem & { company: Company };

const ON_CALL_ROLES: readonly Role[] = ["on_call", "manager", "admin"];
const MAX_REPLY_CHARS = 2000; // convex/changeTickets.ts

/** Urgent first, then the longest waiting; resolved last, newest first (as convex/changeTickets.ts). */
function byPriority(a: Item, b: Item): number {
  const done = (t: Item) => (t.status === "resolved" ? 1 : 0);
  if (done(a) !== done(b)) return done(a) - done(b);
  if (done(a) === 1) return (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0);
  const urgent = (t: Item) => (t.urgency === "urgent" ? 0 : 1);
  if (urgent(a) !== urgent(b)) return urgent(a) - urgent(b);
  return a.createdAt - b.createdAt;
}

/** The current time, ticking every minute (for "waiting 12 min"). */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

export function OnCallScreen({ companies, role }: { companies: Company[]; role: Role }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const allowed = ON_CALL_ROLES.includes(role);

  // One live tenant query per company (ADR-27): the server checks each company on its own.
  // useQueries resubscribes whenever this object changes, so it must keep its identity between
  // renders: a new object on every render loops forever (React #301, issue #59).
  const companyIds = companies.map((c) => c._id).join(",");
  const queries = useMemo(
    () =>
      allowed && companyIds
        ? Object.fromEntries(
            companyIds.split(",").map((id) => [id, { query: api.changeTickets.queue, args: { companyId: id as Id<"companies"> } }]),
          )
        : {},
    [allowed, companyIds],
  );
  const results = useQueries(queries);
  const loading = companies.some((c) => results[c._id] === undefined);
  const items = useMemo(() => {
    const all: Item[] = [];
    for (const c of companies) {
      const r = results[c._id];
      if (Array.isArray(r)) all.push(...(r as TicketItem[]).map((t) => ({ ...t, company: c })));
    }
    return all.sort(byPriority);
  }, [companies, results]);
  const failed = companies.filter((c) => results[c._id] instanceof Error);

  // The number of open tickets in the tab title, so it shows on a phone's tab list too
  const openCount = items.filter((t) => t.status === "open").length;
  useEffect(() => {
    const before = document.title;
    document.title = openCount > 0 ? `(${openCount}) תורנות · מצפן AI` : "תורנות · מצפן AI";
    return () => {
      document.title = before;
    };
  }, [openCount]);

  if (!allowed) {
    return (
      <main className="p-4">
        <Panel>המסך הזה מיועד לתורנים ולמנהלים בלבד.</Panel>
      </main>
    );
  }

  const ticketId = params.get("ticket") as Id<"change_tickets"> | null;
  const ticketCompany = companies.find((c) => c.code === params.get("company")) ?? null;
  const open = (item: Item) => router.push(`${pathname}?company=${item.company.code}&ticket=${item._id}`);
  const back = () => router.push(pathname);
  const selected = ticketId && ticketCompany ? { ticketId, company: ticketCompany } : null;

  return (
    <main dir="ltr" className="grid flex-1 grid-cols-1 gap-4 p-3 sm:p-4 lg:grid-cols-[28rem_minmax(0,1fr)] lg:p-6 xl:grid-cols-[32rem_minmax(0,1fr)]">
      {/* On a phone: the list, or the open ticket. From lg: both side by side. */}
      <aside
        dir="rtl"
        className={`${selected ? "hidden lg:flex" : "flex"} max-h-[calc(100vh-8.5rem)] flex-col overflow-hidden rounded-lg border border-slate-200/80 bg-white shadow-sm`}
      >
        <header className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2.5">
          <Clock {...ICON} aria-hidden className="text-slate-400" />
          <h2 className="shrink-0 text-sm font-semibold text-slate-900">פניות לילה</h2>
          {openCount > 0 ? <Badge tone="danger">{openCount} פתוחות</Badge> : null}
          <span className="ms-auto text-xs text-slate-400">דחופות קודם, אחר כך לפי זמן המתנה</span>
        </header>
        {failed.length > 0 ? (
          <p role="alert" className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
            לא נטענו הפניות של: {failed.map((c) => c.name).join(", ")}
          </p>
        ) : null}
        <TicketList items={items} loading={loading} selected={ticketId} showCompany={companies.length > 1} onOpen={open} />
      </aside>
      <div dir="rtl" className={`${selected ? "block" : "hidden lg:block"} min-w-0`}>
        {selected ? (
          <TicketView key={selected.ticketId} company={selected.company} ticketId={selected.ticketId} onBack={back} />
        ) : (
          <Panel>
            <Muted>בחר/י פנייה מהרשימה כדי לראות את תיק הנוסע.</Muted>
          </Panel>
        )}
      </div>
    </main>
  );
}

// ---------- the list: cards on a phone, a table from lg ----------

function TicketList({
  items,
  loading,
  selected,
  showCompany,
  onOpen,
}: {
  items: Item[];
  loading: boolean;
  selected: string | null;
  showCompany: boolean;
  onOpen: (item: Item) => void;
}) {
  const now = useNow();
  if (loading && items.length === 0) return <p className="p-4 text-sm text-slate-500">טוען…</p>;
  if (items.length === 0) return <p className="p-4 text-sm text-slate-500">אין פניות לילה. פנייה חדשה תופיע כאן מיד.</p>;
  const when = (item: Item) => (item.status === "resolved" ? formatTime(item.resolvedAt ?? item.createdAt) : waiting(now - item.createdAt));
  const urgentOpen = (item: Item) => item.urgency === "urgent" && item.status !== "resolved";

  return (
    <div className="flex-1 overflow-y-auto">
      {/* a phone: cards */}
      <ul className="divide-y divide-slate-100 lg:hidden">
        {items.map((item) => (
          <li key={item._id}>
            <button
              type="button"
              onClick={() => onOpen(item)}
              className={`w-full border-s-2 px-4 py-3 text-start transition-colors ${
                urgentOpen(item) ? "border-rose-500 bg-rose-50/40" : selected === item._id ? "border-indigo-600 bg-slate-50" : "border-transparent"
              } hover:bg-slate-50`}
            >
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-medium text-slate-900">{item.travelerName ?? "נוסע לא מזוהה"}</span>
                {item.pnr ? (
                  <span className="font-mono text-xs text-slate-500" dir="ltr">
                    {item.pnr}
                  </span>
                ) : null}
                <span className="ms-auto shrink-0 text-xs tabular-nums text-slate-400">{when(item)}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                <TicketStatusBadge status={item.status} />
                {urgentOpen(item) ? <Badge tone="danger">דחוף</Badge> : null}
                <span className="text-slate-700">{ACTION_LABELS[item.requestedAction]}</span>
                <Owner item={item} />
                {showCompany ? <span className="text-slate-500">· {item.company.name}</span> : null}
              </div>
              <div dir={textDir(item.preview)} className="mt-1 line-clamp-2 text-start text-xs leading-relaxed text-slate-500">
                {item.escalationReason ? `${ESCALATION_LABELS[item.escalationReason]} · ` : ""}
                {item.preview}
              </div>
            </button>
          </li>
        ))}
      </ul>

      {/* a wide screen: one dense table */}
      <table className="hidden w-full text-sm lg:table">
        <thead className={`sticky top-0 ${THEAD}`}>
          <tr>
            <Th>נוסע · PNR</Th>
            <Th>בקשה</Th>
            <Th>סטטוס</Th>
            <Th className="text-end">המתנה</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr
              key={item._id}
              onClick={() => onOpen(item)}
              className={`cursor-pointer border-b border-slate-100 transition-colors last:border-0 hover:bg-slate-50 ${
                selected === item._id ? "bg-slate-50" : urgentOpen(item) ? "bg-rose-50/40" : ""
              }`}
            >
              <td
                className={`border-s-2 px-3 py-2.5 align-top ${
                  urgentOpen(item) ? "border-rose-500" : selected === item._id ? "border-indigo-600" : "border-transparent"
                }`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(item);
                  }}
                  className="text-start font-medium text-slate-900 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
                >
                  {item.travelerName ?? "נוסע לא מזוהה"}
                </button>
                <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-slate-500">
                  {item.pnr ? (
                    <span className="font-mono" dir="ltr">
                      {item.pnr}
                    </span>
                  ) : null}
                  {showCompany ? <span>{item.company.name}</span> : null}
                </div>
              </td>
              <td className="px-3 py-2.5 align-top">
                <div className="text-slate-800">{ACTION_LABELS[item.requestedAction]}</div>
                {item.escalationReason ? <div className="text-xs text-rose-700">{ESCALATION_LABELS[item.escalationReason]}</div> : null}
              </td>
              <td className="px-3 py-2.5 align-top">
                <div className="flex flex-wrap items-center gap-1">
                  <TicketStatusBadge status={item.status} />
                  {urgentOpen(item) ? <Badge tone="danger">דחוף</Badge> : null}
                </div>
                <div className="mt-0.5 text-xs">
                  <Owner item={item} />
                </div>
              </td>
              <td className="whitespace-nowrap px-3 py-2.5 text-end align-top text-xs tabular-nums text-slate-500">{when(item)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Owner({ item }: { item: Item }) {
  if (item.mine) return <span className="font-medium text-teal-700">אצלי</span>;
  if (item.taken && item.status !== "resolved") return <span className="text-slate-500">נלקחה</span>;
  return null;
}

// ---------- one ticket: the traveler file ----------

function TicketView({ company, ticketId, onBack }: { company: Company; ticketId: Id<"change_tickets">; onBack: () => void }) {
  const detail = useQuery(api.changeTickets.detail, { companyId: company._id, ticketId });

  const backButton = (
    <button
      type="button"
      onClick={onBack}
      className="inline-flex items-center gap-1.5 self-start rounded-md px-1 py-1 text-sm text-slate-600 hover:text-slate-900 lg:hidden"
    >
      <ArrowRight {...ICON} aria-hidden className="text-slate-400" />
      חזרה לרשימה
    </button>
  );
  if (detail === undefined) return <Panel>{backButton} טוען…</Panel>;
  if (detail === null) return <Panel>{backButton} הפנייה לא נמצאה בחברה הזו.</Panel>;
  const { ticket, traveler, booking, policy } = detail;

  return (
    <div className="flex flex-col gap-4">
      {backButton}
      <Panel>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">{traveler ? traveler.name : "נוסע לא מזוהה"}</h2>
              {traveler ? (
                <span className="font-mono text-xs text-slate-500" dir="ltr">
                  {traveler.travelerRef}
                </span>
              ) : null}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
              <TicketStatusBadge status={ticket.status} />
              {ticket.urgency === "urgent" ? <Badge tone="danger">דחוף</Badge> : null}
              <span className="font-medium text-slate-800">{ACTION_LABELS[ticket.requestedAction]}</span>
              {ticket.escalationReason ? <span className="text-rose-700">· {ESCALATION_LABELS[ticket.escalationReason]}</span> : null}
              <span className="text-slate-500">· {company.name}</span>
              <Meta icon={Clock}>נפתחה {formatTime(ticket.createdAt)}</Meta>
            </div>
          </div>
          {traveler?.phone ? (
            <a
              href={`tel:${traveler.phone}`}
              className="ms-auto inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 shadow-sm hover:bg-slate-50"
            >
              <Phone {...ICON} aria-hidden className="text-slate-400" />
              <span dir="ltr">{traveler.phone}</span>
            </a>
          ) : null}
        </div>
      </Panel>

      <Actions company={company} detail={detail} />

      <Panel title="סיכום לתורן" icon={Sparkles} aside={<Badge tone="ai">הוכן ע״י הבוט</Badge>}>
        <p dir={textDir(ticket.summary)} className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
          {ticket.summary}
        </p>
        {ticket.estimatedFee ? (
          <p className="mt-2 text-sm text-slate-700">
            עלות שינוי משוערת (מתוך התנאים):{" "}
            <span dir="ltr" className="font-semibold tabular-nums text-slate-900">
              {formatMoney(ticket.estimatedFee)}
            </span>
          </p>
        ) : null}
      </Panel>

      <Panel title="ההזמנה ותנאי הכרטיס" icon={Ticket}>
        {booking ? (
          <>
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-slate-500">PNR</span>
              <span dir="ltr" className="font-mono font-semibold text-slate-900">
                {booking.pnr}
              </span>
              <Badge>{BOOKING_STATUS_LABELS[booking.status]}</Badge>
            </p>
            <ul className="mt-3 divide-y divide-slate-100 rounded-md border border-slate-200 text-sm">
              {booking.segments.map((s, i) => (
                <li key={i} className="flex gap-3 px-3 py-2">
                  <span className="w-20 shrink-0 tabular-nums text-slate-500">{formatDate(s.date)}</span>
                  <span dir={textDir(s.description)} className="text-slate-800">
                    {s.description}
                  </span>
                </li>
              ))}
            </ul>
            {ticket.verifiedQuotes.length > 0 ? (
              <div className="mt-4">
                <p className="mb-1.5 text-xs font-medium text-slate-500">תנאי הכרטיס שנשלפו אוטומטית (נבדקו מילה במילה מול הכרטיס):</p>
                <div className="flex flex-col gap-2">
                  {ticket.verifiedQuotes.map((q, i) => (
                    <Quote key={i} dir={textDir(q)}>
                      {q}
                    </Quote>
                  ))}
                </div>
              </div>
            ) : null}
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-slate-600 hover:text-slate-900">תנאי הכרטיס המלאים</summary>
              <p
                dir={textDir(booking.fareRulesText)}
                className="mt-2 whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700"
              >
                {booking.fareRulesText}
              </p>
            </details>
          </>
        ) : (
          <Muted>הנוסע לא אומת, ולכן לא שויכה הזמנה. יש לאמת מול הנוסע לפני כל פעולה.</Muted>
        )}
      </Panel>

      <Panel title="נוהל החברה" icon={Scale} aside={policy ? <span className="text-xs text-slate-500">גרסה {policy.version}</span> : null}>
        {policy && policy.rules.length > 0 ? (
          <ul className="space-y-2">
            {policy.rules.map((r) => (
              <li key={r.ruleKey} className="text-sm">
                <span className="font-medium text-slate-800">{POLICY_RULE_LABELS[r.ruleKey] ?? r.ruleKey}:</span>{" "}
                <q dir={textDir(r.quote)} className="text-slate-600">
                  {r.quote}
                </q>
              </li>
            ))}
          </ul>
        ) : (
          <Muted>אין בנוהל כלל שנוגע לבקשה הזו.</Muted>
        )}
      </Panel>

      <Panel title="השיחה" icon={MessageCircle}>
        <Conversation messages={detail.messages} />
      </Panel>
    </div>
  );
}

function Conversation({ messages }: { messages: TicketMessage[] }) {
  if (messages.length === 0) return <Muted>אין הודעות.</Muted>;
  const who = { traveler: "הנוסע", bot: "הבוט", agent: "התורן" } as const;
  const style = {
    traveler: "me-8 border border-slate-200 bg-slate-50",
    bot: "ms-8 border border-indigo-100 bg-indigo-50/50",
    agent: "ms-8 border border-teal-100 bg-teal-50/50",
  } as const;
  return (
    <ol className="flex flex-col gap-2">
      {messages.map((m) => (
        <li key={m._id} className={`rounded-lg p-2.5 text-sm ${style[m.author]}`}>
          <div className="mb-1 flex gap-2 text-xs text-slate-500">
            <span className="font-medium text-slate-700">{who[m.author]}</span>
            <span className="tabular-nums">{formatTime(m.at)}</span>
            {m.delivery ? <span className="ms-auto">{DELIVERY_LABELS[m.delivery.status]}</span> : null}
          </div>
          <p dir={textDir(m.text)} className="whitespace-pre-wrap leading-relaxed text-slate-800">
            {m.text}
          </p>
        </li>
      ))}
    </ol>
  );
}

// ---------- the three buttons ----------

function Actions({ company, detail }: { company: Company; detail: TicketDetail }) {
  const take = useMutation(api.changeTickets.take);
  const reply = useMutation(api.changeTickets.reply);
  const resolve = useMutation(api.changeTickets.resolve);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmResolve, setConfirmResolve] = useState(false);
  const now = useNow();
  const args = { companyId: company._id, ticketId: detail.ticket._id };

  const run = async (action: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (done) setNotice(done);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const { ticket, whatsapp } = detail;
  if (ticket.status === "resolved") {
    return (
      <Panel>
        <p className="flex items-center gap-2 text-sm text-slate-600">
          <CircleCheck {...ICON} aria-hidden className="text-slate-400" />
          הפנייה טופלה {ticket.resolvedAt ? formatTime(ticket.resolvedAt) : ""}.
        </p>
      </Panel>
    );
  }

  const windowOpen = whatsapp.windowEndsAt !== null && now <= whatsapp.windowEndsAt;
  return (
    <Panel title="טיפול בפנייה" icon={UserCheck}>
      <div className="flex flex-col gap-3">
        {detail.canTake ? (
          <Button icon={UserCheck} onClick={() => run(() => take(args))} disabled={busy}>
            {ticket.taken ? "להעביר אליי" : "לקחתי"}
          </Button>
        ) : ticket.mine ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
            <Badge tone="review">אצלך</Badge>
            בצע/י את השינוי ב-Amadeus, ענה/י לנוסע, ואז סמן/י &quot;טופל&quot;.
          </p>
        ) : (
          <Muted>תורן/ית אחר/ת מטפל/ת בפנייה.</Muted>
        )}

        {detail.canReply ? (
          <div className="flex flex-col gap-2">
            <label htmlFor="reply" className="text-sm font-medium text-slate-800">
              תשובה לנוסע בוואטסאפ
            </label>
            <textarea
              id="reply"
              dir={textDir(text)}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              maxLength={MAX_REPLY_CHARS}
              className={`${FIELD} w-full`}
            />
            <div>
              <Button
                icon={Send}
                onClick={() =>
                  run(async () => {
                    const { mode } = await reply({ ...args, text });
                    setText("");
                    setNotice(mode === "simulator" ? "התשובה נשמרה (שליחה מדומה: וואטסאפ עוד לא מחובר)." : "התשובה בדרך לנוסע.");
                  })
                }
                disabled={busy || text.trim() === "" || !windowOpen || !whatsapp.recipient}
              >
                שליחת תשובה לנוסע
              </Button>
            </div>
            {!whatsapp.recipient ? <p className="text-xs text-rose-700">אין לנוסע מספר טלפון.</p> : null}
            {whatsapp.recipient && !windowOpen ? (
              <p className="text-xs text-rose-700">עברו 24 שעות מההודעה האחרונה של הנוסע: אפשר לשלוח רק הודעת תבנית מאושרת. יש להתקשר לנוסע.</p>
            ) : null}
            {whatsapp.mode === "simulator" ? <p className="text-xs text-slate-500">וואטסאפ לא מחובר: התשובה נשמרת ולא יוצאת.</p> : null}
          </div>
        ) : null}

        {detail.canResolve ? (
          confirmResolve ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 bg-slate-50 p-3">
              <span className="text-sm text-slate-700">השינוי בוצע ב-Amadeus והנוסע קיבל תשובה?</span>
              <Button icon={Check} onClick={() => run(() => resolve(args)).then(() => setConfirmResolve(false))} disabled={busy}>
                כן, טופל
              </Button>
              <Button variant="secondary" onClick={() => setConfirmResolve(false)} disabled={busy}>
                ביטול
              </Button>
            </div>
          ) : (
            <div>
              <Button variant="secondary" icon={CircleCheck} onClick={() => setConfirmResolve(true)} disabled={busy}>
                טופל
              </Button>
            </div>
          )
        ) : null}

        {notice ? (
          <p className="flex items-center gap-1.5 text-sm text-emerald-700">
            <Check {...ICON} aria-hidden />
            {notice}
          </p>
        ) : null}
        <ErrorText error={error} />
      </div>
    </Panel>
  );
}

// ---------- small parts ----------

function TicketStatusBadge({ status }: { status: TicketItem["status"] }) {
  return <Badge tone={TICKET_STATUS_TONES[status]}>{TICKET_STATUS_LABELS[status]}</Badge>;
}

const timeFormat = new Intl.DateTimeFormat("he-IL", {
  timeZone: "Asia/Jerusalem",
  day: "numeric",
  month: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatTime(at: number): string {
  return timeFormat.format(new Date(at));
}

/** How long a ticket has waited: "5 דק׳", "2 ש׳ 10 דק׳". */
function waiting(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `ממתינה ${minutes} דק׳`;
  return `ממתינה ${Math.floor(minutes / 60)} ש׳ ${minutes % 60} דק׳`;
}

/** yyyy-mm-dd → d.m.yyyy */
function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${Number(d)}.${Number(m)}.${y}`;
}

function formatMoney(money: { amount: number; currency: string }): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: money.currency, maximumFractionDigits: 0 }).format(money.amount);
}
