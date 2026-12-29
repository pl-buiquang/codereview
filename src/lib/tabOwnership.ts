export type TabOwnerIndicator = "top" | "bottom" | "left" | "tint";

export interface TabOwnerStyle {
  enabled: boolean;
  color: string;
  indicator: TabOwnerIndicator;
}

export interface TabOwnership {
  mine: TabOwnerStyle;
  others: TabOwnerStyle;
}

export const TAB_OWNER_INDICATORS: { label: string; value: TabOwnerIndicator }[] = [
  { label: "Top bar", value: "top" },
  { label: "Bottom bar", value: "bottom" },
  { label: "Left stripe", value: "left" },
  { label: "Tinted background", value: "tint" },
];

export const DEFAULT_TAB_OWNERSHIP: TabOwnership = {
  mine: { enabled: false, color: "#3fb950", indicator: "top" },
  others: { enabled: false, color: "#d29922", indicator: "top" },
};

const HEX = /^#[0-9a-f]{6}$/i;

function parseStyle(v: unknown, fallback: TabOwnerStyle): TabOwnerStyle {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return {
    enabled: typeof o.enabled === "boolean" ? o.enabled : fallback.enabled,
    color: typeof o.color === "string" && HEX.test(o.color) ? o.color : fallback.color,
    indicator: TAB_OWNER_INDICATORS.some((i) => i.value === o.indicator)
      ? (o.indicator as TabOwnerIndicator)
      : fallback.indicator,
  };
}

export function parseTabOwnership(v: unknown): TabOwnership {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return {
    mine: parseStyle(o.mine, DEFAULT_TAB_OWNERSHIP.mine),
    others: parseStyle(o.others, DEFAULT_TAB_OWNERSHIP.others),
  };
}

export function tabOwnerStyle(ownership: TabOwnership, isMine: boolean | null | undefined): TabOwnerStyle | null {
  if (isMine == null) return null;
  const style = isMine ? ownership.mine : ownership.others;
  return style.enabled ? style : null;
}
