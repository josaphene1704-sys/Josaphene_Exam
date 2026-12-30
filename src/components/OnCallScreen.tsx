"use client";

// The on-call agent's screen (spec.md §3.3 steps 6-7, issue #41), mobile first: the open tickets of
// every company the agent covers, urgent first, live; one traveler file; and the three buttons
// (take / send reply to the traveler / resolved). The change itself is done by hand in Amadeus.
// Each company is read through its own tenant query (ADR-27), so isolation stays in the server.
// The open ticket is in the URL (?company=NOVA&ticket=…), so a link opens it directly.
import { useMutation, useQueries, useQuery } from "convex/react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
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
  TICKET_STATUS_STYLES,
  errorMessage,
} from "@/src/lib/labels";
import { textDir } from "@/src/lib/textDir";
import { Button, ErrorText, type Company } from "./WorkScreen";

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
    <main dir="ltr" className="grid flex-1 grid-cols-1 gap-4 p-3 sm:p-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      {/* On a phone: the list, or the open ticket. From lg: both side by side. */}
      <aside
        dir="rtl"
        className={`${selected ? "hidden lg:flex" : "flex"} max-h-[calc(100vh-6rem)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white`}
      >
        <h2 className="flex items-center gap-2 border-b border-slate-200 px-4 py-2 font-semibold">
          פניות לילה
          {openCount > 0 ? <span className="rounded-full bg-red-600 px-2 text-xs text-white">{openCount} פתוחות</span> : null}
        </h2>
        {failed.length > 0 ? (
          <p role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-800">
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
            <p className="text-slate-600">בחר/י פנייה מהרשימה כדי לראות את תיק הנוסע.</p>
          </Panel>
        )}
      </div>
    </main>
  );
}

// ---------- the list ----------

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
  return (
    <ul className="flex-1 divide-y divide-slate-100 overflow-y-auto">
      {items.map((item) => {
        const urgentOpen = item.urgency === "urgent" && item.status !== "resolved";
        return (
          <li key={item._id}>
            <button
              type="button"
              onClick={() => onOpen(item)}
              className={`w-full px-4 py-3 text-start hover:bg-slate-50 ${selected === item._id ? "bg-sky-50" : ""} ${urgentOpen ? "border-s-4 border-red-500" : ""}`}
            >
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <TicketStatusBadge status={item.status} />
                {urgentOpen ? <span className="rounded-full bg-red-600 px-2 py-0.5 font-medium text-white">דחוף</span> : null}
                <span className="text-slate-600">{ACTION_LABELS[item.requestedAction]}</span>
                {item.mine ? <span className="text-sky-700">אצלי</span> : item.taken && item.status !== "resolved" ? <span className="text-slate-500">נלקחה</span> : null}
                <span className="ms-auto text-slate-400">
                  {item.status === "resolved" ? formatTime(item.resolvedAt ?? item.createdAt) : waiting(now - item.createdAt)}
                </span>
              </div>
              <div className="mt-1 text-sm font-medium">
                {item.travelerName ?? "נוסע לא מזוהה"}
                {item.pnr ? (
                  <span className="ms-2 text-xs font-normal text-slate-500" dir="ltr">
                    {item.pnr}
                  </span>
                ) : null}
                {showCompany ? <span className="ms-2 text-xs font-normal text-slate-500">· {item.company.name}</span> : null}
              </div>
              <div dir={textDir(item.preview)} className="mt-0.5 line-clamp-2 text-start text-xs text-slate-600">
                {item.escalationReason ? `${ESCALATION_LABELS[item.escalationReason]} · ` : ""}
                {item.preview}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ---------- one ticket: the traveler file ----------

function TicketView({ company, ticketId, onBack }: { company: Company; ticketId: Id<"change_tickets">; onBack: () => void }) {
  const detail = useQuery(api.changeTickets.detail, { companyId: company._id, ticketId });

  const backButton = (
    <button type="button" onClick={onBack} className="text-sm text-sky-700 hover:underline lg:hidden">
      → חזרה לרשימה
    </button>
  );
  if (detail === undefined) return <Panel>{backButton} טוען…</Panel>;
  if (detail === null) return <Panel>{backButton} הפנייה לא נמצאה בחברה הזו.</Panel>;
  const { ticket, traveler, booking, policy } = detail;

  return (
    <div className="flex flex-col gap-3">
      {backButton}
      <Panel>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <TicketStatusBadge status={ticket.status} />
          {ticket.urgency === "urgent" ? <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-medium text-white">דחוף</span> : null}
          <span className="font-semibold">{ACTION_LABELS[ticket.requestedAction]}</span>
          {ticket.escalationReason ? <span className="text-red-700">· {ESCALATION_LABELS[ticket.escalationReason]}</span> : null}
          <span className="text-slate-500">· {company.name}</span>
          <span className="ms-auto text-xs text-slate-500">נפתחה {formatTime(ticket.createdAt)}</span>
        </div>
        {traveler ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <span className="text-base font-semibold">{traveler.name}</span>
            <span className="text-xs text-slate-500" dir="ltr">
              {traveler.travelerRef}
            </span>
            {traveler.phone ? (
              <a href={`tel:${traveler.phone}`} className="ms-auto rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100">
                📞 <span dir="ltr">{traveler.phone}</span>
              </a>
            ) : null}
          </div>
        ) : null}
      </Panel>

      <Actions company={company} detail={detail} />

      <Panel title="סיכום לתורן">
        <p dir={textDir(ticket.summary)} className="whitespace-pre-wrap text-sm leading-relaxed">
          {ticket.summary}
        </p>
        {ticket.estimatedFee ? (
          <p className="mt-2 text-sm">
            עלות שינוי משוערת (מתוך התנאים): <span dir="ltr" className="font-semibold">{formatMoney(ticket.estimatedFee)}</span>
          </p>
        ) : null}
      </Panel>

      <Panel title="ההזמנה">
        {booking ? (
          <>
            <p className="text-sm">
              PNR <span dir="ltr" className="font-semibold">{booking.pnr}</span> · {BOOKING_STATUS_LABELS[booking.status]}
            </p>
            <ul className="mt-2 space-y-1 text-sm">
              {booking.segments.map((s, i) => (
                <li key={i} className="flex gap-2">
                  <span className="w-20 shrink-0 text-slate-500">{formatDate(s.date)}</span>
                  <span dir={textDir(s.description)}>{s.description}</span>
                </li>
              ))}
            </ul>
            {ticket.verifiedQuotes.length > 0 ? (
              <div className="mt-3">
                <p className="text-xs font-semibold text-slate-600">ציטוטים מתנאי הכרטיס (נבדקו מילה במילה):</p>
                <ul className="mt-1 space-y-1">
                  {ticket.verifiedQuotes.map((q, i) => (
                    <li key={i} className="border-s-2 border-sky-300 ps-2 text-sm">
                      <q dir={textDir(q)}>{q}</q>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-sky-700">תנאי הכרטיס המלאים</summary>
              <p dir={textDir(booking.fareRulesText)} className="mt-2 whitespace-pre-wrap rounded-md bg-slate-50 p-3 text-xs leading-relaxed">
                {booking.fareRulesText}
              </p>
            </details>
          </>
        ) : (
          <p className="text-sm text-slate-600">הנוסע לא אומת, ולכן לא שויכה הזמנה. יש לאמת מול הנוסע לפני כל פעולה.</p>
        )}
      </Panel>

      <Panel title="נוהל החברה">
        {policy && policy.rules.length > 0 ? (
          <>
            <ul className="space-y-2">
              {policy.rules.map((r) => (
                <li key={r.ruleKey} className="text-sm">
                  <span className="font-medium">{POLICY_RULE_LABELS[r.ruleKey] ?? r.ruleKey}:</span>{" "}
                  <q dir={textDir(r.quote)} className="text-slate-700">
                    {r.quote}
                  </q>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-slate-500">נוהל גרסה {policy.version}</p>
          </>
        ) : (
          <p className="text-sm text-slate-600">אין בנוהל כלל שנוגע לבקשה הזו.</p>
        )}
      </Panel>

      <Panel title="השיחה">
        <Conversation messages={detail.messages} />
      </Panel>
    </div>
  );
}

function Conversation({ messages }: { messages: TicketMessage[] }) {
  if (messages.length === 0) return <p className="text-sm text-slate-500">אין הודעות.</p>;
  const who = { traveler: "הנוסע", bot: "הבוט", agent: "התורן" } as const;
  const style = {
    traveler: "me-8 bg-slate-100",
    bot: "ms-8 bg-white border border-slate-200",
    agent: "ms-8 bg-sky-50 border border-sky-200",
  } as const;
  return (
    <ol className="flex flex-col gap-2">
      {messages.map((m) => (
        <li key={m._id} className={`rounded-lg p-2 text-sm ${style[m.author]}`}>
          <div className="mb-1 flex gap-2 text-xs text-slate-500">
            <span className="font-medium">{who[m.author]}</span>
            <span>{formatTime(m.at)}</span>
            {m.delivery ? <span className="ms-auto">{DELIVERY_LABELS[m.delivery.status]}</span> : null}
          </div>
          <p dir={textDir(m.text)} className="whitespace-pre-wrap leading-relaxed">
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
        <p className="text-sm text-slate-600">הפנייה טופלה {ticket.resolvedAt ? formatTime(ticket.resolvedAt) : ""}.</p>
      </Panel>
    );
  }

  const windowOpen = whatsapp.windowEndsAt !== null && now <= whatsapp.windowEndsAt;
  return (
    <section className="flex flex-col gap-3 rounded-xl border-2 border-sky-200 bg-white p-4">
      {detail.canTake ? (
        <Button onClick={() => run(() => take(args))} disabled={busy}>
          {ticket.taken ? "להעביר אליי" : "לקחתי"}
        </Button>
      ) : ticket.mine ? (
        <p className="text-sm text-sky-800">הפנייה אצלך. בצע/י את השינוי ב-Amadeus, ענה/י לנוסע, ואז סמן/י "טופל".</p>
      ) : (
        <p className="text-sm text-slate-600">תורן/ית אחר/ת מטפל/ת בפנייה.</p>
      )}

      {detail.canReply ? (
        <div className="flex flex-col gap-2">
          <label htmlFor="reply" className="text-sm font-medium">
            תשובה לנוסע בוואטסאפ
          </label>
          <textarea
            id="reply"
            dir={textDir(text)}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            maxLength={MAX_REPLY_CHARS}
            className="w-full rounded-md border border-slate-300 p-2 text-sm"
          />
          <Button
            onClick={() =>
              run(async () => {
                const { mode } = await reply({ ...args, text });
                setText("");
                setNotice(mode === "simulator" ? "התשובה נשמרה (שליחה מדומה: וואטסאפ עוד לא מחובר)." : "התשובה בדרך לנוסע.");
              })
            }
            disabled={busy || text.trim() === "" || !windowOpen || !whatsapp.recipient}
          >
            שלח תשובה לנוסע
          </Button>
          {!whatsapp.recipient ? <p className="text-xs text-red-700">אין לנוסע מספר טלפון.</p> : null}
          {whatsapp.recipient && !windowOpen ? (
            <p className="text-xs text-red-700">עברו 24 שעות מההודעה האחרונה של הנוסע: אפשר לשלוח רק הודעת תבנית מאושרת. יש להתקשר לנוסע.</p>
          ) : null}
          {whatsapp.mode === "simulator" ? <p className="text-xs text-slate-500">וואטסאפ לא מחובר: התשובה נשמרת ולא יוצאת.</p> : null}
        </div>
      ) : null}

      {detail.canResolve ? (
        confirmResolve ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm">השינוי בוצע ב-Amadeus והנוסע קיבל תשובה?</span>
            <Button onClick={() => run(() => resolve(args)).then(() => setConfirmResolve(false))} disabled={busy}>
              כן, טופל
            </Button>
            <Button variant="secondary" onClick={() => setConfirmResolve(false)} disabled={busy}>
              ביטול
            </Button>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setConfirmResolve(true)} disabled={busy}>
            טופל
          </Button>
        )
      ) : null}

      {notice ? <p className="text-sm text-emerald-700">{notice}</p> : null}
      <ErrorText error={error} />
    </section>
  );
}

// ---------- small parts ----------

function Panel({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      {title ? <h3 className="mb-2 font-semibold">{title}</h3> : null}
      {children}
    </section>
  );
}

function TicketStatusBadge({ status }: { status: TicketItem["status"] }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${TICKET_STATUS_STYLES[status]}`}>{TICKET_STATUS_LABELS[status]}</span>;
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
