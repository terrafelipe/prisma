// « Éjecter USB »: a USB pill with the number of removable / external drives; the flyout lists each
// one (letter, label, space) with a one-click Eject (Windows' own "Safely Remove Hardware").
// Re-listed on WM_DEVICECHANGE (`usb:changed`), never polled.

import { HardDriveDownload, Usb } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Popover, ProgressBar, spanCss } from "../components/ui";
import { useI18n } from "../i18n";
import { formatGb } from "../lib/format";
import { errorMessage, ipc, subscribe } from "../lib/ipc";
import { useLocalState } from "../lib/hooks";
import type { UsbDrive, WidgetProps } from "../types/prisma";

const GB = 1024 ** 3;
const SAMPLE: UsbDrive[] = [{ id: "sample", letter: "E:", label: "Kingston USB", freeBytes: 21.4 * GB, totalBytes: 28.8 * GB }];

/** Plugged drives (re-listed on `usb:changed`) + eject; shared by the USB tile and the hidden-icons card. */
export function useUsbDrives(preview = false) {
  const { t } = useI18n();
  const [drives, setDrives] = useState<UsbDrive[] | null>(preview ? SAMPLE : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    void ipc.usbDrives().then(setDrives).catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(() => {
    if (preview) return;
    load();
    return subscribe("usb:changed", load);
  }, [preview, load]);

  const eject = (drive: UsbDrive) => {
    setBusy(drive.id);
    setError(null);
    ipc
      .usbEject(drive.id)
      .then(() => {
        void ipc.pushToast({ id: `usb-${Date.now()}`, kind: "system", title: t("usb.safe"), subtitle: `${drive.label || t("usb.drive")} (${drive.letter})` });
        load();
      })
      .catch((e) => setError(errorMessage(e) === "Device is currently in use" ? t("usb.inUse") : errorMessage(e)))
      .finally(() => setBusy(null));
  };
  return { drives, busy, error, eject };
}

/** One row per drive: name + letter, used space, Eject. */
export function UsbDriveRows(props: { drives: UsbDrive[]; busy: string | null; onEject: (drive: UsbDrive) => void }) {
  const { t } = useI18n();
  return (
    <ul className="flex flex-col gap-1.5">
      {props.drives.map((d) => {
        const used = d.totalBytes > 0 ? 100 - (d.freeBytes / d.totalBytes) * 100 : 0;
        return (
          <li key={`${d.id}-${d.letter}`} className="flex items-center gap-2.5 rounded-[8px] px-2 py-1.5" style={{ background: "var(--lb-card)" }}>
            <HardDriveDownload size={16} strokeWidth={2.2} className="shrink-0" style={{ color: "var(--lb-accent)" }} />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate text-[13px] font-semibold">{`${d.label || t("usb.drive")} (${d.letter})`}</div>
              <ProgressBar value={used} color={used > 90 ? "var(--lb-red)" : "var(--lb-accent)"} height={4} className="my-1" />
              <div className="text-[11px] tabular-nums lb-faint">{t("storage.freeOf", { free: formatGb(d.freeBytes / GB), total: formatGb(d.totalBytes / GB) })}</div>
            </div>
            <button className="lb-icon-btn lb-focus h-7 shrink-0 px-2.5 text-[12px] font-semibold" style={{ background: "var(--lb-track)" }} disabled={props.busy !== null} onClick={() => props.onEject(d)}>
              {props.busy === d.id ? "…" : t("usb.eject")}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function UsbEjectWidget({ instance, span, preview }: WidgetProps) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const { drives, busy, error, eject } = useUsbDrives(preview);
  const [hideEmpty, setHideEmpty] = useLocalState(`winglass.usb.hideEmpty.${instance.instanceId}`, false);

  const list = drives ?? [];
  const count = list.length;
  const wide = span === "2x1" || span === "3x1";
  const first = list[0];
  // Optional: no pill at all while nothing is plugged in (and its flyout closed).
  if (!preview && hideEmpty && count === 0 && !open) return null;

  return (
    <>
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        aria-label={t("widget.usb.name")}
        title={count ? t("usb.count", { n: count }) : t("usb.none")}
        className={`lb-card lb-focus relative flex shrink-0 cursor-pointer items-center ${span === "1x1" ? "lb-unit-min" : ""} ${wide ? "gap-2 px-2.5" : "justify-center"}`}
        data-fit={wide || span === "icon" ? undefined : "icon"}
        style={wide || span === "icon" ? spanCss(span) : { height: "var(--lb-tile-h)" }}
        onClick={() => !preview && setOpen((o) => !o)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !preview && setOpen((o) => !o)}
      >
        <Usb size={17} strokeWidth={2.2} className={`shrink-0 ${count ? "" : "lb-muted"}`} />
        {wide && (
          <span className="min-w-0 flex-1 leading-tight">
            <span className={`block truncate ${first ? "font-semibold" : "lb-muted"}`}>
              {first ? `${first.label || t("usb.drive")} (${first.letter})` : t("usb.none")}
            </span>
            {span === "3x1" && first && (
              <span className="block truncate tabular-nums lb-muted" style={{ fontSize: "var(--lb-small)" }}>
                {t("storage.freeOf", { free: formatGb(first.freeBytes / GB), total: formatGb(first.totalBytes / GB) })}
              </span>
            )}
          </span>
        )}
        {(wide ? count > 1 : count > 0) && (
          <span className="absolute end-1 top-1 min-w-[15px] rounded-full px-1 text-center text-[9.5px] font-bold leading-[15px] text-white tabular-nums" style={{ background: "var(--lb-accent)" }}>
            {count}
          </span>
        )}
      </div>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={300} testId="usb-flyout">
        <div className="mb-2 font-semibold">{t("widget.usb.name")}</div>
        {error && <div className="mb-2 text-[12px]" style={{ color: "var(--lb-red)" }}>{error}</div>}
        {drives === null ? (
          <div className="py-5 text-center text-[12px] lb-muted">{t("common.loading")}</div>
        ) : count === 0 ? (
          <div className="py-5 text-center text-[12px] lb-muted">{t("usb.none")}</div>
        ) : (
          <UsbDriveRows drives={list} busy={busy} onEject={eject} />
        )}
        <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-[12px] lb-muted">
          <input type="checkbox" checked={hideEmpty} onChange={(e) => setHideEmpty(e.target.checked)} />
          {t("usb.hideEmpty")}
        </label>
      </Popover>
    </>
  );
}
