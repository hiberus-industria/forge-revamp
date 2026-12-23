// Package device es el dispositivo registrado en este centro Forge, guardado en
// settings de state.db: su id (D123), el email de su dueño y el servidor en el
// que está dado de alta (D217). Lo escribe forge login.
package device

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/hiberus-industria/forge/cli/internal/statedb"
)

const (
	idKey     = "device_id"
	ownerKey  = "device_owner_email"
	serverKey = "device_server"
)

// ErrNotRegistered indica que el equipo aún no tiene dispositivo.
var ErrNotRegistered = errors.New("device is not registered: run forge login")

// Registration es el dispositivo registrado. Owner y Server están vacíos si lo
// registró un CLI que no los guardaba.
type Registration struct {
	ID     string
	Owner  string
	Server string
}

// ID lee el deviceId vigente. Se lee cada vez que se usa: forge login puede
// cambiarlo con el daemon en marcha.
func ID(ctx context.Context, db *sql.DB) (string, error) {
	id, err := statedb.Get(ctx, db, idKey)
	if errors.Is(err, statedb.ErrNotFound) {
		return "", ErrNotRegistered
	}
	return id, err
}

// Load lee el registro; lo que falta queda vacío.
func Load(ctx context.Context, db *sql.DB) (Registration, error) {
	var r Registration
	for key, dst := range map[string]*string{idKey: &r.ID, ownerKey: &r.Owner, serverKey: &r.Server} {
		v, err := statedb.Get(ctx, db, key)
		if err != nil && !errors.Is(err, statedb.ErrNotFound) {
			return Registration{}, err
		}
		*dst = v
	}
	return r, nil
}

// Save guarda el registro entero de una vez.
func Save(ctx context.Context, db *sql.DB, r Registration) error {
	_, err := db.ExecContext(ctx,
		`INSERT INTO settings (key, value) VALUES (?, ?), (?, ?), (?, ?)
		 ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
		idKey, r.ID, ownerKey, r.Owner, serverKey, r.Server)
	if err != nil {
		return fmt.Errorf("save device registration: %w", err)
	}
	return nil
}
