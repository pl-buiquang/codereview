import { memo, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { queryClient } from "./lib/queryClient";
import { TabBar } from "./components/TabBar";
import { DashboardPanel } from "./components/DashboardPanel";
import { HomeNav } from "./components/HomeNav";
import { ReviewView } from "./components/ReviewView";
import { Toaster } from "./components/Toaster";
import { TooltipLayer } from "./components/TooltipLayer";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { CommandPalette } from "./components/CommandPalette";
import { UpdateBanner } from "./components/UpdateBanner";
import { SettingsView } from "./components/SettingsView";
import { StatusBar } from "./components/StatusBar";
import { api } from "./lib/api";
import { toast } from "./lib/toast";
import { isCloseTabShortcut, isEditableTarget } from "./lib/keyboard";
import { actionFor, comboFromEvent, isModified } from "./lib/shortcuts";
import { trackShortcut } from "./lib/activity";
import { currentShortcutBindings, useSettingsStore } from "./lib/settings";
import { goBack, goForward, startNavHistory } from "./lib/navHistory";
import { toggleCommandPalette } from "./lib/commandPalette";
import { useApplySettings } from "./lib/useApplySettings";
import { useDeepLinkListener } from "./lib/deepLink";
import { dismissSplash } from "./lib/splash";
import { GIT_CHANGED_EVENT, gitChangedQueryKeys, type GitChangedPayload } from "./lib/gitChanged";
import { useSyncBridge } from "./lib/sync";
import { useRoutineEvents } from "./lib/routines";
import { useShadowEvalEvents } from "./lib/shadowEval";
import { useImportLegacyAiModels } from "./lib/aiProfiles";
import { useImageDiffEvents } from "./lib/imageDiff";
import { useExplainerEvents } from "./lib/explainer";
import { brief, log } from "./lib/log";
import { useUIStore, type HomeSection, type Tab } from "./store";
import type { AiReviewUpdated } from "./lib/types";

const CLOSE_ACTIVE_TAB_EVENT = "close-active-tab";
const FOCUS_UPDATED_EVENT = "focus-updated";
const AI_REVIEW_UPDATED_EVENT = "ai-review-updated";
const AI_RUN_RECORDED_EVENT = "ai-run-recorded";

function closeActiveTab() {
  const { activeTabId, closeTab } = useUIStore.getState();
  closeTab(activeTabId);
}

function isTauriRuntime(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

function registerCloseTabKeydown() {
  const onKey = (e: KeyboardEvent) => {
    if (!isCloseTabShortcut(e)) return;
    e.preventDefault();
    closeActiveTab();
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}

const GO_SECTIONS: Record<string, HomeSection> = {
  goInbox: "inbox",
  goBoard: "board",
  goReviews: "reviews",
  goSessions: "sessions",
  goWorktrees: "worktrees",
  goRepositories: "repositories",
};

function switchTab(dir: -1 | 1) {
  const { tabs, activeTabId, setActiveTab } = useUIStore.getState();
  if (tabs.length < 2) return;
  const i = Math.max(0, tabs.findIndex((t) => t.id === activeTabId));
  setActiveTab(tabs[(i + dir + tabs.length) % tabs.length].id);
}

async function reopenClosedTab() {
  const ui = useUIStore.getState();
  for (let tab = ui.popClosedTab(); tab; tab = ui.popClosedTab()) {
    if (tab.kind === "settings") return ui.openSettingsTab();
    if (tab.kind !== "review" || tab.reviewId == null) continue;
    const exists = await api.getReview(tab.reviewId).then(
      () => true,
      () => false,
    );
    if (exists) return ui.openReview(tab.reviewId, tab.repoId);
  }
}

function runGlobalAction(action: string) {
  const ui = useUIStore.getState();
  if (action in GO_SECTIONS) return ui.setHomeSection(GO_SECTIONS[action]);
  switch (action) {
    case "palette":
      return toggleCommandPalette();
    case "prevTab":
      return switchTab(-1);
    case "nextTab":
      return switchTab(1);
    case "navBack":
      return goBack();
    case "navForward":
      return goForward();
    case "openSettings":
      return ui.openSettingsTab();
    case "reopenTab":
      return void reopenClosedTab();
    case "boardToggleView": {
      if (ui.activeTabId !== "home" || ui.homeRepoId != null || ui.homeSection !== "board") return;
      const settings = useSettingsStore.getState();
      return settings.setBoardViewMode(settings.boardViewMode === "list" ? "kanban" : "list");
    }
  }
}

function App() {
  useApplySettings();
  useDeepLinkListener();
  useSyncBridge();
  useRoutineEvents();
  useShadowEvalEvents();
  useImportLegacyAiModels();
  useImageDiffEvents();
  useExplainerEvents();
  const tabs = useUIStore((s) => s.tabs);
  const closeTab = useUIStore((s) => s.closeTab);
  const openRepoIds = useUIStore((s) => s.openRepoIds);
  const homeRepoId = useUIStore((s) => s.homeRepoId);
  const forgetRepo = useUIStore((s) => s.forgetRepo);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<{ review_id: number }>(FOCUS_UPDATED_EVENT, ({ payload }) => {
      queryClient.invalidateQueries({ queryKey: ["focus", payload.review_id] });
      queryClient.invalidateQueries({ queryKey: ["review", payload.review_id] });
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
    })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch((e) => console.warn("Could not register focus listener", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<AiReviewUpdated>(AI_REVIEW_UPDATED_EVENT, ({ payload }) => {
      queryClient.invalidateQueries({ queryKey: ["ai-review-status", payload.review_id] });
      if (payload.status === "running") return;
      queryClient.invalidateQueries({ queryKey: ["review", payload.review_id] });
      queryClient.invalidateQueries({ queryKey: ["focus", payload.review_id] });
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      if (payload.status === "failed") {
        toast.error(`AI review (${payload.layer}) failed:\n${payload.error ?? "unknown error"}`);
      } else {
        toast.info(`AI review (${payload.layer}) finished${payload.summary ? `:\n${payload.summary}` : ""}`);
      }
    })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch((e) => console.warn("Could not register AI review listener", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen(AI_RUN_RECORDED_EVENT, () => queryClient.invalidateQueries({ queryKey: ["ai-usage"] }))
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch((e) => console.warn("Could not register AI usage listener", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<GitChangedPayload>(GIT_CHANGED_EVENT, ({ payload }) => {
      log.debug("event", `${GIT_CHANGED_EVENT} ${brief(payload)}`);
      for (const queryKey of gitChangedQueryKeys(payload)) queryClient.invalidateQueries({ queryKey });
    })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch((e) => console.warn("Could not register git-changed listener", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (isTauriRuntime()) {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      let unlistenFallback: (() => void) | undefined;
      listen(CLOSE_ACTIVE_TAB_EVENT, closeActiveTab)
        .then((dispose) => {
          if (disposed) dispose();
          else unlisten = dispose;
        })
        .catch((e) => {
          console.warn("Could not register close-tab menu shortcut", e);
          if (!disposed) unlistenFallback = registerCloseTabKeydown();
        });
      return () => {
        disposed = true;
        unlisten?.();
        unlistenFallback?.();
      };
    }

    return registerCloseTabKeydown();
  }, []);

  useEffect(() => {
    const stop = startNavHistory();
    const onKey = (e: KeyboardEvent) => {
      const action = actionFor(e, "global", currentShortcutBindings());
      if (action == null) return;
      const combo = comboFromEvent(e);
      if (combo && !isModified(combo) && isEditableTarget(e.target)) return;
      if ((action === "navBack" || action === "navForward" || action === "boardToggleView") && isEditableTarget(e.target)) return;
      e.preventDefault();
      trackShortcut(action);
      runGlobalAction(action);
    };
    // Mouse side buttons: 3 = back, 4 = forward.
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      if (e.type === "mouseup") (e.button === 3 ? goBack : goForward)();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onMouse);
    window.addEventListener("mouseup", onMouse);
    return () => {
      stop();
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onMouse);
      window.removeEventListener("mouseup", onMouse);
    };
  }, []);

  const reposQuery = useQuery({
    queryKey: ["repositories"],
    queryFn: api.listRepositories,
  });
  const repos = reposQuery.data;
  const reposFetching = reposQuery.isFetching;
  const reposFetched = reposQuery.isFetched;

  useEffect(() => {
    if (!reposFetched) return;
    document.fonts.ready.then(() => requestAnimationFrame(dismissSplash));
  }, [reposFetched]);

  // Show a one-time toast when the app installs/updates the bundled cr CLI.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    api.crInstallNote().then((note) => {
      if (note) toast.info(note);
    });
  }, []);

  // Drop review tabs and open repos whose repository was removed in a previous session.
  // Only act on a settled list — acting mid-fetch would race a just-added repo
  // (whose tab is opened optimistically before the refetch lands).
  useEffect(() => {
    if (!repos || reposFetching) return;
    const ids = new Set(repos.map((r) => r.id));
    for (const tab of tabs) {
      if (tab.kind === "review" && tab.repoId != null && !ids.has(tab.repoId)) {
        closeTab(tab.id);
      }
    }
    for (const id of [...openRepoIds, homeRepoId]) {
      if (id != null && !ids.has(id)) forgetRepo(id);
    }
  }, [repos, reposFetching, tabs, closeTab, openRepoIds, homeRepoId, forgetRepo]);

  return (
    <div className="app-shell">
      <UpdateBanner />
      <TabBar />
      <div className="app-body">
        <AppSidebar />
        <TabPanes />
      </div>
      <StatusBar />
      <Toaster />
      <TooltipLayer />
      <ConfirmDialog />
      <CommandPalette />
    </div>
  );
}

function AppSidebar() {
  const collapsed = useUIStore((s) => s.sidebarCollapsed);
  return <HomeNav collapsed={collapsed} />;
}

// Keep every tab mounted (hidden when inactive) so switching preserves each
// tab's scroll position and component state. Subscribing to `tabs` (not the
// active id) keeps this list from re-rendering on a switch; only the two panes
// whose `active` prop flips re-render, and their heavy content is memoized.
function TabPanes() {
  const tabs = useUIStore((s) => s.tabs);
  const activeTabId = useUIStore((s) => s.activeTabId);
  const activeId = tabs.some((t) => t.id === activeTabId) ? activeTabId : tabs[0]?.id;
  // Render panes in a stable id-sorted order, decoupled from the tab-bar order.
  // Only `display` decides which pane shows, so the order here is invisible — but
  // keeping it stable means reordering tabs never moves these heavy mounted diff
  // subtrees in the DOM, which is what made a drag-drop feel laggy.
  const panes = [...tabs].sort((a, b) => a.id.localeCompare(b.id));
  return (
    <div className="tab-content">
      {panes.map((tab) => (
        <TabPane key={tab.id} tab={tab} active={tab.id === activeId} />
      ))}
    </div>
  );
}

// Visibility (the `active` flag) is split from content so a tab switch only
// toggles this wrapper's `display` — TabContent, memoized on the stable `tab`
// object, never re-renders, so the diff subtree is left untouched.
const TabPane = memo(function TabPane({ tab, active }: { tab: Tab; active: boolean }) {
  // Restored tabs mount (and fetch) on first activation, not at startup; once
  // opened they stay mounted so later switches are instant.
  const [everActive, setEverActive] = useState(active);
  if (active && !everActive) setEverActive(true);
  return (
    <div className="tab-pane" style={active ? undefined : { display: "none" }}>
      {everActive && <TabContent tab={tab} />}
    </div>
  );
});

const TabContent = memo(function TabContent({ tab }: { tab: Tab }) {
  if (tab.kind === "settings") return <SettingsView />;
  if (tab.kind === "review" && tab.reviewId != null) {
    return <ReviewView key={tab.reviewId} reviewId={tab.reviewId} />;
  }
  return <DashboardPanel />;
});

export default App;
