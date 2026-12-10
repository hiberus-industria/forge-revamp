package service

// runValue es el comando de la clave Run: el supervisor, entrecomillado.
func runValue(e Env) string { return `"` + e.Supervisor() + `"` }

func checkRunKey(e Env) (Status, error) {
	st := Status{Mechanism: `HKCU\…\Run + forge-daemon.exe`}
	v, ok, err := getRunKey()
	if err != nil || !ok {
		return st, err
	}
	st.Installed = true
	if v != runValue(e) {
		st.Problems = append(st.Problems, "la entrada de inicio de Forge no apunta a este binario")
	}
	if !fileExists(e.Supervisor()) {
		st.Problems = append(st.Problems, "falta "+SupervisorName+" junto a forge.exe")
	}
	return st, nil
}
