import type { ReactNode } from "react";

/** Una tecla. */
export const Kbd = (props: { children: ReactNode }) => (
  <kbd
    data-slot="kbd"
    className="inline-flex h-5 min-w-5 items-center justify-center rounded-[3px] px-1 font-sans text-[12px] leading-4 shadow-[inset_0_0_0_1px_currentColor]"
  >
    {props.children}
  </kbd>
);
