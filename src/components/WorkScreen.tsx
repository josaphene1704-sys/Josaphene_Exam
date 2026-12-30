"use client";

// The agent's work screen (spec.md §3.2 steps 9-10, issue #23): the company's queue, one
// request next to its draft, the three options side by side, and the four buttons
// (approve / edit / ask the client / reject). Nothing is sent from here: after approval the agent
// copies the text into Outlook or WhatsApp. The open request is in the URL (?request=…), so a link
// opens it directly. Styled with the design system (ADR-36, src/components/ui.tsx).
import { useMutation, useQuery } from "convex/react";
import {
  Ban,
  BedDouble,
  Check,
  CircleCheck,
  Clock,
  Copy,
  FileText,
  Inbox,
  Keyboard,
  LoaderCircle,
  Lock,
  Mail,
  MessageCircle,
  MessageCircleQuestion,
  Pencil,
  PlaneLanding,
  PlaneTakeoff,
  RotateCcw,
  Scale,
  Send,
  ShieldCheck,
  Sparkles,
  Tag,
  Ticket,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { CatalogItem, ProposalOption, QueueItem, RequestDetail } from "@/convex/workScreen";
import {
  CABIN_LABELS,
  CHANNEL_LABELS,
  COMPLIANCE_LABELS,
  COMPLIANCE_TONES,
  FIELD_LABELS,
  INTENT_LABELS,
  PII_LABELS,
  STATUS_LABELS,
  STATUS_TONES,
  errorMessage,
} from "@/src/lib/labels";
import { textDir } from "@/src/lib/textDir";
import { Badge, Button, ErrorText, FIELD, ICON, Meta, Muted, Panel, Quote, Segmented } from "./ui";

export type Company = { _id: Id<"companies">; name: string; code: string };
type Role = Doc<"staff">["role"];
type Money = { amount: number; currency: string };

const CHANNEL_ICONS: Record<QueueItem["channel"], LucideIcon> = {
  email: Mail,
  whatsapp: MessageCircle,
  manual: Keyboard,
};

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
    <main dir="ltr" className="grid flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-[20rem_minmax(0,1fr)] lg:p-6">
      <aside
        dir="rtl"
        className="flex max-h-[calc(100vh-8.5rem)] flex-col overflow-hidden rounded-lg border border-slate-200/80 bg-white shadow-sm"
      >
        <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
          <Inbox {...ICON} aria-hidden className="text-slate-400" />
          <h2 className="text-sm font-semibold text-slate-900">תור הבקשות</h2>
          <span className="truncate text-xs text-slate-500">{company.name}</span>
          {queue ? <span className="ms-auto text-xs tabular-nums text-slate-400">{queue.length}</span> : null}
        </header>
        <Queue items={queue} selected={requestId} onOpen={open} />
      </aside>
      <div dir="rtl" className="min-w-0">
        {requestId ? (
          <RequestView key={requestId} company={company} requestId={requestId} role={role} />
        ) : (
          <Panel>
            <Muted>בחר/י בקשה מהתור כדי לראות את ההודעה, הטיוטה והאפשרויות.</Muted>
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
            aria-current={selected === item._id ? "true" : undefined}
            className={`w-full border-s-2 px-4 py-3 text-start transition-colors ${
              selected === item._id ? "border-indigo-600 bg-slate-50" : "border-transparent hover:bg-slate-50"
            }`}
          >
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-slate-900">{item.travelerName ?? "שולח לא מזוהה"}</span>
              <span className="ms-auto shrink-0 text-xs tabular-nums text-slate-400">{formatReceived(item.receivedAt)}</span>
            </div>
            <div dir={textDir(item.preview)} className="mt-1 line-clamp-2 text-start text-xs leading-relaxed text-slate-500">
              {item.preview}
            </div>
            <div className="mt-2 flex items-center gap-3 text-xs">
              <StatusBadge status={item.status} />
              <Meta icon={CHANNEL_ICONS[item.channel]}>{CHANNEL_LABELS[item.channel]}</Meta>
              {item.piiRemoved ? (
                <span title="הוסר מידע רגיש מההודעה" className="text-slate-400">
                  <Lock {...ICON} size={14} aria-label="הוסר מידע רגיש מההודעה" />
                </span>
              ) : null}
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
    <div dir="ltr" className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_17rem]">
      <div dir="rtl" className="flex min-w-0 flex-col gap-4">
        <RequestHeader company={company} request={request} policyVersion={proposal?.policyVersion ?? null} />
        {request.piiRemoved.length > 0 ? <PiiAlert kinds={request.piiRemoved} /> : null}
        {processing ? (
          <Panel>
            <p className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
              <LoaderCircle {...ICON} aria-hidden className="animate-spin text-slate-400" />
              <Badge tone="ai">עיבוד AI</Badge>
              המערכת מעבדת את הבקשה. המסך יתעדכן לבד כשההצעה תהיה מוכנה.
            </p>
          </Panel>
        ) : null}
        <StatusNote request={request} />

        <div className="grid grid-cols-1 gap-4 2xl:grid-cols-2">
          <Panel title="ההודעה המקורית" icon={MessageCircle}>
            <Quote dir={textDir(request.text)} className="whitespace-pre-wrap">
              {request.text}
            </Quote>
            {request.extracted ? <Extracted trip={request.extracted} /> : null}
          </Panel>
          {proposal ? (
            <Panel
              title={editing ? "עריכה ידנית של הטיוטה" : "טיוטת התשובה ללקוח"}
              icon={FileText}
              aside={proposal.agentEdited ? <Badge>נערך ע״י סוכן</Badge> : null}
            >
              {editing ? (
                <textarea
                  dir={textDir(editing.emailDraft)}
                  value={editing.emailDraft}
                  onChange={(e) => setEditing({ ...editing, emailDraft: e.target.value })}
                  rows={14}
                  className={`${FIELD} w-full leading-relaxed`}
                />
              ) : (
                <p dir={textDir(proposal.emailDraft)} className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                  {proposal.emailDraft}
                </p>
              )}
              <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-400">
                <Sparkles {...ICON} size={14} aria-hidden />
                נוצר ע״י <span dir="ltr">{proposal.model}</span> · נוהל גרסה {proposal.policyVersion}
              </p>
            </Panel>
          ) : null}
        </div>

        {proposal ? (
          // Equal width side by side when there is room for three (a container query on this column)
          <section className="@container" aria-label="השוואת האפשרויות">
            <div className="mb-2 flex items-baseline gap-2">
              <h3 className="text-sm font-semibold text-slate-900">השוואת אפשרויות</h3>
              <span className="text-xs text-slate-500">
                {proposal.options.length} אפשרויות · נבדקו בקוד מול נוהל החברה
              </span>
            </div>
            <div className="grid grid-cols-1 gap-4 @3xl:grid-cols-3">
              {proposal.options.map((option, i) => (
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
              ))}
            </div>
          </section>
        ) : null}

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
        <div className="xl:sticky xl:top-4">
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
        </div>
      </aside>
    </div>
  );
}

function RequestHeader({
  company,
  request,
  policyVersion,
}: {
  company: Company;
  request: RequestDetail["request"];
  policyVersion: number | null;
}) {
  return (
    <Panel>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900">{request.travelerName ?? "שולח לא מזוהה"}</h2>
            <StatusBadge status={request.status} />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <Meta icon={CHANNEL_ICONS[request.channel]}>{CHANNEL_LABELS[request.channel]}</Meta>
            <Meta icon={Clock}>{formatReceived(request.receivedAt)}</Meta>
            {request.intent ? <Meta icon={Tag}>{INTENT_LABELS[request.intent]}</Meta> : null}
            {request.pnr ? (
              <Meta icon={Ticket}>
                PNR{" "}
                <span dir="ltr" className="font-mono text-slate-700">
                  {request.pnr}
                </span>
              </Meta>
            ) : null}
            {request.sourceRef ? (
              <span className="text-slate-400" dir="ltr">
                {request.sourceRef}
              </span>
            ) : null}
          </div>
        </div>
        <div className="ms-auto">
          <PolicyTag company={company} version={policyVersion} />
        </div>
      </div>
    </Panel>
  );
}

/**
 * The company and its policy, apart from the request: the policy version the draft was checked
 * against, and its budget caps when that version is the one in use (policies.getActive).
 */
function PolicyTag({ company, version }: { company: Company; version: number | null }) {
  const policy = useQuery(api.policies.getActive, { companyId: company._id });
  const shown = version ?? policy?.version ?? null;
  if (shown === null) return null;
  const caps =
    policy && policy.version === shown
      ? [
          policy.rules.maxFlightPrice ? `טיסה עד ${formatMoney(policy.rules.maxFlightPrice)}` : null,
          policy.rules.approvalRequiredAbove ? `אישור מעל ${formatMoney(policy.rules.approvalRequiredAbove)}` : null,
        ].filter((c): c is string => c !== null)
      : [];
  return (
    <div className="flex flex-col items-start gap-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
      <span className="flex items-center gap-1.5 font-medium text-slate-700">
        <Scale {...ICON} size={14} aria-hidden className="text-slate-400" />
        נוהל{" "}
        <span dir="ltr" className="font-mono">
          {company.code}
        </span>{" "}
        · גרסה {shown}
      </span>
      {caps.length > 0 ? <span className="tabular-nums">{caps.join(" · ")}</span> : null}
    </div>
  );
}

function PiiAlert({ kinds }: { kinds: RequestDetail["request"]["piiRemoved"] }) {
  return (
    <div role="alert" className="flex gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
      <Lock {...ICON} aria-hidden className="mt-0.5 shrink-0 opacity-70" />
      <div>
        <p className="font-medium">הוסר מההודעה מידע רגיש: {kinds.map((k) => PII_LABELS[k]).join(", ")}</p>
        <p className="mt-1 text-amber-700">
          המידע לא נשמר במערכת ולא נשלח למודל. אם צריך אותו להזמנה, יש לבקש מהלקוח להעביר אותו בערוץ המאובטח, ולא להעתיק
          אותו לכאן.
        </p>
      </div>
    </div>
  );
}

/** What the agent should know about a request that has no proposal to approve. */
function StatusNote({ request }: { request: RequestDetail["request"] }) {
  if (request.status === "needs_clarification") {
    return (
      <Panel title="חסרים פרטים: שאלה ללקוח" icon={MessageCircleQuestion}>
        {request.missingFields.length > 0 ? (
          <p className="text-sm text-slate-700">חסר: {request.missingFields.map((f) => FIELD_LABELS[f] ?? f).join(", ")}</p>
        ) : null}
        {request.clarificationDraft ? (
          <>
            <Quote dir={textDir(request.clarificationDraft)} className="mt-2 whitespace-pre-wrap">
              {request.clarificationDraft}
            </Quote>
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
      <Panel title="לטיפול ידני" icon={TriangleAlert}>
        <p className="text-sm text-slate-700">{request.errorReason ?? "הבקשה לא טופלה אוטומטית."}</p>
      </Panel>
    );
  }
  if (request.status === "rejected" && request.errorReason) {
    return (
      <Panel title="סיבת הדחייה" icon={Ban}>
        <p className="text-sm text-slate-700">{request.errorReason}</p>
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
    <div className="mt-4 border-t border-slate-100 pt-3">
      <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-500">
        <Sparkles {...ICON} size={14} aria-hidden className="text-slate-400" />
        פרטים שחולצו מההודעה
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
        {rows
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-slate-500">{label}</dt>
              {/* notes and hotel wishes are the client's words, in their language */}
              <dd dir={textDir(value ?? "")} className="text-start text-slate-800">
                {value}
              </dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

// ---------- options ----------

/** A violation in the tone of its option: the box, and the line beside the policy quote. */
const VIOLATION_STYLES = {
  green: { box: "border-slate-200 bg-slate-50 text-slate-700", quote: "border-slate-300" },
  yellow: { box: "border-amber-200 bg-amber-50/60 text-amber-800", quote: "border-amber-300" },
  red: { box: "border-rose-200 bg-rose-50/60 text-rose-800", quote: "border-rose-300" },
} as const;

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
    <article
      className={`flex flex-col rounded-lg border bg-white shadow-sm ${option.compliance === "red" ? "border-rose-200" : "border-slate-200/80"}`}
    >
      <header className="flex items-start justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div>
          <p className="text-xs font-medium text-slate-500">אפשרות {index + 1}</p>
          <p className="mt-0.5 text-xl font-semibold tabular-nums text-slate-900">
            <span dir="ltr">{formatMoney(option.total)}</span>
          </p>
          <p className="text-xs text-slate-400">מחיר כולל</p>
        </div>
        <Badge tone={COMPLIANCE_TONES[option.compliance]}>{COMPLIANCE_LABELS[option.compliance]}</Badge>
      </header>

      <div className="flex flex-1 flex-col gap-3 px-4 py-3 text-sm">
        {option.outbound ? <ItemRow icon={PlaneTakeoff} label="טיסת הלוך" item={option.outbound} /> : null}
        {option.return ? <ItemRow icon={PlaneLanding} label="טיסת חזור" item={option.return} /> : null}
        {option.hotel ? <ItemRow icon={BedDouble} label="מלון" item={option.hotel} /> : null}
        <Cancellation option={option} />
      </div>

      {option.violations.length > 0 ? (
        <ul className="space-y-2 px-4 pb-3">
          {option.violations.map((v, i) => (
            <li key={i} className={`rounded-md border p-2.5 text-sm ${VIOLATION_STYLES[option.compliance].box}`}>
              <p>{v.message}</p>
              <blockquote className={`mt-1.5 border-s-2 ps-2 text-xs ${VIOLATION_STYLES[option.compliance].quote}`}>
                מתוך הנוהל: <q dir={textDir(v.sourceQuote)}>{v.sourceQuote}</q>
              </blockquote>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="border-t border-slate-100 px-4 py-3">
        <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-500">
          <Sparkles {...ICON} size={14} aria-hidden className="text-slate-400" />
          נימוק
        </p>
        {onRationale ? (
          <textarea
            dir={textDir(rationale ?? "")}
            value={rationale}
            onChange={(e) => onRationale(e.target.value)}
            rows={3}
            className={`${FIELD} w-full`}
          />
        ) : (
          <p dir={textDir(option.rationale)} className="text-sm leading-relaxed text-slate-700">
            {option.rationale}
          </p>
        )}
      </div>
    </article>
  );
}

function ItemRow({ icon: Icon, label, item }: { icon: LucideIcon; label: string; item: CatalogItem }) {
  const [title, details] =
    item.kind === "flight"
      ? [
          [
            [item.airline, item.flightNumber].filter(Boolean).join(" "),
            item.origin && item.destination ? `${item.origin} → ${item.destination}` : null,
          ],
          [
            item.departAt ? formatDateTime(item.departAt) : null,
            item.stops === 0
              ? "ישירה"
              : item.connectionAirport
                ? `עצירה ב-${item.connectionAirport}${item.layoverHours ? ` (${item.layoverHours} ש׳)` : ""}`
                : null,
            item.cabin ? CABIN_LABELS[item.cabin] : null,
          ],
        ]
      : [
          [item.hotelName],
          [item.stars ? `${item.stars} כוכבים` : null, item.area, `${formatMoney(item.price)} ללילה`],
        ];
  return (
    <div className="flex gap-2.5">
      <Icon {...ICON} aria-hidden className="mt-0.5 shrink-0 text-slate-400" />
      <div className="min-w-0">
        <p className="text-xs text-slate-500">{label}</p>
        <p className="text-slate-900">{title.filter(Boolean).join(" · ")}</p>
        <p className="text-xs text-slate-500">{details.filter(Boolean).join(" · ")}</p>
      </div>
    </div>
  );
}

/** Cancellation terms of the option, from the catalog items' refundable flag. */
function Cancellation({ option }: { option: ProposalOption }) {
  const all: [string, CatalogItem | null][] = [
    ["טיסת הלוך", option.outbound],
    ["טיסת חזור", option.return],
    ["מלון", option.hotel],
  ];
  const parts = all.filter((p): p is [string, CatalogItem] => p[1] !== null);
  if (parts.length === 0) return null;
  const notRefundable = parts.filter(([, item]) => !item.refundable).map(([label]) => label);
  const text =
    notRefundable.length === 0
      ? "ניתן להחזר"
      : notRefundable.length === parts.length
        ? "לא ניתן להחזר"
        : `לא ניתן להחזר: ${notRefundable.join(", ")}`;
  return (
    <div className="flex gap-2.5" title={parts.map(([label, item]) => `${label}: ${item.cancellationPolicy}`).join("\n")}>
      <RotateCcw {...ICON} aria-hidden className="mt-0.5 shrink-0 text-slate-400" />
      <div>
        <p className="text-xs text-slate-500">תנאי ביטול</p>
        <p className="text-slate-900">{text}</p>
      </div>
    </div>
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
      <Panel title="החלטה" icon={ShieldCheck}>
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
      <Panel title="עריכה ידנית" icon={Pencil}>
        <p className="text-sm text-slate-600">אפשר לשנות את נוסח הטיוטה וההסברים. הטיסות, המלונות, המחירים והבדיקה מול הנוהל לא משתנים.</p>
        <div className="mt-3 flex gap-2">
          <Button
            icon={Check}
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
    <Panel title="החלטה" icon={ShieldCheck}>
      <div className="flex flex-col gap-2">
        {redOptions.length > 0 ? (
          <label className="mb-1 flex gap-2 rounded-md border border-rose-200 bg-rose-50/60 p-3 text-sm text-rose-800">
            <input
              type="checkbox"
              checked={acknowledgedRed}
              onChange={(e) => setAcknowledgedRed(e.target.checked)}
              className="mt-1 accent-rose-700"
            />
            <span>
              ראיתי שאפשרות {redOptions.join(", ")} חורגת מנוהל החברה, ואני מאשר/ת לשלוח אותה ללקוח בכל זאת.
            </span>
          </label>
        ) : null}
        <Button
          full
          icon={Check}
          disabled={busy || (redOptions.length > 0 && !acknowledgedRed)}
          onClick={() => run(() => approve({ ...args, ...(redOptions.length > 0 ? { acknowledgedRed } : {}) }))}
        >
          אישור והפקת הצעה
        </Button>
        <Button full variant="secondary" icon={Pencil} disabled={busy} onClick={onStartEdit}>
          עריכה ידנית
        </Button>
        <Button
          full
          variant="secondary"
          icon={MessageCircleQuestion}
          disabled={busy}
          onClick={() => {
            setMode(mode === "ask" ? null : "ask");
            setNote("");
          }}
        >
          שאלה ללקוח
        </Button>
        <Button
          full
          variant="danger"
          icon={Ban}
          disabled={busy}
          onClick={() => {
            setMode(mode === "reject" ? null : "reject");
            setNote("");
          }}
        >
          דחייה
        </Button>

        {mode ? (
          <div className="mt-1 flex flex-col gap-2 border-t border-slate-100 pt-3">
            <label className="text-sm font-medium text-slate-800" htmlFor="note">
              {mode === "ask" ? "מה לשאול את הלקוח?" : "למה ההצעה נדחית?"}
            </label>
            <textarea id="note" dir={textDir(note)} value={note} onChange={(e) => setNote(e.target.value)} rows={4} className={FIELD} />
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
    <Panel
      title={sent ? "ההצעה נשלחה: הטקסט שנשלח" : "ההצעה אושרה: הטקסט מוכן להעתקה"}
      icon={CircleCheck}
      aside={
        <>
          <Badge tone="success">{sent ? "נשלחה" : "אושרה"}</Badge>
          <Segmented
            label="ערוץ"
            value={channel}
            onChange={setChannel}
            options={[
              { value: "email", label: "Outlook" },
              { value: "whatsapp", label: "WhatsApp" },
            ]}
          />
        </>
      }
    >
      {whatsapp ? <WhatsAppSend company={company} proposalId={proposalId} sent={sent} info={whatsapp} role={role} /> : null}
      {draft === undefined ? (
        <Muted>טוען…</Muted>
      ) : draft === null ? (
        <Muted>הטקסט לא זמין.</Muted>
      ) : draft.channel === "email" ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 p-2 text-sm">
            <span className="text-slate-500">נושא:</span>
            <span dir={textDir(draft.subject)} className="flex-1 text-start text-slate-800">
              {draft.subject}
            </span>
            <CopyButton text={draft.subject} label="העתקת הנושא" />
          </div>
          <p dir={textDir(draft.body)} className="whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 text-sm leading-relaxed text-slate-800">
            {draft.body}
          </p>
          <div>
            <CopyButton text={draft.body} label="העתקת גוף המייל" />
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <p dir={textDir(draft.text)} className="whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 text-sm leading-relaxed text-slate-800">
            {draft.text}
          </p>
          <div>
            <CopyButton text={draft.text} label="העתקת ההודעה" />
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-slate-500">שום דבר לא נשלח מהמערכת: מדביקים ב-Outlook או ב-WhatsApp ושולחים משם.</p>
    </Panel>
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
      icon={Send}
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
    body = (
      <p className="flex items-center gap-1.5">
        <Check {...ICON} aria-hidden className="text-slate-400" />
        נשלח בוואטסאפ
      </p>
    );
  } else if (sent && delivery?.status === "failed") {
    body = (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-rose-700">השליחה בוואטסאפ נכשלה ({delivery.error}).</p>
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
        {simulated ? <span className="text-xs text-slate-500">וואטסאפ עוד לא מחובר: ההצעה רק תסומן כנשלחה.</span> : null}
      </div>
    );
  }

  return (
    <div className="mb-4 flex flex-col gap-2 border-b border-slate-100 pb-4 text-sm text-slate-700">
      {body}
      <ErrorText error={error} />
    </div>
  );
}

// ---------- small parts ----------

function StatusBadge({ status }: { status: QueueItem["status"] }) {
  return <Badge tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</Badge>;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      icon={copied ? Check : Copy}
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? "הועתק" : label}
    </Button>
  );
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

function formatMoney(money: Money): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: money.currency, maximumFractionDigits: 0 }).format(money.amount);
}
