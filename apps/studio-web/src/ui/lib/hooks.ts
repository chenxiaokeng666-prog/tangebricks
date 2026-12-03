import { useCallback, useLayoutEffect, useState } from "react";
import type { Ref, RefCallback } from "react";

/** One ref callback that sets every ref given (a component's own ref and its caller's). */
export function useMergedRef<T>(...refs: Array<Ref<T> | undefined>): RefCallback<T> {
  return useCallback((node: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as { current: T | null }).current = node;
    }
  }, refs);
}

/**
 * Whether an element's text is cut off by its ellipsis (single-line rule: the full text then goes in a tooltip).
 * Re-measured when the element or its text resizes.
 */
export function useTruncated(element: HTMLElement | null, text: unknown): boolean {
  const [truncated, setTruncated] = useState(false);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => setTruncated(element.scrollWidth > element.clientWidth + 0.5);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, text]);
  return truncated;
}
