import { type RefObject, useLayoutEffect, useState } from "react";

/** ¿Mide el elemento al menos `min` px? Como un corte `@4xl`, pero para decidir qué se monta. */
export const useWide = (ref: RefObject<HTMLElement | null>, min: number): boolean => {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWide(el.getBoundingClientRect().width >= min);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, min]);
  return wide;
};
