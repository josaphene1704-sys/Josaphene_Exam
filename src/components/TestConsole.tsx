"use client";

// Test console, two tabs:
// - request (issue #23): enter a request as if it came by email or WhatsApp, from the synthetic
//   samples in data/requests.json or as free text. It goes through the same path as a real
//   message (requests.submit: PII removal, names → TRV refs, then the pipeline).
//   Each submit runs the pipeline, which calls Claude and costs a few cents.
// - night chat (issue #42, NightChat.tsx): write as a traveler on WhatsApp at a simulated time.
// The tab is in the URL (?tab=night), so a link opens it directly. Design system: ADR-36.
import { useMutation } from "convex/react";
import { FileText, FlaskConical, MessageCircle, Send } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import samples from "@/data/requests.json";
import { CHANNEL_LABELS, errorMessage } from "@/src/lib/labels";
import { textDir } from "@/src/lib/textDir";
import { NightChat } from "./NightChat";
import { Button, ErrorText, FIELD, FIELD_LABEL, ICON, Panel, tabClass } from "./ui";
import type { Company } from "./WorkScreen";

type Role = Doc<"staff">["role"];
type Channel = Doc<"travel_requests">["channel"];
type Sample = { id: string; companyCode: string; channel: string; from?: string; text: string; pnr?: string; tags?: string[] };

const SUBMIT_ROLES: readonly Role[] = ["agent", "on_call", "manager", "admin"];

export function TestConsole({ company, role }: { company: Company; role: Role }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const tab = params.get("tab") === "night" ? "night" : "request";

  if (!SUBMIT_ROLES.includes(role)) {
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <Panel>התפקיד שלך לא מאפשר להזין בקשות.</Panel>
      </main>
    );
  }

  const tabs = [
    { id: "request", label: "בקשה (רכיב 1)", icon: FileText },
    { id: "night", label: "צ׳אט לילה (רכיב 2)", icon: MessageCircle },
  ] as const;
  return (
    <main className={`mx-auto flex w-full ${tab === "night" ? "max-w-6xl" : "max-w-3xl"} flex-1 flex-col gap-4 p-4 sm:p-6`}>
      <nav aria-label="סוג הבדיקה" className="flex gap-6 border-b border-slate-200">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-current={tab === t.id ? "page" : undefined}
            onClick={() => router.push(`${pathname}?company=${company.code}${t.id === "night" ? "&tab=night" : ""}`)}
            className={tabClass(tab === t.id)}
          >
            <t.icon {...ICON} aria-hidden className={tab === t.id ? "text-slate-700" : "text-slate-400"} />
            {t.label}
          </button>
        ))}
      </nav>
      {tab === "night" ? <NightChat company={company} /> : <RequestForm company={company} />}
    </main>
  );
}

function RequestForm({ company }: { company: Company }) {
  const submit = useMutation(api.requests.submit);
  const mine = (samples as Sample[]).filter((s) => s.companyCode === company.code);
  const [sampleId, setSampleId] = useState("");
  const [channel, setChannel] = useState<Channel>("email");
  const [from, setFrom] = useState("");
  const [text, setText] = useState("");
  const [pnr, setPnr] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Id<"travel_requests"> | null>(null);

  const choose = (id: string) => {
    setSampleId(id);
    const s = mine.find((x) => x.id === id);
    if (!s) return;
    setChannel(s.channel === "whatsapp" ? "whatsapp" : "email");
    setFrom(s.from ?? "");
    setText(s.text);
    setPnr(s.pnr ?? "");
  };

  // A sample keeps its id (console-REQ-01) so its result can be found later; edited text is free text
  const sample = mine.find((s) => s.id === sampleId);
  const sourceRef = sample && sample.text === text ? `console-${sample.id}` : undefined;

  return (
    <>
      <Panel title={`קונסולת בדיקה · ${company.name}`} icon={FlaskConical}>
        <p className="text-sm text-slate-600">
          הזנת בקשה כאילו הגיעה במייל או ב-WhatsApp. הבקשה עוברת את אותו מסלול כמו הודעה אמיתית: הסרת מידע רגיש, החלפת שמות
          בקוד נוסע, ואז בניית הצעה. כל שליחה מפעילה את Claude ועולה כמה סנטים.
        </p>

        <div className="mt-4 flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className={FIELD_LABEL}>בקשה לדוגמה</span>
            <select value={sampleId} onChange={(e) => choose(e.target.value)} className={FIELD}>
              <option value="">טקסט חופשי</option>
              {mine.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id} · {CHANNEL_LABELS[s.channel === "whatsapp" ? "whatsapp" : "email"]} · {s.text.replace(/\s+/g, " ").slice(0, 60)}
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_1fr_8rem]">
            <label className="flex flex-col gap-1 text-sm">
              <span className={FIELD_LABEL}>ערוץ</span>
              <select value={channel} onChange={(e) => setChannel(e.target.value as Channel)} className={FIELD}>
                {(["email", "whatsapp", "manual"] as const).map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_LABELS[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className={FIELD_LABEL}>שולח (מייל או טלפון, לא חובה)</span>
              <input value={from} onChange={(e) => setFrom(e.target.value)} dir="ltr" className={FIELD} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className={FIELD_LABEL}>PNR (לא חובה)</span>
              <input value={pnr} onChange={(e) => setPnr(e.target.value)} dir="ltr" className={`${FIELD} font-mono`} />
            </label>
          </div>

          <label className="flex flex-col gap-1 text-sm">
            <span className={FIELD_LABEL}>תוכן ההודעה</span>
            <textarea dir={textDir(text)} value={text} onChange={(e) => setText(e.target.value)} rows={8} className={`${FIELD} leading-relaxed`} />
          </label>

          <div className="flex items-center gap-3">
            <Button
              icon={Send}
              disabled={busy || text.trim() === ""}
              onClick={async () => {
                setBusy(true);
                setError(null);
                setCreated(null);
                try {
                  const { requestId } = await submit({
                    companyId: company._id,
                    channel,
                    text,
                    ...(from.trim() ? { from } : {}),
                    ...(pnr.trim() ? { pnr } : {}),
                    ...(sourceRef ? { sourceRef } : {}),
                  });
                  setCreated(requestId);
                } catch (e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              שליחת הבקשה
            </Button>
            {sourceRef ? (
              <span className="font-mono text-xs text-slate-400" dir="ltr">
                {sourceRef}
              </span>
            ) : null}
          </div>
          <ErrorText error={error} />
          {created ? (
            <p className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
              הבקשה נקלטה ונמצאת בעיבוד.{" "}
              <Link href={`/?company=${company.code}&request=${created}`} className="font-medium underline">
                לפתוח אותה במסך העבודה
              </Link>
            </p>
          ) : null}
        </div>
      </Panel>
    </>
  );
}
