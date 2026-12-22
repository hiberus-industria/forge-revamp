import { PanelLeft } from "lucide-react";
import { Slot } from "radix-ui";
import * as React from "react";
import { useMedia } from "@/hooks/use-media";
import { cn } from "@/lib/utils";
import { Button } from "./button.tsx";
import { Kbd } from "./kbd.tsx";
import { Sheet, SheetContent } from "./sheet.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";

/*
 * `Sidebar` de shadcn/ui, reducido a lo que usa Forge: columna fija que se pliega a iconos (⌘B) y,
 * en móvil, un panel. Entre 768 y 1099 px empieza plegada para dejar sitio a la página.
 */
const PREFERENCE = "forge.sidebar";
const SHORTCUT = "b";

interface SidebarState {
  readonly open: boolean;
  readonly isMobile: boolean;
  readonly openMobile: boolean;
  readonly setOpenMobile: (open: boolean) => void;
  readonly toggle: () => void;
}
const Context = React.createContext<SidebarState | null>(null);

export const useSidebar = (): SidebarState => {
  const context = React.useContext(Context);
  if (!context) throw new Error("useSidebar va dentro de un SidebarProvider");
  return context;
};

export function SidebarProvider({ className, children, ...props }: React.ComponentProps<"div">) {
  const isMobile = useMedia("(max-width: 767px)");
  const compact = useMedia("(max-width: 1099px)");
  const [openMobile, setOpenMobile] = React.useState(false);
  const [openCompact, setOpenCompact] = React.useState(false);
  const [openWide, setOpenWide] = React.useState(
    () => window.localStorage.getItem(PREFERENCE) !== "collapsed",
  );
  const toggle = React.useCallback(() => {
    if (isMobile) return setOpenMobile((o) => !o);
    if (compact) return setOpenCompact((o) => !o);
    setOpenWide((o) => {
      window.localStorage.setItem(PREFERENCE, o ? "collapsed" : "expanded");
      return !o;
    });
  }, [isMobile, compact]);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== SHORTCUT || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);
  const open = compact ? openCompact : openWide;
  const value = React.useMemo(
    () => ({ open, isMobile, openMobile, setOpenMobile, toggle }),
    [open, isMobile, openMobile, toggle],
  );
  return (
    <Context.Provider value={value}>
      <div
        data-sidebar={isMobile ? "mobile" : open ? "expanded" : "collapsed"}
        className={cn(
          "flex min-h-svh w-full [--sidebar:0px] data-[sidebar=collapsed]:[--sidebar:56px] data-[sidebar=expanded]:[--sidebar:240px]",
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </Context.Provider>
  );
}

export function Sidebar(props: { label: string; children: React.ReactNode }) {
  const { open, isMobile, openMobile, setOpenMobile } = useSidebar();
  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile}>
        <SheetContent side="left" title={props.label} hideTitle data-mobile="true">
          <nav
            aria-label={props.label}
            className="group flex flex-1 flex-col"
            data-state="expanded"
          >
            {props.children}
          </nav>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    // `dvh` y no `svh`: al desplazarse, Safari pliega su barra y la ventana crece; el menú, con ella.
    <nav
      aria-label={props.label}
      data-slot="sidebar"
      data-state={open ? "expanded" : "collapsed"}
      className="group sticky top-0 flex h-dvh w-(--sidebar) flex-none flex-col border-r border-rule transition-[width] duration-200"
    >
      {props.children}
    </nav>
  );
}

export function SidebarTrigger({ className }: { className?: string }) {
  const { open, isMobile, toggle } = useSidebar();
  const label = isMobile ? "Abrir el menú" : open ? "Plegar el menú" : "Desplegar el menú";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          onClick={toggle}
          className={cn("text-graphite hover:text-ink", className)}
        >
          <PanelLeft aria-hidden />
        </Button>
      </TooltipTrigger>
      {isMobile ? null : (
        <TooltipContent side="bottom" className="flex items-center gap-2">
          {label}
          <Kbd>Ctrl B</Kbd>
        </TooltipContent>
      )}
    </Tooltip>
  );
}

export const SidebarHeader = ({ className, ...props }: React.ComponentProps<"div">) => (
  <div className={cn("flex h-14 flex-none items-center px-4.5", className)} {...props} />
);

export const SidebarContent = ({ className, ...props }: React.ComponentProps<"div">) => (
  <div
    className={cn(
      "flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-2.5 py-2",
      className,
    )}
    {...props}
  />
);

export const SidebarFooter = ({ className, ...props }: React.ComponentProps<"div">) => (
  <div className={cn("flex flex-none flex-col gap-0.5 p-2.5", className)} {...props} />
);

export function SidebarGroup(props: { label?: string | null; children: React.ReactNode }) {
  return (
    <div>
      {props.label ? (
        // Plegada no cabe: queda una raya, y el nombre solo para quien no la ve.
        <div className="type-caption flex h-7 items-center px-2 text-graphite">
          <span className="group-data-[state=collapsed]:sr-only">{props.label}</span>
          <span
            aria-hidden
            className="hidden h-px w-full bg-rule group-data-[state=collapsed]:block"
          />
        </div>
      ) : null}
      <ul className="flex flex-col gap-0.5">{props.children}</ul>
    </div>
  );
}

/**
 * Una entrada del menú: icono, nombre y, si algo espera, cuánto. Plegada, el nombre sale al pasar y
 * el aviso queda como un punto en el icono.
 */
export function SidebarItem(props: {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  count?: number;
  /** Qué cuenta el número, para quien no lo ve: «2 días sin confirmar». */
  countLabel?: string | undefined;
  /** A la derecha, si no hay contador: el atajo. */
  hint?: React.ReactNode;
  asChild?: boolean;
  children: React.ReactElement<{ children?: React.ReactNode }>;
}) {
  const { open, isMobile } = useSidebar();
  const item = (
    <Slot.Root
      data-active={props.active ? "" : undefined}
      className="relative flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-left whitespace-nowrap no-underline outline-offset-0 hover:bg-hover-veil disabled:cursor-default disabled:text-graphite disabled:hover:bg-transparent data-active:bg-highlighter data-active:font-strong data-active:text-accent-foreground pointer-coarse:h-11 [&>svg]:size-[18px] [&>svg]:flex-none"
    >
      {React.cloneElement(
        props.children,
        {},
        <>
          {props.icon}
          <span className="min-w-0 flex-1 truncate group-data-[state=collapsed]:sr-only">
            {props.label}
          </span>
          {props.count ? (
            <span
              className={cn(
                "type-caption font-strong tabular-nums group-data-[state=collapsed]:absolute group-data-[state=collapsed]:top-1 group-data-[state=collapsed]:right-1 group-data-[state=collapsed]:size-2 group-data-[state=collapsed]:rounded-full group-data-[state=collapsed]:bg-red-pencil group-data-[state=collapsed]:text-[0px]",
                props.active ? "text-accent-foreground" : "text-red-pencil",
              )}
            >
              <span aria-hidden={props.countLabel ? true : undefined}>{props.count}</span>
              {props.countLabel ? <span className="sr-only">{props.countLabel}</span> : null}
            </span>
          ) : props.hint ? (
            <span
              aria-hidden
              className="text-graphite group-data-[state=collapsed]:hidden pointer-coarse:hidden"
            >
              {props.hint}
            </span>
          ) : null}
        </>,
      )}
    </Slot.Root>
  );
  return (
    <li>
      {open || isMobile ? (
        item
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>{item}</TooltipTrigger>
          <TooltipContent side="right">{props.label}</TooltipContent>
        </Tooltip>
      )}
    </li>
  );
}
