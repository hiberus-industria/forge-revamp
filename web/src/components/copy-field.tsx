import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./ui/button.tsx";

/** Un comando para pegar en una terminal: se lee entero y se copia con su botón. */
export function CopyField(props: { command: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="flex items-center gap-2 rounded-md py-0.5 pr-0.5 pl-3 shadow-[inset_0_0_0_1px_var(--rule)]">
      <code className="mono min-w-0 flex-1 py-1.5 break-all">{props.command}</code>
      <Button
        variant="ghost"
        className="px-3"
        aria-label={copied ? "Copiado" : `Copiar ${props.command}`}
        onClick={() => {
          void navigator.clipboard?.writeText(props.command).catch(() => {});
          setCopied(true);
        }}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        <span className="@max-xl:hidden">{copied ? "Copiado" : "Copiar"}</span>
      </Button>
    </div>
  );
}
