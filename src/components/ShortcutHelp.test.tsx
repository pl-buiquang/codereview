import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ShortcutHelp } from "./ShortcutHelp";
import { FIXED_SHORTCUTS, SHORTCUT_ACTIONS } from "../lib/shortcuts";
import { useSettingsStore } from "../lib/settings";

describe("ShortcutHelp", () => {
  it("renders every bound action and the fixed shortcuts, hiding unbound actions", () => {
    render(<ShortcutHelp onClose={() => {}} />);
    for (const a of SHORTCUT_ACTIONS) {
      if (a.defaults.length > 0) expect(screen.getByText(a.label)).toBeInTheDocument();
      else expect(screen.queryByText(a.label)).toBeNull();
    }
    for (const f of FIXED_SHORTCUTS) expect(screen.getByText(f.label)).toBeInTheDocument();
  });

  it("shows the user's own bindings", () => {
    act(() => useSettingsStore.getState().setShortcut("stackNext", ["mod+shift+arrowright"]));
    render(<ShortcutHelp onClose={() => {}} />);
    expect(screen.getByText("Next PR in the stack")).toBeInTheDocument();
    act(() => useSettingsStore.getState().resetAllShortcuts());
  });

  it("closes on backdrop click and ✕, but not on panel-body click", async () => {
    const onClose = vi.fn();
    const { container } = render(<ShortcutHelp onClose={onClose} />);

    await userEvent.click(screen.getByText("Keyboard shortcuts"));
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTitle("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);

    const backdrop = container.querySelector(".modal-backdrop")!;
    await userEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
