import { log, logEnabled } from "./log";
import { inFlightCommands } from "./tracedInvoke";
import { useUIStore } from "../store";

const STALL_MS = 200;
const IDLE_POLL_MS = 2_000;

export function startStallLog() {
  let last = 0;

  const frame = (now: number) => {
    if (!logEnabled("debug")) {
      last = 0;
      setTimeout(idle, IDLE_POLL_MS);
      return;
    }
    const gap = now - last;
    if (last !== 0 && gap > STALL_MS && !document.hidden) {
      const pending = inFlightCommands();
      const ui = useUIStore.getState();
      const view = ui.activeTabId === "home" ? `home/${ui.homeSection}` : ui.activeTabId;
      log.debug("stall", `${Math.round(gap)}ms on ${view}; in flight: ${pending.length ? pending.join(", ") : "none"}`);
    }
    last = now;
    requestAnimationFrame(frame);
  };

  const idle = () => {
    if (logEnabled("debug")) requestAnimationFrame(frame);
    else setTimeout(idle, IDLE_POLL_MS);
  };

  document.addEventListener("visibilitychange", () => {
    last = 0;
  });
  idle();
}
