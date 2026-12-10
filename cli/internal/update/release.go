package update

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"strings"
)

// Errores esperados de la descarga.
var (
	// ErrSignature: checksums.txt sin firma válida de la clave de Forge (F117).
	ErrSignature = errors.New("release checksums are not signed by Forge")
	// ErrChecksum: el archivo descargado no coincide con su SHA-256.
	ErrChecksum = errors.New("release archive does not match its checksum")
	// ErrNoAsset: la versión no tiene archivo para este SO y arquitectura, o
	// al archivo le falta un binario.
	ErrNoAsset = errors.New("release has no build for this platform")
)

// Ficheros de una versión en /downloads/<versión>/ (los genera GoReleaser,
// P1.7).
const (
	ChecksumsFile = "checksums.txt"
	// SignatureFile es la firma ed25519 de checksums.txt en base64.
	SignatureFile = ChecksumsFile + ".sig"
)

// maxArchive limita la descarga de un archivo (los binarios ocupan ~30 MB).
const maxArchive = 200 << 20

// Versions es la respuesta de GET /v1/cli/versions.
type Versions struct {
	// Latest es la última versión publicada (la que instala forge update).
	Latest string `json:"latest"`
	// Min es la mínima que acepta el servidor (la misma que minCliVersion
	// del heartbeat).
	Min string `json:"min"`
}

// ArchiveName es el archivo de GoReleaser para una versión y plataforma:
// forge_<versión>_<os>_<arch>.tar.gz, .zip en Windows.
func ArchiveName(version, goos, goarch string) string {
	ext := ".tar.gz"
	if goos == "windows" {
		ext = ".zip"
	}
	return fmt.Sprintf("forge_%s_%s_%s%s", normalize(version), goos, goarch, ext)
}

// normalize quita la «v» inicial: el servidor puede publicar v0.4.0 o 0.4.0.
func normalize(v string) string { return strings.TrimPrefix(strings.TrimSpace(v), "v") }

// source descarga del servidor de Forge.
type source struct {
	base string
	http *http.Client
	key  ed25519.PublicKey
}

func (s source) get(ctx context.Context, p string, limit int64, w io.Writer) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.base+p, nil)
	if err != nil {
		return fmt.Errorf("build GET %s: %w", p, err)
	}
	res, err := s.http.Do(req)
	if err != nil {
		return fmt.Errorf("GET %s: %w", p, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode == http.StatusNotFound {
		return fmt.Errorf("GET %s: %w", p, ErrNoAsset)
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: status %d", p, res.StatusCode)
	}
	n, err := io.Copy(w, io.LimitReader(res.Body, limit+1))
	if err != nil {
		return fmt.Errorf("read GET %s: %w", p, err)
	}
	if n > limit {
		return fmt.Errorf("GET %s: response larger than %d bytes", p, limit)
	}
	return nil
}

func (s source) versions(ctx context.Context) (Versions, error) {
	var b bytes.Buffer
	if err := s.get(ctx, "/v1/cli/versions", 64<<10, &b); err != nil {
		return Versions{}, err
	}
	var v Versions
	if err := json.Unmarshal(b.Bytes(), &v); err != nil {
		return Versions{}, fmt.Errorf("decode GET /v1/cli/versions: %w", err)
	}
	if v.Latest == "" {
		return Versions{}, errors.New("GET /v1/cli/versions: no latest version")
	}
	return v, nil
}

// checksums descarga checksums.txt, comprueba su firma y devuelve el SHA-256
// de cada fichero.
func (s source) checksums(ctx context.Context, version string) (map[string]string, error) {
	dir := "/downloads/" + normalize(version) + "/"
	var sums, sig bytes.Buffer
	if err := s.get(ctx, dir+ChecksumsFile, 1<<20, &sums); err != nil {
		return nil, err
	}
	if err := s.get(ctx, dir+SignatureFile, 4<<10, &sig); err != nil {
		if errors.Is(err, ErrNoAsset) {
			return nil, fmt.Errorf("%s: %w", SignatureFile, ErrSignature)
		}
		return nil, err
	}
	if !Verify(s.key, sums.Bytes(), sig.Bytes()) {
		return nil, ErrSignature
	}
	out := map[string]string{}
	sc := bufio.NewScanner(&sums)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 {
			out[strings.TrimPrefix(f[1], "*")] = strings.ToLower(f[0])
		}
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("read %s: %w", ChecksumsFile, err)
	}
	return out, nil
}

// Verify comprueba la firma ed25519 (base64) de data. Sin clave, falla.
func Verify(key ed25519.PublicKey, data, sigB64 []byte) bool {
	if len(key) != ed25519.PublicKeySize {
		return false
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(sigB64)))
	if err != nil || len(sig) != ed25519.SignatureSize {
		return false
	}
	return ed25519.Verify(key, data, sig)
}

// Sign firma data (base64 + salto de línea, el formato de SignatureFile). Lo
// usa la release de P1.7 y los tests.
func Sign(key ed25519.PrivateKey, data []byte) []byte {
	return []byte(base64.StdEncoding.EncodeToString(ed25519.Sign(key, data)) + "\n")
}

// download guarda el archivo en f y comprueba su SHA-256.
func (s source) download(ctx context.Context, version, name, sum string, f *os.File) error {
	h := sha256.New()
	if err := s.get(ctx, "/downloads/"+normalize(version)+"/"+name, maxArchive, io.MultiWriter(f, h)); err != nil {
		return err
	}
	if hex.EncodeToString(h.Sum(nil)) != sum {
		return fmt.Errorf("%s: %w", name, ErrChecksum)
	}
	return nil
}

// extract copia del archivo (tar.gz o zip) los binarios de names (por nombre
// base, en cualquier carpeta) con open(name). Falta alguno → ErrNoAsset.
func extract(f *os.File, zipped bool, names []string, open func(name string) (io.WriteCloser, error)) error {
	want := map[string]bool{}
	for _, n := range names {
		want[n] = true
	}
	copyOne := func(name string, r io.Reader) error {
		w, err := open(name)
		if err != nil {
			return err
		}
		_, err = io.Copy(w, io.LimitReader(r, maxArchive))
		if cerr := w.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return fmt.Errorf("extract %s: %w", name, err)
		}
		delete(want, name)
		return nil
	}
	if zipped {
		info, err := f.Stat()
		if err != nil {
			return fmt.Errorf("stat archive: %w", err)
		}
		zr, err := zip.NewReader(f, info.Size())
		if err != nil {
			return fmt.Errorf("open zip: %w", err)
		}
		for _, zf := range zr.File {
			name := path.Base(zf.Name)
			if !want[name] || zf.FileInfo().IsDir() {
				continue
			}
			rc, err := zf.Open()
			if err != nil {
				return fmt.Errorf("open %s in zip: %w", zf.Name, err)
			}
			err = copyOne(name, rc)
			_ = rc.Close()
			if err != nil {
				return err
			}
		}
	} else {
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return fmt.Errorf("rewind archive: %w", err)
		}
		gz, err := gzip.NewReader(f)
		if err != nil {
			return fmt.Errorf("open tar.gz: %w", err)
		}
		tr := tar.NewReader(gz)
		for {
			hdr, err := tr.Next()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return fmt.Errorf("read tar.gz: %w", err)
			}
			name := path.Base(hdr.Name)
			if hdr.Typeflag != tar.TypeReg || !want[name] {
				continue
			}
			if err := copyOne(name, tr); err != nil {
				return err
			}
		}
	}
	for n := range want {
		return fmt.Errorf("%s not in archive: %w", n, ErrNoAsset)
	}
	return nil
}
