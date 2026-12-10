package update

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
)

// fakeRelease es un servidor de descargas falso con una versión publicada,
// con la forma de GoReleaser (P1.7): /v1/cli/versions y /downloads/<v>/.
type fakeRelease struct {
	Version string
	// Files: nombre en /downloads/<v>/ → contenido.
	Files map[string][]byte
}

// newRelease publica version con un archivo por plataforma (bins: nombre →
// contenido) y checksums.txt firmado con key.
func newRelease(t testing.TB, version string, key ed25519.PrivateKey, platforms map[string]map[string][]byte) *fakeRelease {
	t.Helper()
	r := &fakeRelease{Version: version, Files: map[string][]byte{}}
	for platform, bins := range platforms {
		goos, goarch, _ := strings.Cut(platform, "/")
		name := ArchiveName(version, goos, goarch)
		if goos == "windows" {
			r.Files[name] = zipOf(t, bins)
		} else {
			r.Files[name] = tarGzOf(t, bins)
		}
	}
	r.Files[ChecksumsFile] = checksumsOf(r.Files)
	r.Files[SignatureFile] = Sign(key, r.Files[ChecksumsFile])
	return r
}

// Resign recalcula checksums.txt y su firma tras cambiar Files.
func (r *fakeRelease) Resign(key ed25519.PrivateKey) {
	delete(r.Files, ChecksumsFile)
	delete(r.Files, SignatureFile)
	r.Files[ChecksumsFile] = checksumsOf(r.Files)
	r.Files[SignatureFile] = Sign(key, r.Files[ChecksumsFile])
}

func (r *fakeRelease) Serve(t testing.TB) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/v1/cli/versions" {
			_ = json.NewEncoder(w).Encode(Versions{Latest: r.Version, Min: "0.0.1"})
			return
		}
		name, ok := strings.CutPrefix(req.URL.Path, "/downloads/"+normalize(r.Version)+"/")
		if b, found := r.Files[name]; ok && found {
			_, _ = w.Write(b)
			return
		}
		http.NotFound(w, req)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func checksumsOf(files map[string][]byte) []byte {
	names := make([]string, 0, len(files))
	for n := range files {
		names = append(names, n)
	}
	sort.Strings(names)
	var b bytes.Buffer
	for _, n := range names {
		s := sha256.Sum256(files[n])
		fmt.Fprintf(&b, "%s  %s\n", hex.EncodeToString(s[:]), n)
	}
	return b.Bytes()
}

func tarGzOf(t testing.TB, bins map[string][]byte) []byte {
	t.Helper()
	var b bytes.Buffer
	gz := gzip.NewWriter(&b)
	tw := tar.NewWriter(gz)
	for _, n := range []string{"README.md"} { // como GoReleaser: más ficheros
		must(t, tw.WriteHeader(&tar.Header{Name: n, Mode: 0o644, Size: 2, Typeflag: tar.TypeReg}))
		_, err := tw.Write([]byte("hi"))
		must(t, err)
	}
	for n, c := range bins {
		must(t, tw.WriteHeader(&tar.Header{Name: n, Mode: 0o755, Size: int64(len(c)), Typeflag: tar.TypeReg}))
		_, err := tw.Write(c)
		must(t, err)
	}
	must(t, tw.Close())
	must(t, gz.Close())
	return b.Bytes()
}

func zipOf(t testing.TB, bins map[string][]byte) []byte {
	t.Helper()
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	for n, c := range bins {
		w, err := zw.Create(n)
		must(t, err)
		_, err = w.Write(c)
		must(t, err)
	}
	must(t, zw.Close())
	return b.Bytes()
}

func must(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
