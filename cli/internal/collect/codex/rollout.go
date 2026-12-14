package codex

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/hiberus-industria/forge/cli/internal/collect"
	"github.com/klauspost/compress/zstd"
)

// Una pasada se limita a los bytes visibles al abrir el descriptor. Archivar el
// hilo durante la lectura no cambia ni el fichero ni el límite de esta pasada.
type rollout struct {
	file       *os.File
	size       int64
	modified   time.Time
	compressed bool
}

func openRollout(path string) (*rollout, error) {
	f, err := openShared(path)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("stat rollout: %w", err)
	}
	return &rollout{file: f, size: info.Size(), modified: info.ModTime(), compressed: strings.HasSuffix(path, ".zst")}, nil
}

func (r *rollout) close() { _ = r.file.Close() }

// Un offset de JSONL no es un offset Zstandard. Un archivo comprimido se
// verifica entero y se marca consumido solo al terminar la descompresión.
func (r *rollout) cursor(prev collect.FileCursor) (collect.FileCursor, error) {
	id, err := collect.OpenFileIdentity(r.file)
	if err != nil {
		return prev, err
	}
	if r.compressed {
		id = fmt.Sprintf("%s:zst:%d", id, r.modified.UnixNano())
	}
	if prev.ID != id || r.size < prev.Size || (r.compressed && prev.Size != r.size) {
		prev = collect.FileCursor{ID: id}
	}
	prev.Size = r.size
	return prev, nil
}

func (r *rollout) read(ctx context.Context, start int64, visit func([]byte) error) (int64, error) {
	if start == r.size {
		return start, nil
	}
	section := io.NewSectionReader(r.file, start, r.size-start)
	var input io.Reader = section
	if r.compressed {
		decoder, err := zstd.NewReader(section, zstd.WithDecoderConcurrency(1))
		if err != nil {
			return start, fmt.Errorf("open zstd rollout: %w", err)
		}
		defer decoder.Close()
		input = decoder
	}
	reader := bufio.NewReaderSize(input, 64*1024)
	offset := start
	for {
		if err := ctx.Err(); err != nil {
			return start, fmt.Errorf("read rollout: %w", err)
		}
		line, err := reader.ReadBytes('\n')
		if errors.Is(err, io.EOF) {
			if r.compressed && len(line) > 0 {
				return start, fmt.Errorf("partial compressed rollout: %w", io.ErrUnexpectedEOF)
			}
			break
		}
		if err != nil {
			return start, fmt.Errorf("read rollout: %w", err)
		}
		offset += int64(len(line))
		if err := visit(bytes.TrimRight(line, "\r\n")); err != nil {
			return start, err
		}
	}
	info, err := r.file.Stat()
	if err != nil {
		return start, fmt.Errorf("restat rollout: %w", err)
	}
	if info.Size() < r.size || (r.compressed && (info.Size() != r.size || !info.ModTime().Equal(r.modified))) {
		return start, fmt.Errorf("rollout changed during read: %w", io.ErrUnexpectedEOF)
	}
	if r.compressed {
		return r.size, nil
	}
	return offset, nil
}
