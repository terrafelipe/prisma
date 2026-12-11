import { PanelBottom, PanelLeft, PanelRight, PanelTop, type LucideIcon } from "lucide-react";
import { useHub } from "../engine/DataHub";
import { SIZE_ORDER, THEMES, THEME_ORDER } from "../engine/ThemeEngine";
import { useI18n } from "../i18n";
import { patchSettings, useSettings } from "../lib/hooks";
import { ipc } from "../lib/ipc";

const POSITIONS: { id: "bottom" | "top" | "left" | "right"; icon: LucideIcon }[] = [
  { id: "bottom", icon: PanelBottom },
  { id: "top", icon: PanelTop },
  { id: "left", icon: PanelLeft },
  { id: "right", icon: PanelRight },
];
/** Glyph size per preset: the segmented control shows the scale itself instead of a translated label. */
const SIZE_GLYPH = [10, 12, 14, 16];

/** « Aparência » in the dock's right-click menu: style, size and position in one panel. Picks apply at once and
 *  keep the menu open, so the user can compare. */
export function AppearancePanel() {
  const { t } = useI18n();
  const settings = useSettings();
  const position = useHub((s) => s.position);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="lb-label">{t("menu.style")}</div>
      <div className="grid grid-cols-7 gap-[6px] px-1">
        {THEME_ORDER.map((id) => {
          const theme = THEMES[id];
          const clear = theme.usesGlassShader || theme.surface === "transparent";
          const name = t(`theme.${id}.name`);
          return (
            <button
              key={id}
              type="button"
              className="lb-swatch lb-focus"
              aria-pressed={settings?.theme === id}
              aria-label={name}
              title={name}
              style={{ background: clear ? "linear-gradient(135deg, rgb(255 255 255 / 0.4), rgb(255 255 255 / 0.04))" : theme.surface }}
              onClick={() => void patchSettings((s) => ({ ...s, theme: id }))}
            />
          );
        })}
      </div>
      <div className="lb-label mt-1">{t("menu.size")}</div>
      <div className="lb-seg" role="group" aria-label={t("menu.size")}>
        {SIZE_ORDER.map((sz, i) => (
          <button key={sz} type="button" className="lb-focus" aria-pressed={settings?.size === sz} title={t(`size.${sz}`)} aria-label={t(`size.${sz}`)} onClick={() => void patchSettings((s) => ({ ...s, size: sz }))}>
            <span style={{ fontSize: SIZE_GLYPH[i], fontWeight: 600 }}>A</span>
          </button>
        ))}
      </div>
      <div className="lb-label mt-1">{t("menu.position")}</div>
      <div className="lb-seg" role="group" aria-label={t("menu.position")}>
        {POSITIONS.map(({ id, icon: Icon }) => (
          <button key={id} type="button" className="lb-focus" aria-pressed={position === id} title={t(`menu.${id}`)} aria-label={t(`menu.${id}`)} onClick={() => void ipc.setDockPosition(id)}>
            <Icon size={15} strokeWidth={2} />
          </button>
        ))}
      </div>
    </div>
  );
}
