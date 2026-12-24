package setup

import "regexp"

var bootSection = regexp.MustCompile(`(?m)^\s*\[boot\]`)

// SystemdHint cuenta qué se gana al activar systemd en una distro de WSL que no lo
// tiene y con qué órdenes. Forge no ejecuta ninguna: piden sudo y apagan todas las
// distros. wslConf es el /etc/wsl.conf de ahora, del que se conserva el resto.
func SystemdHint(wslConf string) string {
	enable := `printf '\n[boot]\nsystemd=true\n' | sudo tee -a /etc/wsl.conf`
	if bootSection.MatchString(wslConf) {
		enable = `sudo sed -i -E '/^\s*systemd\s*=/d; s/^\s*\[boot\].*/[boot]\nsystemd=true/' /etc/wsl.conf`
	}
	return `Esta distro no tiene systemd: Forge arranca al abrir un terminal o con cualquier
comando forge, y no cuenta el uso que haya antes. Con systemd arranca con la distro.
Si quieres activarlo:
  1. En esta distro:
     ` + enable + `
  2. En PowerShell (cierra todas las distros, guarda antes lo que tengas abierto):
     wsl --shutdown
  3. Abre otra vez la distro:
     forge setup`
}
