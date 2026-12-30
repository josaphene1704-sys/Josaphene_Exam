"use client";

// Night chat in the test console (issue #42, ADR-28): write on WhatsApp as one of the company's
// travelers, at a simulated time, and watch the night assistant answer live. A scenario of
// data/expected/night.json fills in the traveler, the time and the messages, and shows what
// should happen. Each message goes through the same receive path as a message from Meta
// (convex/nightConsole.ts): after hours → the bot, inside business hours → the agents' queue.
// Emergencies and verification cost nothing; an explanation of the fare rules calls Claude.
// Design system (ADR-36): a neutral chat, not WhatsApp's colors, and line icons instead of emojis.
import { useMutation, useQuery } from "convex/react";
import { MessageCircle, Moon, RotateCcw, Send, Sun } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isAfterHours } from "@/convex/lib/businessHours";
import { localDay, localMinutes } from "@/convex/lib/dates";
import type { ConsoleConversation } from "@/convex/nightConsole";
import nightJson from "@/data/expected/night.json";
import {
  ACTION_LABELS,
  CONVERSATION_STATE_LABELS,
  ESCALATION_LABELS,
  TICKET_STATUS_LABELS,
  errorMessage,
} from "@/src/lib/labels";
import { textDir } from "@/src/lib/textDir";
import { Badge, Button, ErrorText, FIELD, FIELD_LABEL, ICON, Panel, Quote } from "./ui";
import type { Company } from "./WorkScreen";

type Scenario = {
  id: string;
  title: string;
  companyCode: string;
  from: string;
  at: string;
  messages: string[];
  expect: {
    afterHours: boolean;
    escalation: string | null;
    verified: boolean;
    pnr: string | null;
    requestedAction: string | null;
    acceptableActions: string[];
    quotesMustInclude: string[];
    termsFound: boolean | null;
    language: string;
  };
};

const SCENARIOS = (nightJson as { scenarios: Scenario[] }).scenarios;
const MINUTE = 60_000;

// ---------- Israel time ⇄ the datetime-local field ----------

/** An instant → "yyyy-mm-ddThh:mm" in Israel time. */
function toLocalInput(at: number): string {
  const minutes = localMinutes(at);
  return `${localDay(at).date}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** "yyyy-mm-ddThh:mm" in Israel time → the instant, or null (empty or not a valid time). */
function fromLocalInput(value: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  for (const offset of ["+02:00", "+03:00"]) {
    const at = Date.parse(`${value}:00${offset}`);
    if (!Number.isNaN(at) && localDay(at).date === m[1] && localMinutes(at) === Number(m[2]) * 60 + Number(m[3])) return at;
  }
  return null;
}

/** Yesterday 23:00, Israel time: after hours on any day. */
function lastNight(): string {
  return `${localDay(Date.now() - 24 * 60 * MINUTE).date}T23:00`;
}

// ---------- the chat ----------

export function NightChat({ company }: { company: Company }) {
  const travelers = useQuery(api.nightConsole.travelers, { companyId: company._id });
  const send = useMutation(api.nightConsole.send);
  const newConversation = useMutation(api.nightConsole.newConversation);
  const scenarios = SCENARIOS.filter((s) => s.companyCode === company.code);

  const [scenarioId, setScenarioId] = useState("");
  const [next, setNext] = useState(0); // the scenario's next message
  const [travelerId, setTravelerId] = useState<Id<"travelers"> | "">("");
  const [time, setTime] = useState(lastNight);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "stored"; requestId: Id<"travel_requests"> } | { kind: "rate_limited" } | null>(null);

  const conversation = useQuery(
    api.nightConsole.conversation,
    travelerId ? { companyId: company._id, travelerId } : "skip",
  );
  const scenario = scenarios.find((s) => s.id === scenarioId) ?? null;
  const at = fromLocalInput(time);

  const chooseScenario = (id: string) => {
    setScenarioId(id);
    setNext(0);
    setNotice(null);
    setError(null);
    const s = scenarios.find((x) => x.id === id);
    if (!s) return;
    const traveler = travelers?.find((t) => t.phone === s.from);
    setTravelerId(traveler?._id ?? "");
    setTime(toLocalInput(Date.parse(s.at)));
    setText(s.messages[0] ?? "");
  };

  const submit = async () => {
    if (!travelerId || at === null) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await send({ companyId: company._id, travelerId, text, at });
      if (result.outcome === "stored" && result.requestId) setNotice({ kind: "stored", requestId: result.requestId });
      if (result.outcome === "rate_limited") setNotice({ kind: "rate_limited" });
      // The next message: a minute later, the scenario's next line (or empty)
      setTime(toLocalInput(at + MINUTE));
      if (scenario) {
        setNext(next + 1);
        setText(scenario.messages[next + 1] ?? "");
      } else {
        setText("");
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const scenarioDone = scenario !== null && next >= scenario.messages.length;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <Panel title={`צ׳אט לילה · ${company.name}`} icon={MessageCircle}>
          <p className="text-sm text-slate-600">
            כתיבה בוואטסאפ בשם נוסע, בזמן מדומה, בלי חשבון Meta. ההודעה עוברת את אותו מסלול כמו הודעה אמיתית. הודעת חירום
            ושלבי האימות לא עולים כסף; הסבר תנאי כרטיס מפעיל את Claude (כ-17 סנט לשיחה).
          </p>
          <div className="mt-3 flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className={FIELD_LABEL}>תרחיש לדוגמה</span>
              <select value={scenarioId} onChange={(e) => chooseScenario(e.target.value)} className={FIELD}>
                <option value="">טקסט חופשי</option>
                {scenarios.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id} · {s.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className={FIELD_LABEL}>נוסע</span>
              <select
                value={travelerId}
                onChange={(e) => {
                  setTravelerId(e.target.value as Id<"travelers"> | "");
                  setScenarioId("");
                }}
                className={FIELD}
              >
                <option value="">בחר/י נוסע</option>
                {(travelers ?? []).map((t) => (
                  <option key={t._id} value={t._id}>
                    {t.name} · {t.travelerRef}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className={FIELD_LABEL}>זמן מדומה (שעון ישראל)</span>
              <input type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} dir="ltr" className={FIELD} />
              {at === null ? (
                <span className="text-xs text-rose-700">זמן לא תקין.</span>
              ) : isAfterHours(at) ? (
                <span className="flex items-center gap-1.5 text-xs text-slate-700">
                  <Moon {...ICON} size={14} aria-hidden className="shrink-0 text-slate-400" />
                  מחוץ לשעות הפעילות: הבוט יענה.
                </span>
              ) : (
                <span className="flex items-center gap-1.5 text-xs text-slate-700">
                  <Sun {...ICON} size={14} aria-hidden className="shrink-0 text-slate-400" />
                  בתוך שעות הפעילות: ההודעה תיכנס לתור הסוכנים (רכיב 1) ותפעיל את Claude.
                </span>
              )}
              <span className="text-xs text-slate-500">לפי שעות ברירת המחדל (א׳–ה׳ 08:00–18:00, שישי, שבת וחגים כל היממה).</span>
            </label>
          </div>
        </Panel>
        {scenario ? <Expected scenario={scenario} /> : null}
      </div>

      <section className="flex min-h-[32rem] flex-col overflow-hidden rounded-lg border border-slate-200/80 bg-slate-50 shadow-sm">
        <ChatHeader company={company} conversation={conversation ?? null} name={travelers?.find((t) => t._id === travelerId)?.name ?? null} />
        <div className="flex-1 overflow-y-auto p-3">
          {!travelerId ? (
            <p className="text-center text-sm text-slate-600">בחר/י נוסע או תרחיש כדי להתחיל.</p>
          ) : conversation === undefined ? (
            <p className="text-center text-sm text-slate-600">טוען…</p>
          ) : conversation === null || conversation.state === "completed" ? (
            <>
              {conversation ? <Messages conversation={conversation} /> : null}
              <p className="mt-3 text-center text-xs text-slate-600">ההודעה הבאה תפתח שיחה חדשה.</p>
            </>
          ) : (
            <Messages conversation={conversation} />
          )}
        </div>
        {notice?.kind === "stored" ? (
          <p className="border-t border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            ההודעה הגיעה בתוך שעות הפעילות ונכנסה לתור הסוכנים (רכיב 1).{" "}
            <Link href={`/?company=${company.code}&request=${notice.requestId}`} className="font-medium underline">
              לפתוח במסך העבודה
            </Link>
          </p>
        ) : null}
        {notice?.kind === "rate_limited" ? (
          <p className="border-t border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">ההודעה לא נשמרה: יותר מ-20 הודעות בשעה מהנוסע הזה.</p>
        ) : null}
        <div className="flex flex-col gap-2 border-t border-slate-200 bg-white p-3">
          {scenario ? (
            <p className="text-xs text-slate-500">
              {scenarioDone ? "כל הודעות התרחיש נשלחו." : `הודעה ${next + 1} מתוך ${scenario.messages.length} של התרחיש`}
            </p>
          ) : null}
          <div className="flex items-end gap-2">
            <textarea
              dir={textDir(text)}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={2}
              placeholder="הודעה מהנוסע"
              className={`${FIELD} flex-1`}
            />
            <Button icon={Send} onClick={submit} disabled={busy || !travelerId || at === null || text.trim() === ""}>
              שליחה
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              icon={RotateCcw}
              onClick={async () => {
                if (!travelerId) return;
                setError(null);
                try {
                  await newConversation({ companyId: company._id, travelerId });
                } catch (e) {
                  setError(errorMessage(e));
                }
              }}
              disabled={busy || !travelerId || !conversation || conversation.state === "completed"}
            >
              שיחה חדשה
            </Button>
            <span className="text-xs text-slate-500">מסיים את השיחה הנוכחית. פנייה שנפתחה נשארת אצל התורן.</span>
          </div>
          <ErrorText error={error} />
        </div>
      </section>
    </div>
  );
}

function ChatHeader({ company, conversation, name }: { company: Company; conversation: ConsoleConversation | null; name: string | null }) {
  return (
    <div className="flex flex-wrap items-center gap-2 bg-slate-900 px-3 py-2.5 text-sm text-white">
      <MessageCircle {...ICON} aria-hidden className="text-slate-400" />
      <span className="font-semibold">{name ?? "וואטסאפ מדומה"}</span>
      {conversation ? (
        <>
          <span className="rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5 text-xs">{CONVERSATION_STATE_LABELS[conversation.state]}</span>
          {conversation.pnr ? (
            <span className="text-xs text-slate-300">
              אומת · <span dir="ltr" className="font-mono">{conversation.pnr}</span>
            </span>
          ) : null}
          {conversation.ticket ? (
            <Link
              href={`/on-call?company=${company.code}&ticket=${conversation.ticket._id}`}
              className="ms-auto inline-flex items-center gap-1.5 rounded-md bg-white px-2 py-1 text-xs font-medium text-slate-900 hover:bg-slate-100"
            >
              {conversation.ticket.urgency === "urgent" ? <Badge tone="danger">דחוף</Badge> : null}
              פנייה {TICKET_STATUS_LABELS[conversation.ticket.status]} · {ACTION_LABELS[conversation.ticket.requestedAction]} · למסך התורן
            </Link>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function Messages({ conversation }: { conversation: ConsoleConversation }) {
  const who = { traveler: "הנוסע", bot: "הבוט", agent: "התורן" } as const;
  return (
    <ol className="flex flex-col gap-2">
      {conversation.messages.map((m) => (
        <li
          key={m._id}
          className={`max-w-[85%] rounded-lg border px-3 py-2 text-sm shadow-sm ${
            m.author === "traveler"
              ? "self-start border-slate-200 bg-white"
              : m.author === "agent"
                ? "self-end border-teal-100 bg-teal-50"
                : "self-end border-indigo-100 bg-indigo-50"
          }`}
        >
          <div className="mb-0.5 text-xs text-slate-500">
            {who[m.author]} · {toLocalInput(m.at).replace("T", " ")}
          </div>
          <p dir={textDir(m.text)} className="whitespace-pre-wrap leading-relaxed">
            {m.text}
          </p>
        </li>
      ))}
      {conversation.aiBusy ? (
        <li className="self-end rounded-lg border border-indigo-100 bg-indigo-50 px-3 py-2 text-sm text-slate-500 shadow-sm">
          <span className="inline-block animate-pulse">הבוט חושב…</span>
        </li>
      ) : null}
    </ol>
  );
}

/** What data/expected/night.json says should happen, to compare by eye. */
function Expected({ scenario }: { scenario: Scenario }) {
  const e = scenario.expect;
  const action = (a: string) => ACTION_LABELS[a as keyof typeof ACTION_LABELS] ?? a;
  const rows: [string, string][] = [
    ["שעות", e.afterHours ? "מחוץ לשעות: הבוט עונה" : "בתוך שעות הפעילות: תור הסוכנים"],
    ["הסלמה", e.escalation ? (ESCALATION_LABELS[e.escalation as keyof typeof ESCALATION_LABELS] ?? e.escalation) : "אין"],
    ["אימות", e.verified ? `כן, הזמנה ${e.pnr}` : "לא"],
    ["פעולה", e.requestedAction ? [e.requestedAction, ...e.acceptableActions].map(action).join(" / ") : "—"],
    ["תנאי בכרטיס", e.termsFound === null ? "—" : e.termsFound ? "קיים, עם ציטוט" : "לא קיים: הבוט אומר שהתורן יבדוק"],
    ["שפה", e.language === "en" ? "אנגלית" : "עברית"],
  ];
  return (
    <Panel title={`מה צפוי · ${scenario.id}`}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-slate-500">{label}</dt>
            <dd className="text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
      {e.quotesMustInclude.length > 0 ? (
        <div className="mt-2 text-sm">
          <p className="mb-1 text-slate-500">ציטוט שחייב להופיע:</p>
          <div className="flex flex-col gap-1.5">
            {e.quotesMustInclude.map((q) => (
              <Quote key={q} dir={textDir(q)}>
                {q}
              </Quote>
            ))}
          </div>
        </div>
      ) : null}
    </Panel>
  );
}
