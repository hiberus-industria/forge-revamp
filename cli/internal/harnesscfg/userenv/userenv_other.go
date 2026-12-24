//go:build !windows

// Package userenv son las variables de entorno del usuario de Windows
// (HKCU\Environment).
package userenv

import "github.com/hiberus-industria/forge/cli/internal/harnesscfg"

// New es nil: solo Windows tiene variables de usuario fuera del shell.
func New() harnesscfg.UserEnv { return nil }
