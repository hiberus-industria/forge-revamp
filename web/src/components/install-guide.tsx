import { useState } from "react";
import { CopyField } from "./copy-field.tsx";
import { defaultOs, type InstallOs, installCommand } from "./install-command.ts";
import { Segmented } from "./ui/segmented.tsx";

const SYSTEMS: readonly { readonly id: InstallOs; readonly label: string }[] = [
  { id: "unix", label: "macOS, Linux y WSL" },
  { id: "windows", label: "Windows" },
];

/**
 * Cómo se instala Forge en un dispositivo: la misma pieza en Primeros pasos y en Ajustes. Un sistema
 * cada vez, empezando por el del navegador, y dónde se pega (en Windows solo vale PowerShell).
 */
export function InstallGuide() {
  const [os, setOs] = useState<InstallOs>(() => defaultOs(navigator.userAgent));
  return (
    <div className="@container">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p>{os === "windows" ? "Pega esto en PowerShell" : "Pega esto en una terminal"}</p>
        <div className="type-caption">
          <Segmented label="Sistema operativo" value={os} options={SYSTEMS} onChange={setOs} />
        </div>
      </div>
      <CopyField command={installCommand(os, window.location.origin)} />
    </div>
  );
}
