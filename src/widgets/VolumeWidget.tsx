// System volume in the dock bar (Windows Core Audio / WASAPI).
//   · speaker glyph (muted / low / medium / high) + percentage
//   · mouse wheel over the card: ±2 % per notch, ±4 % when spinning fast
//   · click: frosted popover above the dock with mute, master slider, output-device selector and a
//     per-app mixer (« Volume des applications », WASAPI sessions grouped by executable)
//   · inside the popover the wheel changes a volume ONLY while the cursor is on a slider; everywhere
//     else it scrolls the popover normally
// External changes (media keys, Liner, the Windows flyout) arrive as `audio:state` pushes from the
// endpoint-volume callback, so the card never polls.

import { BatteryCharging, BatteryFull, BatteryLow, BatteryMedium, Bluetooth, Check, ChevronLeft, ChevronRight, EthernetPort, Moon, Settings, Speaker, Volume, Volume1, Volume2, VolumeX, Wifi, WifiOff, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppIcon } from "../components/AppIcon";
import { PanelHeader, Popover, StableValue, WidgetCard } from "../components/ui";
import { useI18n } from "../i18n";
import { errorMessage, ipc, on } from "../lib/ipc";
import { patchSettings, usePreview, useSettings } from "../lib/hooks";
import { BluetoothView, WifiView } from "../components/SystemMenu";
import { useRadios, type RadioKey } from "./SystemWidgets";
import type { AppAudio, AudioState, WidgetProps } from "../types/prisma";

const EMPTY: AudioState = { available: false, volume: 0, muted: false, deviceId: "", deviceName: "", devices: [] };
const SAMPLE: AudioState = {
  available: true,
  volume: 64,
  muted: false,
  deviceId: "sample",
  deviceName: "Speakers",
  devices: [{ id: "sample", name: "Speakers", isDefault: true }],
};

// ---------------------------------------------------------------- window-local audio store

let audio: AudioState = EMPTY;
let started = false;
const listeners = new Set<() => void>();

function setAudio(next: AudioState): void {
  audio = next;
  for (const l of Array.from(listeners)) l();
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  // The worker only pushes on change, and the listener registers asynchronously: re-query once it
  // is in place, and keep asking (every 2 s) until the default endpoint is bound.
  void on("audio:state", setAudio).then(() => {
    const poll = () =>
      ipc
        .audioState()
        .then((s) => {
          if (!audio.available || s.available) setAudio(s);
          if (!s.available) window.setTimeout(poll, 2000);
        })
        .catch(() => window.setTimeout(poll, 2000));
    void poll();
  });
}

function useAudio(): AudioState {
  ensureStarted();
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => audio,
  );
}

// ---------------------------------------------------------------- helpers

export type VolumeLevel = "muted" | "low" | "medium" | "high";

export function volumeLevel(volume: number, muted: boolean): VolumeLevel {
  if (muted || volume <= 0) return "muted";
  if (volume < 34) return "low";
  if (volume < 67) return "medium";
  return "high";
}

function VolumeGlyph({ level, size }: { level: VolumeLevel; size: number }) {
  const Icon = level === "muted" ? VolumeX : level === "low" ? Volume : level === "medium" ? Volume1 : Volume2;
  return <Icon size={size} className="shrink-0" style={{ color: level === "muted" ? "var(--lb-red)" : "var(--lb-text)" }} />;
}

/** Wheel notches -> step: 2 % normally, 4 % when notches arrive in quick succession. */
export function wheelStep(deltaY: number, msSinceLast: number): number {
  if (deltaY === 0) return 0;
  const magnitude = msSinceLast < 60 || Math.abs(deltaY) >= 200 ? 4 : 2;
  return deltaY < 0 ? magnitude : -magnitude;
}

/**
 * Range input that also takes the mouse wheel (±2 % / ±4 %). The listener is native and
 * non-passive so it can preventDefault (the popover must not scroll while a slider is under the
 * cursor) and stop propagation (the dock must not scroll horizontally either).
 */
function VolumeSlider(props: {
  value: number;
  onChange: (v: number) => void;
  onStep: (delta: number) => void;
  label: string;
  testId: string;
  disabled?: boolean;
}) {
  const { value, onChange, onStep, label, testId, disabled } = props;
  const ref = useRef<HTMLInputElement | null>(null);
  const stepRef = useRef(onStep);
  stepRef.current = onStep;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let last = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const now = performance.now();
      const step = wheelStep(e.deltaY, now - last);
      last = now;
      if (step) stepRef.current(step);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  return (
    <input
      ref={ref}
      data-testid={testId}
      type="range"
      min={0}
      max={100}
      step={1}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Number(e.target.value))}
      className="lb-range min-w-0 flex-1"
      style={{ "--fill": `${value}%` } as React.CSSProperties}
      aria-label={label}
    />
  );
}

/** Per-app sessions, polled every second while the popover is open. */
function useAppSessions(open: boolean): [AppAudio[], (next: AppAudio[]) => void, string | null] {
  const [apps, setApps] = useState<AppAudio[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = () =>
      ipc
        .getAudioSessions()
        .then((list) => {
          if (!alive) return;
          // Same sessions as a second ago: keep the array, no re-render of every row.
          setApps((prev) => (JSON.stringify(prev) === JSON.stringify(list) ? prev : list));
          setError(null);
        })
        .catch((e) => alive && setError(errorMessage(e)));
    void load();
    const timer = window.setInterval(load, 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [open]);
  return [apps, setApps, error];
}

export function AppVolumeRow({ app, onChanged, onError }: { app: AppAudio; onChanged: (list: AppAudio[]) => void; onError: (e: string) => void }) {
  const { t } = useI18n();
  // Optimistic level; requests are serialized so a fast wheel never reorders them.
  const [pending, setPending] = useState<number | null>(null);
  const latest = useRef<number | null>(null);
  const busy = useRef(false);
  const level = pending ?? app.volume;

  const send = useCallback(() => {
    if (busy.current || latest.current === null) return;
    const v = latest.current;
    latest.current = null;
    busy.current = true;
    ipc
      .setAppVolume(app.pid, v)
      .then(onChanged)
      .catch((e) => onError(errorMessage(e)))
      .finally(() => {
        busy.current = false;
        if (latest.current !== null) send();
        else setPending(null);
      });
  }, [app.pid, onChanged, onError]);

  const setLevel = (v: number) => {
    const clamped = Math.min(100, Math.max(0, Math.round(v)));
    setPending(clamped);
    latest.current = clamped;
    send();
  };

  const name = app.isSystem ? t("volume.systemSounds") : app.name;
  const shownLevel = app.muted ? 0 : level;
  return (
    <div data-testid="app-volume-row" className="flex items-center gap-2 px-1 py-1">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center" style={{ opacity: app.active ? 1 : 0.65 }}>
        {app.isSystem ? <Volume2 size={18} className="lb-muted" /> : <AppIcon iconKey={app.iconKey} size={22} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-[12px]" title={name}>{name}</span>
          <span className="shrink-0 text-[12px] tabular-nums lb-muted">{shownLevel}%</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            data-testid="app-volume-mute"
            className="lb-icon-btn h-6 w-6 shrink-0"
            onClick={() =>
              ipc
                .setAppMute(app.pid, !app.muted)
                .then(onChanged)
                .catch((e) => onError(errorMessage(e)))
            }
            title={app.muted ? t("volume.unmute") : t("volume.mute")}
            aria-label={app.muted ? t("volume.unmute") : t("volume.mute")}
          >
            <VolumeGlyph level={volumeLevel(level, app.muted)} size={14} />
          </button>
          <VolumeSlider
            testId="app-volume-slider"
            value={shownLevel}
            onChange={setLevel}
            onStep={(d) => setLevel((latest.current ?? level) + d)}
            label={name}
          />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- widget


/** One Windows-style quick-settings tile: the body toggles, the chevron (when given) opens its list. */
function QuickTile(props: { icon: LucideIcon; label: string; on: boolean | null; busy?: boolean; onToggle: () => void; onMore?: () => void }) {
  const { t } = useI18n();
  const { icon: Icon, label, on, busy, onToggle, onMore } = props;
  const unavailable = on === null;
  const bg = on ? "var(--lb-accent)" : "var(--lb-track)";
  const fg = on ? "#fff" : unavailable ? "var(--lb-faint)" : "var(--lb-text)";
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-1">
      <div className="flex h-11 w-full overflow-hidden rounded-[10px]" style={{ background: bg, color: fg, opacity: busy ? 0.6 : 1 }}>
        <button type="button" className="lb-focus flex flex-1 items-center justify-center border-none bg-transparent" style={{ color: "inherit" }} disabled={unavailable || busy} aria-pressed={!!on} aria-label={label} onClick={onToggle}>
          <Icon size={16} strokeWidth={2.2} />
        </button>
        {onMore && (
          <button type="button" className="lb-focus flex w-7 items-center justify-center border-none bg-transparent" style={{ color: "inherit", borderInlineStart: "1px solid rgba(127,127,127,0.25)" }} aria-label={t("quick.more", { name: label })} onClick={onMore}>
            <ChevronRight size={14} strokeWidth={2.4} />
          </button>
        )}
      </div>
      <span className="max-w-full truncate text-[11px] lb-muted">{label}</span>
    </div>
  );
}

function batteryGlyph(percent: number | null, charging: boolean): LucideIcon {
  if (charging) return BatteryCharging;
  const p = percent ?? 100;
  return p > 70 ? BatteryFull : p > 30 ? BatteryMedium : BatteryLow;
}

export function VolumeWidget({ span, preview: previewProp }: WidgetProps) {
  const { t } = useI18n();
  const preview = usePreview() || !!previewProp;
  const live = useAudio();
  const state = preview && !live.available ? SAMPLE : live;
  const ref = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Optimistic value while a wheel / slider request is in flight.
  const [pending, setPending] = useState<number | null>(null);
  const lastWheel = useRef(0);
  const queued = useRef(0);
  /** Slider level waiting to be sent (wheel notches queued after it are added on top). */
  const target = useRef<number | null>(null);
  const inFlight = useRef(false);

  const shown = pending ?? state.volume;
  const level = volumeLevel(shown, state.muted);
  // Quick settings: network and battery next to the speaker, radios in the flyout (like Windows).
  const settings = useSettings();
  const { state: radioOn, toggle: toggleRadio, busy: radioBusy, last } = useRadios();
  const [panel, setPanel] = useState<"main" | "wifi" | "bluetooth">("main");
  const netType = last?.networkType ?? "wifi";
  const NetIcon = netType === "ethernet" ? EthernetPort : netType === "disconnected" ? WifiOff : Wifi;
  const netTitle = netType === "ethernet" ? t("network.ethernet", { name: last?.networkAdapter ?? "Ethernet" }) : netType === "disconnected" ? t("network.offline") : last?.networkAdapter ? t("network.wifi", { name: last.networkAdapter }) : t("toggle.wifi");
  const hasBattery = !!last?.hasBattery;
  const BatIcon = batteryGlyph(last?.batteryPercent ?? null, !!last?.charging);
  const radio = (key: RadioKey) => ({ on: radioOn(key), busy: radioBusy === key, onToggle: () => void toggleRadio(key) });
  const openPage = (uri: string) => {
    setOpen(false);
    void ipc.openTarget(uri).catch(() => undefined);
  };

  // One request in flight, the latest intent sent next: a slider drag fired one call per pixel, unordered, and
  // each answer reset the optimistic level, so the knob jumped back mid-drag.
  const flush = useCallback(() => {
    if (inFlight.current || (queued.current === 0 && target.current === null)) return;
    const delta = queued.current;
    const level = target.current;
    queued.current = 0;
    target.current = null;
    inFlight.current = true;
    (level === null ? ipc.audioStep(delta) : ipc.audioSetVolume(Math.min(100, Math.max(0, level + delta))))
      .then((s) => {
        setAudio(s);
        setError(null);
      })
      .catch((e) => setError(errorMessage(e)))
      .finally(() => {
        inFlight.current = false;
        if (queued.current !== 0 || target.current !== null) flush();
        else setPending(null);
      });
  }, []);

  const stepMaster = (step: number) => {
    if (preview || !state.available || !step) return;
    queued.current += step;
    setPending((p) => Math.min(100, Math.max(0, (p ?? state.volume) + step)));
    flush();
  };

  // Wheel over the dock card itself (stopPropagation keeps the dock from scrolling horizontally).
  const onCardWheel = (e: React.WheelEvent) => {
    e.stopPropagation();
    const now = performance.now();
    const step = wheelStep(e.deltaY, now - lastWheel.current);
    lastWheel.current = now;
    stepMaster(step);
  };

  const [apps, setApps, appsError] = useAppSessions(open && !preview);
  const onAppError = useCallback((e: string) => setError(e), []);

  const setVolume = (v: number) => {
    setPending(v);
    queued.current = 0; // the knob's position supersedes notches still waiting
    target.current = v;
    flush();
  };

  const toggleMute = () => {
    ipc
      .audioSetMute(null)
      .then(setAudio)
      .catch((e) => setError(errorMessage(e)));
  };

  const pickDevice = (id: string) => {
    if (id === state.deviceId) return;
    ipc
      .audioSetDevice(id)
      .then((s) => {
        setAudio(s);
        setError(null);
      })
      .catch((e) => setError(errorMessage(e)));
  };

  useEffect(() => {
    if (!open) setPanel("main");
  }, [open]);

  const label = state.available ? (state.muted ? t("volume.muted") : `${shown}%`) : "–";
  const wide = span === "2x1" || span === "3x1";

  return (
    <>
      <WidgetCard
          span={span}
          cardRef={ref}
          title={error ?? [netTitle, state.available ? `${state.deviceName} · ${label}` : t("volume.unavailable"), hasBattery && last?.batteryPercent != null ? `${Math.round(last.batteryPercent)}%` : null].filter(Boolean).join("\n")}
          onClick={() => !preview && setOpen((o) => !o)}
          expanded={open}
          alert={error ? "warn" : null}
          onWheel={onCardWheel}
          className={`cursor-pointer gap-2 ${span === "1x1" ? "lb-unit-min" : ""}`}
          fit="value"
        >
          {span === "icon" ? (
            <VolumeGlyph level={state.available ? level : "muted"} size={18} />
          ) : (
          <div data-testid="volume-widget" className={`flex min-w-0 items-center gap-2 ${wide ? "w-full" : "justify-center"}`}>
            <NetIcon size={wide ? 17 : 16} className="shrink-0" style={{ color: netType === "disconnected" ? "var(--lb-faint)" : "var(--lb-text)" }} />
            {wide ? (
              <VolumeGlyph level={state.available ? level : "muted"} size={18} />
            ) : (
              <span className="flex shrink-0 items-center gap-1">
                <VolumeGlyph level={state.available ? level : "muted"} size={17} />
                <StableValue widest="100%" className="font-semibold tabular-nums" style={{ color: state.muted ? "var(--lb-faint)" : undefined, textAlign: "start" }}>
                  {state.available ? `${shown}%` : "–"}
                </StableValue>
              </span>
            )}
            {hasBattery && <BatIcon size={wide ? 18 : 17} className="shrink-0" style={{ color: (last?.batteryPercent ?? 100) <= 15 && !last?.charging ? "var(--lb-red)" : "var(--lb-text)" }} />}
            {wide ? (
              <div className="min-w-0 flex-1 leading-tight">
                <div className="flex items-baseline justify-between gap-1">
                  <span className="truncate font-semibold">{span === "3x1" && state.deviceName ? state.deviceName : t("volume.title")}</span>
                  <span className="shrink-0 font-semibold tabular-nums">{label}</span>
                </div>
                <div className="mt-1 h-1 w-full overflow-hidden rounded-full" style={{ background: "var(--lb-track)" }}>
                  <div
                    className="h-full rounded-full transition-[width] duration-150"
                    style={{ width: `${state.muted ? 0 : shown}%`, background: "var(--lb-accent)" }}
                  />
                </div>
              </div>
            ) : null}
          </div>
          )}
        </WidgetCard>
      <Popover anchor={ref} open={open && !preview} onClose={() => setOpen(false)} width={340}>
        {panel !== "main" ? (
          <div className="flex flex-col gap-2">
            <button type="button" className="lb-row lb-focus flex w-fit items-center gap-1 rounded-lg border-none bg-transparent px-1.5 py-1" style={{ color: "var(--lb-text)" }} onClick={() => setPanel("main")}>
              <ChevronLeft size={14} strokeWidth={2.4} />
              <span className="font-semibold">{t("quick.back")}</span>
            </button>
            {panel === "wifi" ? (
              <WifiView radioOn={radioOn("wifi")} openPage={openPage} radio={radio("wifi")} />
            ) : (
              <BluetoothView radioOn={radioOn("bluetooth")} openPage={openPage} radio={radio("bluetooth")} />
            )}
          </div>
        ) : (
        <div data-testid="volume-popover" className="flex min-h-0 flex-col gap-2">
          <PanelHeader title={t("volume.panelTitle")} meta={netTitle} />
          <div className="flex gap-2" data-testid="quick-tiles">
            <QuickTile icon={radioOn("wifi") === false ? WifiOff : Wifi} label={t("toggle.wifi")} {...radio("wifi")} onMore={() => setPanel("wifi")} />
            <QuickTile icon={Bluetooth} label={t("toggle.bluetooth")} {...radio("bluetooth")} onMore={() => setPanel("bluetooth")} />
            <QuickTile icon={Moon} label={t("sysmenu.dnd")} on={settings?.doNotDisturb ?? false} onToggle={() => void patchSettings((x) => ({ ...x, doNotDisturb: !x.doNotDisturb }))} />
          </div>
          {state.available ? (
          <>
          <div className="lb-sec">
            <div className="lb-sec-h">
              <button
                data-testid="volume-mute"
                className="lb-icon-btn -my-1 -ms-1.5 h-7 w-7 shrink-0"
                onClick={toggleMute}
                aria-label={state.muted ? t("volume.unmute") : t("volume.mute")}
                title={state.muted ? t("volume.unmute") : t("volume.mute")}
              >
                <VolumeGlyph level={level} size={16} />
              </button>
              <span className="min-w-0 flex-1 truncate">{t("volume.title")}</span>
              <span className="shrink-0 tabular-nums">{state.muted && pending === null ? "0%" : `${shown}%`}</span>
            </div>
            <VolumeSlider
              testId="volume-slider"
              // A drag while muted moves the knob at once (the backend un-mutes on a level above 0, #31).
              value={state.muted && pending === null ? 0 : shown}
              onChange={setVolume}
              onStep={stepMaster}
              label={t("volume.title")}
            />
          </div>
          <div className="lb-p-scroll lb-thin-scroll">
          <div className="lb-label">{t("volume.output")}</div>
          <div data-testid="volume-devices" className="flex flex-col gap-0.5">
            {state.devices.map((d) => (
              <button
                key={d.id}
                data-testid="volume-device"
                className="lb-row flex w-full items-center gap-2.5 rounded-[9px] border-none bg-transparent px-2 py-1.5 text-start"
                data-active={d.isDefault}
                style={{ color: "var(--lb-text)" }}
                onClick={() => pickDevice(d.id)}
              >
                <Speaker size={15} className="shrink-0 lb-muted" />
                <span className="min-w-0 flex-1 truncate">{d.name || t("volume.unknownDevice")}</span>
                {d.isDefault && <Check size={15} className="shrink-0" style={{ color: "var(--lb-accent)" }} />}
              </button>
            ))}
          </div>
          <div className="lb-label">{t("volume.apps")}</div>
          <div data-testid="volume-apps" className="lb-sec gap-0.5 px-2 py-1.5">
            {apps.length === 0 && <div className="px-1 py-1 text-[12px] lb-muted">{t("volume.noApps")}</div>}
            {apps.map((app) => (
              <AppVolumeRow key={app.pid} app={app} onChanged={setApps} onError={onAppError} />
            ))}
          </div>
          </div>
          </>
          ) : (
            <div className="px-1.5 text-[12px] lb-muted">{t("volume.unavailable")}</div>
          )}
          {(error ?? appsError) && (
            <div className="truncate px-1.5 text-[12px]" style={{ color: "var(--lb-red)" }} title={error ?? appsError ?? ""}>
              {error ?? appsError}
            </div>
          )}
          <div className="lb-p-foot">
            <span className="flex-1" />
            <button type="button" className="lb-p-btn lb-focus" onClick={() => openPage("ms-settings:sound")}>
              <Settings size={14} />
              {t("sound.settings")}
            </button>
          </div>
        </div>
        )}
      </Popover>
    </>
  );
}
