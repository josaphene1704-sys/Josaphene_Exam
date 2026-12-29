"use client";

// Test console (issue #23): enter a request as if it came by email or WhatsApp, from the
// synthetic samples in data/requests.json or as free text. It goes through the same path as
// a real message (requests.submit: PII removal, names → TRV refs, then the pipeline).
// Each submit runs the pipeline, which calls Claude and costs a few cents.
import { useMutation } from "convex/react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import samples from "@/data/requests.json";
import { CHANNEL_LABELS, errorMessage } from "@/src/lib/labels";
import { textDir } from "@/src/lib/textDir";
import { Button, ErrorText, Panel, type Company } from "./WorkScreen";

type Role = Doc<"staff">["role"];
type Channel = Doc<"travel_requests">["channel"];
type Sample = { id: string; companyCode: string; channel: string; from?: string; text: string; pnr?: string; tags?: string[] };

const SUBMIT_ROLES: readonly Role[] = ["agent", "on_call", "manager", "admin"];

export function TestConsole({ company, role }: { company: Company; role: Role }) {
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

  if (!SUBMIT_ROLES.includes(role)) {
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <Panel>התפקיד שלך לא מאפשר להזין בקשות.</Panel>
      </main>
    );
  }

  // A sample keeps its id (console-REQ-01) so its result can be found later; edited text is free text
  const sample = mine.find((s) => s.id === sampleId);
  const sourceRef = sample && sample.text === text ? `console-${sample.id}` : undefined;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-6">
      <Panel title={`קונסולת בדיקה · ${company.name}`}>
        <p className="text-sm text-slate-600">
          הזנת בקשה כאילו הגיעה במייל או ב-WhatsApp. הבקשה עוברת את אותו מסלול כמו הודעה אמיתית: הסרת מידע רגיש, החלפת שמות
          בקוד נוסע, ואז בניית הצעה. כל שליחה מפעילה את Claude ועולה כמה סנטים.
        </p>

        <div className="mt-4 flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">בקשה לדוגמה</span>
            <select value={sampleId} onChange={(e) => choose(e.target.value)} className="rounded-md border border-slate-300 bg-white px-2 py-1.5">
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
              <span className="font-medium">ערוץ</span>
              <select value={channel} onChange={(e) => setChannel(e.target.value as Channel)} className="rounded-md border border-slate-300 bg-white px-2 py-1.5">
                {(["email", "whatsapp", "manual"] as const).map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_LABELS[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">שולח (מייל או טלפון, לא חובה)</span>
              <input value={from} onChange={(e) => setFrom(e.target.value)} dir="ltr" className="rounded-md border border-slate-300 px-2 py-1.5" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">PNR (לא חובה)</span>
              <input value={pnr} onChange={(e) => setPnr(e.target.value)} dir="ltr" className="rounded-md border border-slate-300 px-2 py-1.5" />
            </label>
          </div>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">תוכן ההודעה</span>
            <textarea dir={textDir(text)} value={text} onChange={(e) => setText(e.target.value)} rows={8} className="rounded-md border border-slate-300 p-2 leading-relaxed" />
          </label>

          <div className="flex items-center gap-3">
            <Button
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
              <span className="text-xs text-slate-500" dir="ltr">
                {sourceRef}
              </span>
            ) : null}
          </div>
          <ErrorText error={error} />
          {created ? (
            <p className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">
              הבקשה נקלטה ונמצאת בעיבוד.{" "}
              <Link href={`/?company=${company.code}&request=${created}`} className="font-medium underline">
                לפתוח אותה במסך העבודה
              </Link>
            </p>
          ) : null}
        </div>
      </Panel>
    </main>
  );
}
