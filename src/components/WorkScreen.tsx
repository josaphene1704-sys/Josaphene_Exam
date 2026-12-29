"use client";

// The agent's work screen (spec.md §3.2 steps 9-10, issue #23): the company's queue, one
// request next to its draft, and the four buttons (approve / edit / ask the client / reject).
// Nothing is sent from here: after approval the agent copies the text into Outlook or WhatsApp.
// The open request is in the URL (?request=…), so a link opens it directly.
import { useMutation, useQuery } from "convex/react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { CatalogItem, ProposalOption, QueueItem, RequestDetail } from "@/convex/workScreen";
import {
  CABIN_LABELS,
  CHANNEL_LABELS,
  COMPLIANCE_LABELS,
  COMPLIANCE_STYLES,
  FIELD_LABELS,
  INTENT_LABELS,
  PII_LABELS,
  STATUS_LABELS,
  STATUS_STYLES,
  errorMessage,
} from "@/src/lib/labels";
import { textDir } from "@/src/lib/textDir";

export type Company = { _id: Id<"companies">; name: string; code: string };
type Role = Doc<"staff">["role"];

export function WorkScreen({ company, role }: { company: Company; role: Role }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requestId = params.get("request") as Id<"travel_requests"> | null;
  const queue = useQuery(api.workScreen.queue, { companyId: company._id });

  const open = (id: Id<"travel_requests">) => router.push(`${pathname}?company=${company.code}&request=${id}`);

  return (
    // The panels read right to left inside; the grid itself is left to right, so the queue
    // sits on the left and the action buttons on the right, next to the draft they act on.
    <main dir="ltr" className="grid flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <aside dir="rtl" className="flex max-h-[calc(100vh-6rem)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
        <h2 className="border-b border-slate-200 px-4 py-2 font-semibold">תור הבקשות · {company.name}</h2>
        <Queue items={queue} selected={requestId} onOpen={open} />
      </aside>
      <div dir="rtl" className="min-w-0">
        {requestId ? (
          <RequestView key={requestId} company={company} requestId={requestId} role={role} />
        ) : (
          <Panel>
            <p className="text-slate-600">בחר/י בקשה מהתור כדי לראות את ההודעה, הטיוטה והאפשרויות.</p>
          </Panel>
        )}
      </div>
    </main>
  );
}

// ---------- queue ----------

function Queue({
  items,
  selected,
  onOpen,
}: {
  items: QueueItem[] | undefined;
  selected: string | null;
  onOpen: (id: Id<"travel_requests">) => void;
}) {
  if (items === undefined) return <p className="p-4 text-sm text-slate-500">טוען…</p>;
  if (items.length === 0) {
    return <p className="p-4 text-sm text-slate-500">אין בקשות לחברה הזו. אפשר להזין אחת בקונסולת הבדיקה.</p>;
  }
  return (
    <ul className="flex-1 divide-y divide-slate-100 overflow-y-auto">
      {items.map((item) => (
        <li key={item._id}>
          <button
            type="button"
            onClick={() => onOpen(item._id)}
            className={`w-full px-4 py-3 text-start hover:bg-slate-50 ${selected === item._id ? "bg-sky-50" : ""}`}
          >
            <div className="flex items-center gap-2 text-xs">
              <StatusBadge status={item.status} />
              <span className="text-slate-500">{CHANNEL_LABELS[item.channel]}</span>
              {item.piiRemoved ? <span title="הוסר מידע רגיש מההודעה">🔒</span> : null}
              <span className="ms-auto text-slate-400">{formatReceived(item.receivedAt)}</span>
            </div>
            <div className="mt-1 text-sm font-medium">{item.travelerName ?? "שולח לא מזוהה"}</div>
            <div dir={textDir(item.preview)} className="mt-0.5 line-clamp-2 text-start text-xs text-slate-600">
              {item.preview}
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ---------- one request ----------

function RequestView({ company, requestId, role }: { company: Company; requestId: Id<"travel_requests">; role: Role }) {
  const detail = useQuery(api.workScreen.detail, { companyId: company._id, requestId });
  // While the agent edits, the draft and the rationales are local until "save"
  const [editing, setEditing] = useState<{ emailDraft: string; rationales: string[] } | null>(null);

  if (detail === undefined) return <Panel>טוען…</Panel>;
  if (detail === null) return <Panel>הבקשה לא נמצאה בחברה הזו.</Panel>;
  const { request, proposal } = detail;
  const processing = request.status === "received" || request.status === "drafting";

  return (
    <div dir="ltr" className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <div dir="rtl" className="flex min-w-0 flex-col gap-4">
        <RequestHeader request={request} />
        {request.piiRemoved.length > 0 ? <PiiAlert kinds={request.piiRemoved} /> : null}
        {processing ? (
          <Panel>
            <p className="flex items-center gap-2 text-slate-700">
              <span className="inline-block h-3 w-3 animate-pulse rounded-full bg-sky-500" />
              המערכת מעבדת את הבקשה. המסך יתעדכן לבד כשההצעה תהיה מוכנה.
            </p>
          </Panel>
        ) : null}
        <StatusNote request={request} />

        <div className="grid grid-cols-1 gap-4 2xl:grid-cols-2">
          <Panel title="ההודעה המקורית">
            <p dir={textDir(request.text)} className="whitespace-pre-wrap text-sm leading-relaxed">
              {request.text}
            </p>
            {request.extracted ? <Extracted trip={request.extracted} /> : null}
          </Panel>
          {proposal ? (
            <Panel title={editing ? "עריכת הטיוטה" : "טיוטת התשובה ללקוח"}>
              {editing ? (
                <textarea
                  dir={textDir(editing.emailDraft)}
                  value={editing.emailDraft}
                  onChange={(e) => setEditing({ ...editing, emailDraft: e.target.value })}
                  rows={14}
                  className="w-full rounded-md border border-slate-300 p-2 text-sm leading-relaxed"
                />
              ) : (
                <p dir={textDir(proposal.emailDraft)} className="whitespace-pre-wrap text-sm leading-relaxed">
                  {proposal.emailDraft}
                </p>
              )}
              <p className="mt-3 text-xs text-slate-500">
                נוצר ע״י {proposal.model} · נוהל גרסה {proposal.policyVersion}
                {proposal.agentEdited ? " · נערך ע״י סוכן" : ""}
              </p>
            </Panel>
          ) : null}
        </div>

        {proposal
          ? proposal.options.map((option, i) => (
              <OptionCard
                key={i}
                index={i}
                option={option}
                rationale={editing ? editing.rationales[i] : undefined}
                onRationale={
                  editing
                    ? (text) => setEditing({ ...editing, rationales: editing.rationales.map((r, j) => (j === i ? text : r)) })
                    : undefined
                }
              />
            ))
          : null}

        {proposal?.status === "approved" || proposal?.status === "sent" ? (
          <SendDraftPanel
            company={company}
            proposalId={proposal._id}
            sent={proposal.status === "sent"}
            defaultChannel={request.channel === "whatsapp" ? "whatsapp" : "email"}
            whatsapp={detail.whatsapp}
            role={role}
          />
        ) : null}
      </div>

      <aside dir="rtl">
        <Actions
          company={company}
          detail={detail}
          role={role}
          editing={editing}
          onStartEdit={() =>
            proposal && setEditing({ emailDraft: proposal.emailDraft, rationales: proposal.options.map((o) => o.rationale) })
          }
          onStopEdit={() => setEditing(null)}
        />
      </aside>
    </div>
  );
}

function RequestHeader({ request }: { request: RequestDetail["request"] }) {
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <StatusBadge status={request.status} />
        <span className="font-semibold">{request.travelerName ?? "שולח לא מזוהה"}</span>
        <span className="text-slate-600">{CHANNEL_LABELS[request.channel]}</span>
        <span className="text-slate-600">{formatReceived(request.receivedAt)}</span>
        {request.intent ? <span className="text-slate-600">{INTENT_LABELS[request.intent]}</span> : null}
        {request.pnr ? (
          <span className="text-slate-600">
            PNR <span dir="ltr">{request.pnr}</span>
          </span>
        ) : null}
        {request.sourceRef ? (
          <span className="ms-auto text-xs text-slate-400" dir="ltr">
            {request.sourceRef}
          </span>
        ) : null}
      </div>
    </Panel>
  );
}

function PiiAlert({ kinds }: { kinds: RequestDetail["request"]["piiRemoved"] }) {
  return (
    <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
      <p className="font-semibold">🔒 הוסר מההודעה מידע רגיש: {kinds.map((k) => PII_LABELS[k]).join(", ")}</p>
      <p className="mt-1">
        המידע לא נשמר במערכת ולא נשלח למודל. אם צריך אותו להזמנה, יש לבקש מהלקוח להעביר אותו בערוץ המאובטח, ולא להעתיק
        אותו לכאן.
      </p>
    </div>
  );
}

/** What the agent should know about a request that has no proposal to approve. */
function StatusNote({ request }: { request: RequestDetail["request"] }) {
  if (request.status === "needs_clarification") {
    return (
      <Panel title="חסרים פרטים: שאלה ללקוח">
        {request.missingFields.length > 0 ? (
          <p className="text-sm">חסר: {request.missingFields.map((f) => FIELD_LABELS[f] ?? f).join(", ")}</p>
        ) : null}
        {request.clarificationDraft ? (
          <>
            <p dir={textDir(request.clarificationDraft)} className="mt-2 whitespace-pre-wrap rounded-md bg-slate-50 p-3 text-sm">
              {request.clarificationDraft}
            </p>
            <div className="mt-2">
              <CopyButton text={request.clarificationDraft} label="העתקת השאלה" />
            </div>
          </>
        ) : null}
        <p className="mt-2 text-xs text-slate-500">
          השאלה לא נשלחת מכאן: יש להעתיק אותה ל-Outlook או ל-WhatsApp. כשהלקוח עונה, מזינים את התשובה כבקשה חדשה.
        </p>
      </Panel>
    );
  }
  if (request.status === "needs_manual") {
    return (
      <Panel title="לטיפול ידני">
        <p className="text-sm">{request.errorReason ?? "הבקשה לא טופלה אוטומטית."}</p>
      </Panel>
    );
  }
  if (request.status === "rejected" && request.errorReason) {
    return (
      <Panel title="סיבת הדחייה">
        <p className="text-sm">{request.errorReason}</p>
      </Panel>
    );
  }
  return null;
}

function Extracted({ trip }: { trip: NonNullable<RequestDetail["request"]["extracted"]> }) {
  const rows: [string, string | undefined][] = [
    ["מוצא", trip.origin],
    ["יעד", trip.destination],
    ["יציאה", trip.departDate && `${formatDate(trip.departDate)}${trip.departTimePreference ? ` (${trip.departTimePreference})` : ""}`],
    ["חזרה", trip.returnDate && formatDate(trip.returnDate)],
    ["נוסעים", String(trip.travelerCount)],
    ["מלון", trip.needsHotel ? (trip.hotelPreference ?? "כן") : "לא"],
    ["הערות", trip.notes],
  ];
  return (
    <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-slate-100 pt-3 text-xs">
      {rows
        .filter(([, value]) => value)
        .map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-slate-500">{label}</dt>
            {/* notes and hotel wishes are the client's words, in their language */}
            <dd dir={textDir(value ?? "")} className="text-start">
              {value}
            </dd>
          </div>
        ))}
    </dl>
  );
}

// ---------- options ----------

function OptionCard({
  index,
  option,
  rationale,
  onRationale,
}: {
  index: number;
  option: ProposalOption;
  rationale?: string;
  onRationale?: (text: string) => void;
}) {
  return (
    <section className={`rounded-xl border bg-white p-4 ${option.compliance === "red" ? "border-red-300" : "border-slate-200"}`}>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-semibold">אפשרות {index + 1}</h3>
        <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${COMPLIANCE_STYLES[option.compliance]}`}>
          {COMPLIANCE_LABELS[option.compliance]}
        </span>
        <span className="ms-auto font-semibold" dir="ltr">
          {formatMoney(option.total)}
        </span>
      </div>
      <ul className="mt-3 space-y-1 text-sm">
        {option.outbound ? <ItemLine label="הלוך" item={option.outbound} /> : null}
        {option.return ? <ItemLine label="חזור" item={option.return} /> : null}
        {option.hotel ? <ItemLine label="מלון" item={option.hotel} /> : null}
      </ul>
      {option.violations.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {option.violations.map((v, i) => (
            <li key={i} className="rounded-md bg-red-50 p-2 text-sm text-red-900">
              <p>{v.message}</p>
              <blockquote className="mt-1 border-s-2 border-red-300 ps-2 text-xs text-red-800">
                מתוך הנוהל: <q dir={textDir(v.sourceQuote)}>{v.sourceQuote}</q>
              </blockquote>
            </li>
          ))}
        </ul>
      ) : null}
      {onRationale ? (
        <textarea
          dir={textDir(rationale ?? "")}
          value={rationale}
          onChange={(e) => onRationale(e.target.value)}
          rows={3}
          className="mt-3 w-full rounded-md border border-slate-300 p-2 text-sm"
        />
      ) : (
        <p dir={textDir(option.rationale)} className="mt-3 text-sm text-slate-700">
          {option.rationale}
        </p>
      )}
    </section>
  );
}

function ItemLine({ label, item }: { label: string; item: CatalogItem }) {
  const text =
    item.kind === "flight"
      ? [
          [item.airline, item.flightNumber].filter(Boolean).join(" "),
          item.origin && item.destination ? `${item.origin} → ${item.destination}` : null,
          item.departAt ? formatDateTime(item.departAt) : null,
          item.stops === 0 ? "ישירה" : item.connectionAirport ? `עצירה ב-${item.connectionAirport}${item.layoverHours ? ` (${item.layoverHours} ש׳)` : ""}` : null,
          item.cabin ? CABIN_LABELS[item.cabin] : null,
        ]
      : [
          item.hotelName,
          item.stars ? "★".repeat(item.stars) : null,
          item.area,
          `${formatMoney(item.price)} ללילה`,
        ];
  return (
    <li className="flex gap-2">
      <span className="w-10 shrink-0 text-slate-500">{label}</span>
      <span>
        {text.filter(Boolean).join(" · ")}
        <span className="text-xs text-slate-500">{item.refundable ? " · ניתן להחזר" : " · לא ניתן להחזר"}</span>
      </span>
    </li>
  );
}

// ---------- the four buttons ----------

function Actions({
  company,
  detail,
  role,
  editing,
  onStartEdit,
  onStopEdit,
}: {
  company: Company;
  detail: RequestDetail;
  role: Role;
  editing: { emailDraft: string; rationales: string[] } | null;
  onStartEdit: () => void;
  onStopEdit: () => void;
}) {
  const approve = useMutation(api.proposals.approve);
  const edit = useMutation(api.proposals.edit);
  const reject = useMutation(api.proposals.reject);
  const askClient = useMutation(api.proposals.askClient);
  const [acknowledgedRed, setAcknowledgedRed] = useState(false);
  const [mode, setMode] = useState<"ask" | "reject" | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { proposal } = detail;
  if (!proposal || !detail.canReview) {
    return (
      <Panel title="פעולות">
        <p className="text-sm text-slate-600">
          {!proposal
            ? "אין עדיין הצעה לאשר."
            : !["agent", "manager", "admin"].includes(role)
              ? "התפקיד שלך מאפשר צפייה בלבד."
              : "ההצעה כבר טופלה."}
        </p>
      </Panel>
    );
  }

  const redOptions = proposal.options.flatMap((o, i) => (o.compliance === "red" ? [i + 1] : []));
  const args = { companyId: company._id, proposalId: proposal._id };
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <Panel title="עריכה">
        <p className="text-sm text-slate-600">אפשר לשנות את נוסח הטיוטה וההסברים. הטיסות, המלונות, המחירים והבדיקה מול הנוהל לא משתנים.</p>
        <div className="mt-3 flex gap-2">
          <Button
            disabled={busy}
            onClick={() =>
              run(async () => {
                await edit({ ...args, emailDraft: editing.emailDraft, rationales: editing.rationales });
                onStopEdit();
              })
            }
          >
            שמירה
          </Button>
          <Button variant="secondary" disabled={busy} onClick={onStopEdit}>
            ביטול
          </Button>
        </div>
        <ErrorText error={error} />
      </Panel>
    );
  }

  return (
    <Panel title="פעולות">
      <div className="flex flex-col gap-3">
        {redOptions.length > 0 ? (
          <label className="flex gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
            <input type="checkbox" checked={acknowledgedRed} onChange={(e) => setAcknowledgedRed(e.target.checked)} className="mt-1" />
            <span>
              ראיתי שאפשרות {redOptions.join(", ")} חורגת מנוהל החברה, ואני מאשר/ת לשלוח אותה ללקוח בכל זאת.
            </span>
          </label>
        ) : null}
        <Button
          disabled={busy || (redOptions.length > 0 && !acknowledgedRed)}
          onClick={() => run(() => approve({ ...args, ...(redOptions.length > 0 ? { acknowledgedRed } : {}) }))}
        >
          אישור ההצעה
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onStartEdit}>
          עריכת הטיוטה
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => { setMode(mode === "ask" ? null : "ask"); setNote(""); }}>
          שאלה ללקוח
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => { setMode(mode === "reject" ? null : "reject"); setNote(""); }}>
          דחייה
        </Button>

        {mode ? (
          <div className="flex flex-col gap-2 border-t border-slate-100 pt-3">
            <label className="text-sm font-medium" htmlFor="note">
              {mode === "ask" ? "מה לשאול את הלקוח?" : "למה ההצעה נדחית?"}
            </label>
            <textarea id="note" dir={textDir(note)} value={note} onChange={(e) => setNote(e.target.value)} rows={4} className="rounded-md border border-slate-300 p-2 text-sm" />
            <p className="text-xs text-slate-500">
              {mode === "ask"
                ? "ההצעה תונח בצד והבקשה תעבור ל״חסרים פרטים״. את השאלה מעתיקים ושולחים ללקוח."
                : "ההצעה והבקשה יסומנו כנדחו. הסיבה נשמרת לתיעוד."}
            </p>
            <Button
              variant={mode === "reject" ? "danger" : "primary"}
              disabled={busy || note.trim() === ""}
              onClick={() => run(() => (mode === "ask" ? askClient({ ...args, question: note }) : reject({ ...args, reason: note })))}
            >
              {mode === "ask" ? "שמירת השאלה" : "דחיית ההצעה"}
            </Button>
          </div>
        ) : null}
        <ErrorText error={error} />
      </div>
    </Panel>
  );
}

// ---------- after approval: the text to copy ----------

function SendDraftPanel({
  company,
  proposalId,
  sent,
  defaultChannel,
  whatsapp,
  role,
}: {
  company: Company;
  proposalId: Id<"proposals">;
  sent: boolean;
  defaultChannel: "email" | "whatsapp";
  whatsapp: RequestDetail["whatsapp"];
  role: Role;
}) {
  const [channel, setChannel] = useState(defaultChannel);
  const draft = useQuery(api.proposals.getSendDraft, { companyId: company._id, proposalId, channel });
  return (
    <section className="rounded-xl border border-emerald-300 bg-emerald-50 p-4">
      {whatsapp ? <WhatsAppSend company={company} proposalId={proposalId} sent={sent} info={whatsapp} role={role} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-semibold text-emerald-900">{sent ? "ההצעה נשלחה: הטקסט שנשלח" : "ההצעה אושרה: הטקסט מוכן להעתקה"}</h3>
        <div className="ms-auto flex gap-1 text-sm">
          {(["email", "whatsapp"] as const).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setChannel(c)}
              className={`rounded-md px-3 py-1 ${channel === c ? "bg-emerald-700 text-white" : "bg-white text-emerald-900 hover:bg-emerald-100"}`}
            >
              {c === "email" ? "Outlook" : "WhatsApp"}
            </button>
          ))}
        </div>
      </div>
      {draft === undefined ? (
        <p className="mt-3 text-sm">טוען…</p>
      ) : draft === null ? (
        <p className="mt-3 text-sm">הטקסט לא זמין.</p>
      ) : draft.channel === "email" ? (
        <div className="mt-3 flex flex-col gap-2">
          <div className="flex items-center gap-2 rounded-md bg-white p-2 text-sm">
            <span className="text-slate-500">נושא:</span>
            <span dir={textDir(draft.subject)} className="flex-1 text-start">
              {draft.subject}
            </span>
            <CopyButton text={draft.subject} label="העתקת הנושא" />
          </div>
          <p dir={textDir(draft.body)} className="whitespace-pre-wrap rounded-md bg-white p-3 text-sm leading-relaxed">
            {draft.body}
          </p>
          <div>
            <CopyButton text={draft.body} label="העתקת גוף המייל" />
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-2">
          <p dir={textDir(draft.text)} className="whitespace-pre-wrap rounded-md bg-white p-3 text-sm leading-relaxed">
            {draft.text}
          </p>
          <div>
            <CopyButton text={draft.text} label="העתקת ההודעה" />
          </div>
        </div>
      )}
      <p className="mt-2 text-xs text-emerald-900">שום דבר לא נשלח מהמערכת: מדביקים ב-Outlook או ב-WhatsApp ושולחים משם.</p>
    </section>
  );
}

/**
 * "Send on WhatsApp" for a request that came by WhatsApp (ADR-23). In simulator mode nothing
 * leaves the system: the proposal is only marked as sent.
 */
function WhatsAppSend({
  company,
  proposalId,
  sent,
  info,
  role,
}: {
  company: Company;
  proposalId: Id<"proposals">;
  sent: boolean;
  info: NonNullable<RequestDetail["whatsapp"]>;
  role: Role;
}) {
  const send = useMutation(api.proposals.sendWhatsApp);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Fixed when the panel opens: the window is 24 hours, a few minutes do not matter here
  const [openedAt] = useState(() => Date.now());
  const simulated = info.mode === "simulator";
  const delivery = info.delivery;
  const canSend = ["agent", "manager", "admin"].includes(role);

  const button = (label: string) => (
    <Button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        setError(null);
        try {
          await send({ companyId: company._id, proposalId });
        } catch (e) {
          setError(errorMessage(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      {label}
    </Button>
  );

  let body: ReactNode;
  if (sent && delivery?.status === "simulated") {
    body = <p>סומן כנשלח בוואטסאפ. <b>מצב מדומה:</b> שום הודעה לא יצאה בפועל, כי וואטסאפ עוד לא מחובר.</p>;
  } else if (sent && delivery?.status === "queued") {
    body = <p>נשלח לוואטסאפ, ממתין לאישור מ-Meta…</p>;
  } else if (sent && delivery?.status === "accepted") {
    body = <p>נשלח בוואטסאפ ✓</p>;
  } else if (sent && delivery?.status === "failed") {
    body = (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-red-800">השליחה בוואטסאפ נכשלה ({delivery.error}).</p>
        {canSend ? button("ניסיון נוסף") : null}
      </div>
    );
  } else if (sent) {
    body = <p>ההצעה סומנה כנשלחה.</p>;
  } else if (!info.recipient) {
    body = <p>אין מספר טלפון של נוסע מזוהה, ולכן אי אפשר לשלוח מכאן. יש להעתיק את הטקסט ולשלוח ידנית.</p>;
  } else if (openedAt > info.windowEndsAt) {
    body = (
      <p>
        עברו יותר מ-24 שעות מההודעה של הלקוח. Meta מאפשרת אחרי זה רק הודעת תבנית מאושרת, ולכן יש להעתיק את הטקסט ולשלוח
        ידנית.
      </p>
    );
  } else if (!canSend) {
    body = <p>התפקיד שלך לא מאפשר שליחה.</p>;
  } else {
    body = (
      <div className="flex flex-wrap items-center gap-3">
        {button(simulated ? "שליחה בוואטסאפ (מדומה)" : "שליחה בוואטסאפ")}
        {simulated ? <span className="text-xs">וואטסאפ עוד לא מחובר: ההצעה רק תסומן כנשלחה.</span> : null}
      </div>
    );
  }

  return (
    <div className="mb-4 flex flex-col gap-2 border-b border-emerald-200 pb-4 text-sm text-emerald-950">
      {body}
      <ErrorText error={error} />
    </div>
  );
}

// ---------- small parts ----------

export function Panel({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      {title ? <h3 className="mb-2 font-semibold">{title}</h3> : null}
      {children}
    </section>
  );
}

function StatusBadge({ status }: { status: QueueItem["status"] }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status]}`}>{STATUS_LABELS[status]}</span>;
}

export function Button({
  children,
  onClick,
  disabled,
  variant = "primary",
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "danger";
}) {
  const styles = {
    primary: "bg-sky-700 text-white hover:bg-sky-800",
    secondary: "border border-slate-300 bg-white hover:bg-slate-100",
    danger: "border border-red-300 bg-white text-red-700 hover:bg-red-50",
  }[variant];
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={`rounded-md px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${styles}`}>
      {children}
    </button>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
      className="rounded-md border border-slate-300 bg-white px-3 py-1 text-xs hover:bg-slate-100"
    >
      {copied ? "הועתק ✓" : label}
    </button>
  );
}

export function ErrorText({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-sm text-red-700">
      {error}
    </p>
  ) : null;
}

// ---------- formatting ----------

const received = new Intl.DateTimeFormat("he-IL", {
  timeZone: "Asia/Jerusalem",
  day: "numeric",
  month: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatReceived(at: number): string {
  return received.format(new Date(at));
}

/** yyyy-mm-dd → d.m.yyyy */
function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${Number(d)}.${Number(m)}.${y}`;
}

/** "2027-01-11T07:30+02:00" → "11.1 07:30", in the local time the catalog gives. */
function formatDateTime(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split("-");
  return `${Number(d)}.${Number(m)} ${iso.slice(11, 16)}`;
}

function formatMoney(money: { amount: number; currency: string }): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: money.currency, maximumFractionDigits: 0 }).format(money.amount);
}
