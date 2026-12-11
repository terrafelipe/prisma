// « Periféricos »: battery of the wireless mouse and headset, a ring and a number per device; the
// flyout shows the state, a large bar, when it was read and a button to the maker's app.

import { ExternalLink, Headphones, Mouse, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PanelHeader, Popover, spanCss } from "../components/ui";
import { useI18n } from "../i18n";
import { ipc } from "../lib/ipc";
import { useNow, usePolled } from "../lib/hooks";
import type { Peripheral, WidgetProps } from "../types/prisma";

const SAMPLE: Peripheral[] = [
  { id: "mouse", name: "Rapoo", percent: 98, charge: "battery", readAt: null, app: null },
  { id: "headset", name: "MCHOSE X9", percent: 37, charge: "charging", readAt: null, app: null },
];
const EASE = "700ms cubic-bezier(0.16, 1, 0.3, 1)";
const R = 15;
const CIRCLE = 2 * Math.PI * R;
const RING = "calc(var(--lb-tile-h) - 6px)";

function tone(p: Peripheral): string {
  if (p.charge === "asleep" || p.percent === null) return "var(--lb-faint)";
  if (p.charge !== "battery" || p.percent > 50) return "var(--lb-green)";
  return p.percent > 20 ? "var(--lb-amber)" : "var(--lb-red)";
}

/** Eases a shown number toward `target` (expo out); jumps when the user asks for reduced motion. */
function useCountUp(target: number): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (start === target || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      from.current = target;
      setShown(target);
      return;
    }
    const t0 = performance.now();
    let frame = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 700);
      const v = Math.round(start + (target - start) * (1 - Math.pow(2, -10 * k)));
      from.current = v;
      setShown(v);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

function DeviceIcon({ id, size }: { id: Peripheral["id"]; size: number | string }) {
  const Icon = id === "mouse" ? Mouse : Headphones;
  return <Icon size={size} strokeWidth={2.2} />;
}

/** `bare`: ring only, the number stays in the tooltip and the flyout; `named`: the device's name under it. */
function Ring({ p, bare, named }: { p: Peripheral; bare?: boolean; named?: boolean }) {
  const pct = useCountUp(p.percent ?? 0);
  const color = tone(p);
  return (
    <div className="flex items-center gap-1.5">
      {/* Sized from the bar so the ring stays inside its capsule at every dock size. */}
      <div className="relative grid place-items-center" style={{ width: RING, height: RING }}>
        <svg viewBox="0 0 34 34" className="absolute inset-0 -rotate-90" aria-hidden>
          <circle cx="17" cy="17" r={R} fill="none" stroke="var(--lb-track)" strokeWidth="2.75" />
          <circle
            cx="17"
            cy="17"
            r={R}
            fill="none"
            stroke={color}
            strokeWidth="2.75"
            strokeLinecap="round"
            strokeDasharray={CIRCLE}
            strokeDashoffset={CIRCLE * (1 - (p.percent ?? 0) / 100)}
            style={{ transition: `stroke-dashoffset ${EASE}, stroke ${EASE}` }}
          />
        </svg>
        <span className="grid h-1/2 w-1/2 place-items-center" style={{ color: p.charge === "asleep" ? "var(--lb-faint)" : "var(--lb-text)" }}>
          <DeviceIcon id={p.id} size="100%" />
        </span>
        {(p.charge === "charging" || p.charge === "full") && (
          <span className="absolute -end-1 -top-0.5 grid h-3 w-3 place-items-center rounded-full" style={{ background: "var(--lb-green)" }}>
            <Zap size={8} strokeWidth={3} fill="#fff" color="#fff" />
          </span>
        )}
      </div>
      {!bare && (
        <span className="min-w-0 leading-tight">
          <span className="block font-semibold tabular-nums" style={{ color: p.charge === "asleep" ? "var(--lb-faint)" : "var(--lb-text)" }}>
            {p.percent === null ? "–" : `${pct}%`}
          </span>
          {named && <span className="block max-w-[72px] truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>{p.name}</span>}
        </span>
      )}
    </div>
  );
}

function Row({ p, now }: { p: Peripheral; now: number }) {
  const { t } = useI18n();
  const pct = useCountUp(p.percent ?? 0);
  const color = tone(p);
  const minutes = p.readAt === null ? null : Math.floor((now - p.readAt) / 60000);
  const read = minutes === null ? t("peripherals.neverRead") : minutes < 1 ? t("peripherals.readNow") : t("peripherals.readAgo", { n: minutes });
  return (
    <li className="lb-sec gap-2">
      <div className="flex items-center gap-2.5">
        <span style={{ color }}>
          <DeviceIcon id={p.id} size={18} />
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate font-semibold">{t(p.id === "mouse" ? "peripherals.mouse" : "peripherals.headset", { name: p.name })}</div>
          <div className="text-[12px] lb-muted">{t(`peripherals.${p.charge}`)}</div>
        </div>
        <div className="text-[15px] font-semibold tabular-nums" style={{ color, transition: `color ${EASE}` }}>
          {p.percent === null ? "–" : `${pct}%`}
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: "var(--lb-track)" }}>
        <div className="h-full rounded-full" style={{ width: `${p.percent ?? 0}%`, background: color, transition: `width ${EASE}, background ${EASE}` }} />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] tabular-nums lb-faint">{read}</span>
        {p.app && (
          <button
            className="lb-p-btn lb-focus -me-1.5"
            onClick={() => void ipc.launchApp(p.app!)}
          >
            {t("peripherals.open", { app: p.id === "mouse" ? "A HUB" : "MCHOSE HUB" })}
            <ExternalLink size={12} strokeWidth={2.2} />
          </button>
        )}
      </div>
    </li>
  );
}

export function PeripheralsWidget({ span, preview }: WidgetProps) {
  const bare = span === "1x1" || span === "icon";
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [live] = usePolled(ipc.peripherals, 5000, !preview);
  const now = useNow(open ? 30000 : 0);
  const list = preview ? SAMPLE : (live ?? []);
  const empty = list.length === 0;
  // The icon tile has room for one ring: the device that needs charging first.
  const shown = span === "icon" ? [...list].sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101)).slice(0, 1) : list;

  const tip = empty ? t("peripherals.none") : list.map((p) => `${p.name}: ${p.percent === null ? "–" : `${p.percent}%`}`).join(" · ");
  const toggle = () => !preview && !empty && setOpen((o) => !o);
  return (
    <>
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        aria-label={t("widget.peripherals.name")}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={tip}
        className={`lb-card lb-focus flex shrink-0 items-center ${span === "icon" ? "justify-center" : "px-2"} ${span === "1x1" ? "lb-unit-min" : ""} ${bare ? "gap-2" : "gap-3"} ${span === "2x1" || span === "3x1" ? "justify-center" : ""} ${empty ? "" : "cursor-pointer"}`}
        style={span === "1x1" || span === "auto" ? { height: "var(--lb-tile-h)" } : spanCss(span)}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          toggle();
        }}
      >
        {/* Held in place while no receiver answers yet, so the widgets beside it do not jump. */}
        {empty ? (
          <span className="flex items-center gap-1.5" style={{ color: "var(--lb-faint)" }}>
            <Mouse size={16} strokeWidth={2.2} />
            {span !== "icon" && <Headphones size={16} strokeWidth={2.2} />}
          </span>
        ) : (
          shown.map((p) => <Ring key={p.id} p={p} bare={bare} named={span === "3x1"} />)
        )}
      </div>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={320} testId="peripherals-flyout">
        <PanelHeader title={t("widget.peripherals.name")} />
        <ul className="mt-2 flex flex-col gap-2 p-0">
          {list.map((p) => (
            <Row key={p.id} p={p} now={now} />
          ))}
        </ul>
      </Popover>
    </>
  );
}
