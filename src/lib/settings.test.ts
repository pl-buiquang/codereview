import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
  useSettingsStore,
  effectiveTheme,
  parseRepoStripPrefixes,
  stripRepoPrefix,
  DEFAULT_DIFF_FONT_SIZE,
  exportSettings,
  importSettings,
} from "./settings";
import { DEFAULT_CUSTOM_THEME, customThemeStyle } from "./customTheme";

beforeEach(() => {
  useSettingsStore.setState({
    direction: "a",
    customTheme: DEFAULT_CUSTOM_THEME,
    mode: "system",
    diffFontSize: DEFAULT_DIFF_FONT_SIZE,
    defaultViewType: "split",
    defaultThreeDot: true,
    botLogins: "",
    repoStripPrefixes: "",
    autoSync: "periodic",
    discoveryIntervalMin: 5,
    fileTestPatterns: "",
    fileConfigPatterns: "",
  });
});

const migrate = useSettingsStore.persist.getOptions().migrate!;

describe("useSettingsStore", () => {
  it("has sensible defaults (direction a, system mode, 12px, split, three-dot)", () => {
    const s = useSettingsStore.getState();
    expect(s.direction).toBe("a");
    expect(s.mode).toBe("system");
    expect(s.diffFontSize).toBe(12);
    expect(s.defaultViewType).toBe("split");
    expect(s.defaultThreeDot).toBe(true);
    expect(s.autoSync).toBe("periodic");
    expect(s.discoveryIntervalMin).toBe(5);
  });

  it("setters update each field", () => {
    const s = useSettingsStore.getState();
    s.setDirection("c");
    s.setMode("light");
    s.setDiffFontSize(16);
    s.setDefaultViewType("unified");
    s.setDefaultThreeDot(false);
    s.setBotLogins("dependabot, renovate");
    s.setRepoStripPrefixes("megacorp/widgets-");
    s.setAutoSync("on_focus");
    s.setDiscoveryIntervalMin(30);
    const n = useSettingsStore.getState();
    expect(n.direction).toBe("c");
    expect(n.mode).toBe("light");
    expect(n.diffFontSize).toBe(16);
    expect(n.defaultViewType).toBe("unified");
    expect(n.defaultThreeDot).toBe(false);
    expect(n.botLogins).toBe("dependabot, renovate");
    expect(n.repoStripPrefixes).toBe("megacorp/widgets-");
    expect(n.autoSync).toBe("on_focus");
    expect(n.discoveryIntervalMin).toBe(30);
  });

  it("partialize persists the v2 keys and no setters", () => {
    const snapshot = useSettingsStore.persist.getOptions().partialize!(
      useSettingsStore.getState(),
    ) as Record<string, unknown>;
    expect(Object.keys(snapshot).sort()).toEqual(
      [
        "aiEnabled",
        "autoFetchMinutes",
        "autoSync",
        "boardMonitor",
        "boardMonitorLogOpen",
        "boardMonitorIntervalMin",
        "boardArchiveDays",
        "boardSnoozeOptions",
        "boardSnoozes",
        "boardNeedsActionSnoozed",
        "boardBadgeKinds",
        "boardCommentAuthors",
        "boardCountDone",
        "boardOverviewOpen",
        "boardViewMode",
        "boardListSort",
        "boardListGroup",
        "boardListIncludeDone",
        "boardListCollapsedGroups",
        "boardStatusBorderSide",
        "botLogins",
        "conversationIgnoreRules",
        "customTheme",
        "defaultTerminal",
        "defaultThreeDot",
        "defaultViewType",
        "diffFontSize",
        "direction",
        "discoveryIntervalMin",
        "excludedRepos",
        "fileConfigPatterns",
        "fileTestPatterns",
        "largeDiffMaxLines",
        "leftPaneTab",
        "logLevel",
        "activityTracking",
        "markEdits",
        "diffMarkers",
        "stackNavReplacesTab",
        "relatedPrReplacesTab",
        "mode",
        "legacyAiModels",
        "repoBasePaths",
        "repoStripPrefixes",
        "opencodeModelProviders",
        "sessionHistoryDays",
        "showDesktopSessions",
        "sessionSummaryDir",
        "sessionSummaryFork",
        "shortcutOverrides",
        "tmuxSessionName",
        "tmuxTarget",
        "workspaceChatDir",
        "workspaceChatMaxItems",
        "workspaceChatIncludeDone",
        "workspaceChatWidth",
        "tabOwnership",
      ].sort(),
    );
  });
});

describe("exportSettings / importSettings", () => {
  it("round-trips the persisted settings", () => {
    const s = useSettingsStore.getState();
    s.setMode("light");
    s.setDiffFontSize(15);
    s.setFileTestPatterns("*.spec.rb");
    const json = exportSettings();
    expect(JSON.parse(json)).toMatchObject({ app: "codereview", kind: "settings" });

    s.setMode("dark");
    s.setDiffFontSize(11);
    s.setFileTestPatterns("");
    const applied = importSettings(json);
    const n = useSettingsStore.getState();
    expect(applied).toBe(56);
    expect(n.mode).toBe("light");
    expect(n.diffFontSize).toBe(15);
    expect(n.fileTestPatterns).toBe("*.spec.rb");
  });

  it("round-trips shortcut overrides and drops unknown actions", () => {
    const s = useSettingsStore.getState();
    s.setShortcut("stackNext", ["mod+shift+arrowright"]);
    s.setShortcut("prevFile", []);
    const json = exportSettings();

    s.resetAllShortcuts();
    importSettings(json);
    expect(useSettingsStore.getState().shortcutOverrides).toEqual({ stackNext: ["mod+shift+arrowright"], prevFile: [] });

    importSettings(JSON.stringify({ settings: { shortcutOverrides: { bogus: ["x"], nextFile: ["l", 1] } } }));
    expect(useSettingsStore.getState().shortcutOverrides).toEqual({ nextFile: ["l"] });
    s.resetAllShortcuts();
  });

  it("round-trips the custom theme and normalizes a malformed one", () => {
    const s = useSettingsStore.getState();
    s.setDirection("custom");
    s.setCustomTheme({ ...DEFAULT_CUSTOM_THEME, base: "c", corners: "round", dark: { accent: "#112233" } });
    const json = exportSettings();

    s.setDirection("a");
    s.setCustomTheme(DEFAULT_CUSTOM_THEME);
    importSettings(json);
    const n = useSettingsStore.getState();
    expect(n.direction).toBe("custom");
    expect(n.customTheme).toMatchObject({ base: "c", corners: "round", dark: { accent: "#112233" } });

    importSettings(JSON.stringify({ settings: { customTheme: { base: "zzz", dark: { accent: "red" }, uiFont: 3 } } }));
    expect(useSettingsStore.getState().customTheme).toEqual(DEFAULT_CUSTOM_THEME);
  });

  it("accepts a bare settings object and skips unknown or mistyped keys", () => {
    const applied = importSettings(
      JSON.stringify({ mode: "neon", diffFontSize: "big", botLogins: "renovate", foo: 1 }),
    );
    const n = useSettingsStore.getState();
    expect(applied).toBe(1);
    expect(n.botLogins).toBe("renovate");
    expect(n.mode).toBe("system");
    expect(n.diffFontSize).toBe(DEFAULT_DIFF_FONT_SIZE);
  });

  it("rejects invalid JSON and files with no recognized settings", () => {
    expect(() => importSettings("not json")).toThrow(/valid JSON/);
    expect(() => importSettings("[]")).toThrow(/No recognized/);
    expect(() => importSettings("42")).toThrow(/No settings/);
  });
});

describe("settings migration to v2", () => {
  it("v0 (flat `theme`) → v2: maps mode, resets direction, keeps non-theme settings", () => {
    const out = migrate(
      {
        theme: "light",
        reviewTabColor: "#abcdef",
        diffFontSize: 15,
        defaultViewType: "unified",
        defaultThreeDot: false,
        botLogins: "bot1",
        autoSync: "off",
      },
      0,
    ) as Record<string, unknown>;
    expect(out.direction).toBe("a");
    expect(out.mode).toBe("light");
    expect(out.diffFontSize).toBe(15);
    expect(out.defaultViewType).toBe("unified");
    expect(out.defaultThreeDot).toBe(false);
    expect(out.botLogins).toBe("bot1");
    expect(out.autoSync).toBe("off");
    expect(out).not.toHaveProperty("reviewTabColor");
    expect(out).not.toHaveProperty("theme");
  });

  it("v1 (`themeMode` + theme slots) → v2: maps mode, drops custom-theme fields", () => {
    const out = migrate(
      {
        themeMode: "light",
        customThemes: [{ id: "x", name: "X" }],
        darkThemeId: "x",
        lightThemeId: "builtin-light",
        diffFontSize: 13,
        defaultViewType: "split",
        defaultThreeDot: true,
        botLogins: "",
      },
      1,
    ) as Record<string, unknown>;
    expect(out.direction).toBe("a");
    expect(out.mode).toBe("light");
    expect(out.diffFontSize).toBe(13);
    expect(out).not.toHaveProperty("customThemes");
    expect(out).not.toHaveProperty("darkThemeId");
    expect(out).not.toHaveProperty("lightThemeId");
    expect(out).not.toHaveProperty("themeMode");
  });

  it("non-dark/light old mode collapses to system; missing fields fall back to defaults", () => {
    expect((migrate({ themeMode: "system" }, 1) as Record<string, unknown>).mode).toBe("system");
    const out = migrate({}, 1) as Record<string, unknown>;
    expect(out.mode).toBe("system");
    expect(out.diffFontSize).toBe(DEFAULT_DIFF_FONT_SIZE);
    expect(out.defaultViewType).toBe("split");
    expect(out.defaultThreeDot).toBe(true);
    expect(out.botLogins).toBe("");
    expect(out.repoStripPrefixes).toBe("");
    expect(out.autoSync).toBe("periodic");
    expect(out.discoveryIntervalMin).toBe(5);
  });
});

describe("settings migration to v12", () => {
  it("moves the old 3-day session history default to 30 but keeps custom values", () => {
    expect((migrate({ sessionHistoryDays: 3 }, 11) as Record<string, unknown>).sessionHistoryDays).toBe(30);
    expect((migrate({ sessionHistoryDays: 7 }, 11) as Record<string, unknown>).sessionHistoryDays).toBe(7);
    expect((migrate({ sessionHistoryDays: 3 }, 12) as Record<string, unknown>).sessionHistoryDays).toBe(3);
  });
});

describe("settings migration from v2+", () => {
  it("keeps every valid persisted value, including direction and newer keys", () => {
    const out = migrate(
      { direction: "c", mode: "dark", sessionSummaryDir: "~/notes", tmuxTarget: "per_repo", sessionHistoryDays: 7 },
      9,
    ) as Record<string, unknown>;
    expect(out.direction).toBe("c");
    expect(out.mode).toBe("dark");
    expect(out.sessionSummaryDir).toBe("~/notes");
    expect(out.tmuxTarget).toBe("per_repo");
    expect(out.sessionHistoryDays).toBe(7);
    expect(out.repoBasePaths).toBe("~/projects");
  });

  it("drops mistyped or out-of-enum values back to defaults", () => {
    const out = migrate({ direction: "zzz", diffFontSize: "big", tmuxTarget: "nope" }, 9) as Record<string, unknown>;
    expect(out.direction).toBe("a");
    expect(out.diffFontSize).toBe(DEFAULT_DIFF_FONT_SIZE);
    expect(out.tmuxTarget).toBe("current");
  });
});

describe("parseRepoStripPrefixes", () => {
  it("splits on commas, trims, and drops empties (case preserved)", () => {
    expect(parseRepoStripPrefixes(" megacorp/Widgets- , acme/ ")).toEqual([
      "megacorp/Widgets-",
      "acme/",
    ]);
    expect(parseRepoStripPrefixes("")).toEqual([]);
    expect(parseRepoStripPrefixes(" , ,")).toEqual([]);
  });
});

describe("stripRepoPrefix", () => {
  it("strips the first matching prefix (order significant, case-sensitive)", () => {
    expect(stripRepoPrefix("megacorp/widgets-back", ["megacorp/widgets-"]))
      .toEqual({ display: "back", stripped: true });
    // First match wins even if a later prefix would also match.
    expect(stripRepoPrefix("acme/web", ["acme/", "acme/w"])).toEqual({
      display: "web",
      stripped: true,
    });
  });

  it("passes through when no prefix matches or the prefix list is empty", () => {
    expect(stripRepoPrefix("acme/web", [])).toEqual({ display: "acme/web", stripped: false });
    expect(stripRepoPrefix("acme/web", ["other/"])).toEqual({
      display: "acme/web",
      stripped: false,
    });
    // Case-sensitive: a case mismatch does not strip.
    expect(stripRepoPrefix("Acme/web", ["acme/"])).toEqual({
      display: "Acme/web",
      stripped: false,
    });
  });
});

describe("effectiveTheme", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("passes through explicit themes", () => {
    expect(effectiveTheme("dark")).toBe("dark");
    expect(effectiveTheme("light")).toBe("light");
  });

  it("resolves 'system' via the OS preference", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("light") }));
    expect(effectiveTheme("system")).toBe("light");
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(effectiveTheme("system")).toBe("dark");
  });
});

describe("rehydrating a stored custom theme", () => {
  it("fills the fields the stored theme predates, so painting it doesn't throw", async () => {
    const legacy = { base: "b", dark: { accent: "#112233" }, light: {}, uiFont: "inter", monoFont: "base", textSize: "base", corners: "base" };
    localStorage.setItem(
      "codereview-settings",
      JSON.stringify({ state: { direction: "custom", customTheme: legacy }, version: 10 }),
    );
    await useSettingsStore.persist.rehydrate();
    const theme = useSettingsStore.getState().customTheme;
    expect(theme).toMatchObject({ base: "b", uiFont: "inter", identFont: "base", shadows: "base", scrim: "base" });
    expect(() => customThemeStyle(theme, "dark")).not.toThrow();
    localStorage.removeItem("codereview-settings");
  });
});

describe("migrate: AI models moved into profiles", () => {
  it("keeps the old chat and overview models until the backend has imported them", () => {
    const out = migrate({ chatModel: " opus ", overviewModel: "sonnet", mode: "dark" }, 12) as Record<string, unknown>;
    expect(out.legacyAiModels).toEqual({ chat: "opus", overview: "sonnet" });
    expect(out).not.toHaveProperty("chatModel");
    expect(out).not.toHaveProperty("overviewModel");
    expect(out.mode).toBe("dark");
  });

  it("has nothing to import when both were empty or absent", () => {
    expect((migrate({ chatModel: "", overviewModel: "" }, 12) as Record<string, unknown>).legacyAiModels).toBeNull();
    expect((migrate({}, 11) as Record<string, unknown>).legacyAiModels).toBeNull();
  });

  it("keeps a pending import across later migrations and drops malformed values", () => {
    expect((migrate({ legacyAiModels: { chat: "opus", overview: "" } }, 13) as Record<string, unknown>).legacyAiModels).toEqual({
      chat: "opus",
      overview: "",
    });
    expect((migrate({ legacyAiModels: "x" }, 13) as Record<string, unknown>).legacyAiModels).toBeNull();
  });

  it("clearLegacyAiModels forgets them, and settings files never carry them", () => {
    useSettingsStore.setState({ legacyAiModels: { chat: "opus", overview: "" } });
    expect(JSON.parse(exportSettings()).settings).not.toHaveProperty("legacyAiModels");
    expect(() => importSettings(JSON.stringify({ mode: "dark", legacyAiModels: { chat: "x", overview: "y" } }))).not.toThrow();
    expect(useSettingsStore.getState().legacyAiModels).toEqual({ chat: "opus", overview: "" });
    useSettingsStore.getState().clearLegacyAiModels();
    expect(useSettingsStore.getState().legacyAiModels).toBeNull();
  });
});
