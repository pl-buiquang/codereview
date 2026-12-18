import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface Selection<K> {
  active: boolean;
  setActive: (on: boolean) => void;
  selected: Set<K>;
  /** Selected keys among `rowKeys`, unique, in row order. */
  visibleSelected: K[];
  allSelected: boolean;
  someSelected: boolean;
  isSelected: (key: K) => boolean;
  toggleRow: (index: number, shift: boolean) => void;
  setMany: (keys: K[], on: boolean) => void;
  toggleAll: () => void;
  clear: () => void;
}

/** Multi-select over an ordered list of row keys. A key may appear on several rows (a card shown
 *  in several groups): the selection is a set of keys, so every row of a key shares its state and
 *  `visibleSelected` lists each key once. Leaving select mode clears the selection, and Escape
 *  leaves it. `universe` (defaults to `rowKeys`) drops keys that no longer exist. */
export function useSelection<K>(rowKeys: K[], universe?: K[]): Selection<K> {
  const [active, setActiveState] = useState(false);
  const [selected, setSelected] = useState<Set<K>>(() => new Set());
  const anchor = useRef<{ key: K; index: number } | null>(null);
  const known = universe ?? rowKeys;

  useEffect(() => {
    const keys = new Set(known);
    setSelected((prev) => {
      const next = new Set([...prev].filter((k) => keys.has(k)));
      return next.size === prev.size ? prev : next;
    });
  }, [known]);

  const clear = useCallback(() => {
    setSelected(new Set());
    anchor.current = null;
  }, []);

  const setActive = useCallback(
    (on: boolean) => {
      setActiveState(on);
      if (!on) clear();
    },
    [clear],
  );

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTextEntry(e.target)) return;
      if (document.querySelector("[aria-modal='true']")) return;
      setActive(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, setActive]);

  const visibleSelected = useMemo(() => [...new Set(rowKeys)].filter((k) => selected.has(k)), [rowKeys, selected]);
  const uniqueCount = useMemo(() => new Set(rowKeys).size, [rowKeys]);
  const allSelected = uniqueCount > 0 && visibleSelected.length === uniqueCount;

  const toggleRow = (index: number, shift: boolean) => {
    const key = rowKeys[index];
    if (key === undefined) return;
    const a = anchor.current;
    const anchorIndex = a == null ? -1 : rowKeys[a.index] === a.key ? a.index : rowKeys.indexOf(a.key);
    setSelected((prev) => {
      const next = new Set(prev);
      if (shift && a && anchorIndex >= 0) {
        const [from, to] = anchorIndex < index ? [anchorIndex, index] : [index, anchorIndex];
        const on = prev.has(a.key);
        for (const k of rowKeys.slice(from, to + 1)) {
          if (on) next.add(k);
          else next.delete(k);
        }
      } else if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (!shift || anchorIndex < 0) anchor.current = { key, index };
  };

  const setMany = (keys: K[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });

  return {
    active,
    setActive,
    selected,
    visibleSelected,
    allSelected,
    someSelected: visibleSelected.length > 0,
    isSelected: (key) => selected.has(key),
    toggleRow,
    setMany,
    toggleAll: () => setMany(rowKeys, !allSelected),
    clear,
  };
}

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLInputElement) return target.type !== "checkbox" && target.type !== "radio";
  return target.closest("textarea, select, [contenteditable]") != null;
}
