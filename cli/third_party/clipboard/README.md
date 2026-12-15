# github.com/atotto/clipboard v0.1.4 (copia de Forge)

Copia de [atotto/clipboard](https://github.com/atotto/clipboard) v0.1.4 (licencia BSD, `LICENSE`) que el CLI usa con un `replace` en `cli/go.mod`. Único cambio: en Unix la búsqueda de `xclip`, `xsel`, `wl-copy`… pasa del `init` a la primera copia o pegada (`detectOnce`). El `init` original costaba ~66 ms en WSL en cada arranque del binario y `forge statusline` debe responder en < 50 ms (P2.5). La importa `charm.land/bubbles/v2` (vía `huh`). Si la librería original lo corrige, se quita el `replace`.
