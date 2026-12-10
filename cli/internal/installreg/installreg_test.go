package installreg

import "testing"

func TestRemovePathEntry(t *testing.T) {
	dir := `C:\Users\ana\AppData\Local\Programs\forge`
	cases := []struct {
		name, path, want string
		found            bool
	}{
		{"en medio", `C:\a;` + dir + `;%USERPROFILE%\bin`, `C:\a;%USERPROFILE%\bin`, true},
		{"sin distinguir mayúsculas ni barra final", `C:\a;C:\USERS\ANA\AppData\Local\Programs\Forge\;C:\b`, `C:\a;C:\b`, true},
		{"repetida y con huecos", dir + `;;C:\a;` + dir, `C:\a`, true},
		{"ausente", `C:\a;C:\forge-other`, `C:\a;C:\forge-other`, false},
		{"vacío", ``, ``, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, found := removePathEntry(c.path, dir)
			if got != c.want || found != c.found {
				t.Fatalf("removePathEntry(%q) = %q, %v; want %q, %v", c.path, got, found, c.want, c.found)
			}
		})
	}
}
