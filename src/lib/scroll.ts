const MAX_FRAMES = 30;
const STABLE_FRAMES = 2;

export function scrollIntoViewSettled(
  el: HTMLElement,
  block: ScrollLogicalPosition = "center",
): () => void {
  el.scrollIntoView({ block });
  let last = el.getBoundingClientRect().top;
  let stable = 0;
  let frames = 0;
  let raf = 0;
  const tick = () => {
    if (!el.isConnected) return;
    const top = el.getBoundingClientRect().top;
    if (Math.abs(top - last) < 1) {
      if (++stable >= STABLE_FRAMES) return;
    } else {
      stable = 0;
      el.scrollIntoView({ block });
      last = el.getBoundingClientRect().top;
    }
    if (++frames < MAX_FRAMES) raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}
