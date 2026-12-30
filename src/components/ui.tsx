"use client";

// The design system's building blocks (ADR-36), shared by every screen: one card, one button,
// one badge, one table style, one form-field style and one tab style. Corporate palette: slate
// neutrals, navy (slate-900) for structure, indigo-600 for the main action, subdued badges
// (src/lib/labels.ts TONE_CLASSES). Icons are lucide-react line icons, 16px, gray; no emojis.
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { TONE_CLASSES, type Tone } from "@/src/lib/labels";

/** Size and stroke of every icon in the app. */
export const ICON = { size: 16, strokeWidth: 1.75 } as const;

/** A text field, select or textarea. */
export const FIELD =
  "rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-50 disabled:text-slate-500";

/** The label above a field. */
export const FIELD_LABEL = "text-xs font-medium text-slate-600";

/** A white card with a thin border. With a title it gets a header row (icon, title, things on the end). */
export function Panel({
  title,
  icon: Icon,
  aside,
  flush = false,
  className = "",
  children,
}: {
  title?: ReactNode;
  icon?: LucideIcon;
  aside?: ReactNode;
  /** No inner padding: for a table or a list that runs to the edges. */
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`rounded-lg border border-slate-200/80 bg-white shadow-sm ${className}`}>
      {title ? (
        <header className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2.5">
          {Icon ? <Icon {...ICON} aria-hidden className="shrink-0 text-slate-400" /> : null}
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          {aside ? <div className="ms-auto flex flex-wrap items-center gap-2">{aside}</div> : null}
        </header>
      ) : null}
      <div className={flush ? "" : "p-4"}>{children}</div>
    </section>
  );
}

const BUTTON_VARIANTS = {
  primary: "bg-indigo-600 text-white shadow-sm hover:bg-indigo-700",
  secondary: "border border-slate-300 bg-white text-slate-700 shadow-sm hover:bg-slate-50 hover:text-slate-900",
  ghost: "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
  danger: "border border-rose-200 bg-white text-rose-700 shadow-sm hover:bg-rose-50",
} as const;

export function Button({
  children,
  onClick,
  disabled,
  variant = "primary",
  icon: Icon,
  size = "md",
  full = false,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: keyof typeof BUTTON_VARIANTS;
  icon?: LucideIcon;
  size?: "sm" | "md";
  full?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50 ${
        size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-2 text-sm"
      } ${full ? "w-full" : ""} ${BUTTON_VARIANTS[variant]}`}
    >
      {Icon ? <Icon {...ICON} size={size === "sm" ? 14 : 16} aria-hidden className="shrink-0 opacity-80" /> : null}
      {children}
    </button>
  );
}

/** A small status label in one of the subdued tones. */
export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-xs font-medium leading-4 ${TONE_CLASSES[tone]}`}>
      {children}
    </span>
  );
}

/** A line of meta data with a gray icon: channel, time, PNR. */
export function Meta({ icon: Icon, children, ltr }: { icon: LucideIcon; children: ReactNode; ltr?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-slate-500">
      <Icon {...ICON} size={14} aria-hidden className="shrink-0 text-slate-400" />
      {ltr ? <span dir="ltr">{children}</span> : children}
    </span>
  );
}

export function ErrorText({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-sm text-rose-700">
      {error}
    </p>
  ) : null;
}

/** "Loading…" or an empty list, in the muted text of the design. */
export function Muted({ children }: { children: ReactNode }) {
  return <p className="text-sm text-slate-500">{children}</p>;
}

/** A quote from a source (the client's message, the policy, the fare rules): a muted box with a line on the start side. */
export function Quote({ children, dir, className = "" }: { children: ReactNode; dir?: "rtl" | "ltr"; className?: string }) {
  return (
    <blockquote
      dir={dir}
      className={`rounded-e-md border-s-2 border-slate-300 bg-slate-50 px-3 py-2 text-start text-sm leading-relaxed text-slate-700 ${className}`}
    >
      {children}
    </blockquote>
  );
}

// ---------- tables ----------

/** The header row of a data table. */
export const THEAD = "border-b border-slate-200 bg-slate-50/80";
/** A body row of a data table. */
export const TROW = "border-b border-slate-100 last:border-0";

export function Th({ children, className = "" }: { children?: ReactNode; className?: string }) {
  return <th className={`whitespace-nowrap px-3 py-2 text-start text-xs font-medium text-slate-500 ${className}`}>{children}</th>;
}

/** A table cell. `ltr`: codes and amounts; `nowrap`: keep on one line. */
export function Td({
  children,
  ltr,
  nowrap = true,
  className = "",
}: {
  children: ReactNode;
  ltr?: boolean;
  nowrap?: boolean;
  className?: string;
}) {
  return (
    <td className={`px-3 py-2 align-top ${nowrap ? "whitespace-nowrap" : ""} ${className}`}>
      {ltr ? <span dir="ltr" className="tabular-nums">{children}</span> : children}
    </td>
  );
}

// ---------- tabs and segmented choices ----------

/** An underline tab (the header and the test console). */
export function tabClass(active: boolean): string {
  return `-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-1 py-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 ${
    active ? "border-slate-900 font-medium text-slate-900" : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
  }`;
}

/** A row of choices where one is selected (a channel, a filter). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap rounded-md border border-slate-200 bg-slate-50 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
            o.value === value ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200" : "text-slate-500 hover:text-slate-800"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
