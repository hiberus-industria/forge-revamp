package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

// --- Contexto (05 § Contexto para statusline / toast) ---

// ChargeCode es una tarea Redmine tal como la enseña el CLI.
type ChargeCode struct {
	ID          string  `json:"id"`
	Number      *string `json:"number"`
	Name        string  `json:"name"`
	ProjectName string  `json:"projectName"`
	ClientName  string  `json:"clientName"`
}

// WorkItem es una issue de GitHub tal como la enseña el CLI.
type WorkItem struct {
	ID         string `json:"id"`
	Repository string `json:"repository"`
	Number     int    `json:"number"`
	Title      string `json:"title"`
}

// ContextTarget es dónde se imputaría ahora un uso en ese repo y rama.
type ContextTarget struct {
	// Status es resolved o unresolved.
	Status string `json:"status"`
	// Source es active_context o work_item (nulo sin tarea).
	Source         *string     `json:"source"`
	ChargeCode     *ChargeCode `json:"chargeCode"`
	WorkItem       *WorkItem   `json:"workItem"`
	WorkItemSource *string     `json:"workItemSource"`
}

// SubscriptionSpend es el gasto del mes en una suscripción.
type SubscriptionSpend struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	CostEUR string `json:"costEur"`
}

// MonthSpend es el gasto del mes por suscripción.
type MonthSpend struct {
	Period        string              `json:"period"`
	TotalEUR      string              `json:"totalEur"`
	Subscriptions []SubscriptionSpend `json:"subscriptions"`
}

// CloseCountdown es la cuenta atrás a la fecha objetivo de cierre (D100).
type CloseCountdown struct {
	Period   string `json:"period"`
	Target   string `json:"target"`
	DaysLeft *int   `json:"daysLeft"` // nil: pasó la fecha y el mes sigue abierto (D196)
}

// MeContext es la respuesta de GET /v1/me/context.
type MeContext struct {
	Today       string          `json:"today"`
	Target      ContextTarget   `json:"target"`
	TodayEUR    string          `json:"todayEur"`
	Month       MonthSpend      `json:"month"`
	Unconfirmed []string        `json:"unconfirmed"`
	Close       *CloseCountdown `json:"close"`
}

// ContextQuery es el repo y la rama por los que se pregunta; vacíos, solo
// cuenta el contexto activo.
type ContextQuery struct {
	Repo     string
	Branch   string
	DeviceID string
}

// Context lee el contexto de la persona para ese repo y rama.
func (c *Client) Context(ctx context.Context, q ContextQuery) (MeContext, error) {
	v := url.Values{}
	if q.Repo != "" {
		v.Set("repo", q.Repo)
	}
	if q.Branch != "" {
		v.Set("branch", q.Branch)
	}
	if q.DeviceID != "" {
		v.Set("deviceId", q.DeviceID)
	}
	path := "/v1/me/context"
	if len(v) > 0 {
		path += "?" + v.Encode()
	}
	var out MeContext
	err := c.do(ctx, http.MethodGet, path, nil, nil, &out)
	return out, err
}

// --- Contexto activo (forge use, D5, D157) ---

// AssignTarget es una tarea o una issue del selector (GET /v1/me/assign-targets).
type AssignTarget struct {
	// Kind es charge_code o work_item.
	Kind string `json:"kind"`
	ID   string `json:"id"`
	// Tarea (charge_code).
	Number      json.RawMessage `json:"number"`
	Name        string          `json:"name,omitempty"`
	ProjectName string          `json:"projectName,omitempty"`
	ClientName  string          `json:"clientName,omitempty"`
	// Issue (work_item).
	Repository string      `json:"repository,omitempty"`
	Title      string      `json:"title,omitempty"`
	ChargeCode *ChargeCode `json:"chargeCode,omitempty"`
}

// AssignTargets son los destinos posibles: recientes y asignados sin
// búsqueda; resultados con ella.
type AssignTargets struct {
	Recent   []AssignTarget `json:"recent"`
	Assigned []AssignTarget `json:"assigned"`
	Results  []AssignTarget `json:"results"`
}

// AssignTargets busca tareas e issues (q vacío: recientes y asignadas).
func (c *Client) AssignTargets(ctx context.Context, q string) (AssignTargets, error) {
	path := "/v1/me/assign-targets"
	if q != "" {
		path += "?" + url.Values{"q": {q}}.Encode()
	}
	var out AssignTargets
	err := c.do(ctx, http.MethodGet, path, nil, nil, &out)
	return out, err
}

// ActiveContext es lo que pide forge use: una tarea o una issue.
type ActiveContext struct {
	ChargeCodeID string
	WorkItemID   string
	// Until vacío: hasta el final del día en Madrid (D157).
	Until    time.Time
	DeviceID string
}

// SetActiveContext fija el contexto activo y devuelve hasta cuándo vale. 422
// si la tarea o la issue no valen (*HTTPError).
func (c *Client) SetActiveContext(ctx context.Context, a ActiveContext) (time.Time, error) {
	body := map[string]string{}
	if a.ChargeCodeID != "" {
		body["chargeCodeId"] = a.ChargeCodeID
	} else {
		body["workItemId"] = a.WorkItemID
	}
	if !a.Until.IsZero() {
		body["until"] = a.Until.UTC().Format(time.RFC3339)
	}
	if a.DeviceID != "" {
		body["deviceId"] = a.DeviceID
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return time.Time{}, fmt.Errorf("encode active context: %w", err)
	}
	var out struct {
		Until time.Time `json:"until"`
	}
	if err := c.do(ctx, http.MethodPost, "/v1/me/active-context", bytes.NewReader(raw), nil, &out); err != nil {
		return time.Time{}, err
	}
	return out.Until, nil
}

// ClearActiveContext quita el contexto activo (forge use --clear).
func (c *Client) ClearActiveContext(ctx context.Context) error {
	return c.do(ctx, http.MethodDelete, "/v1/me/active-context", nil, nil, nil)
}

// --- «Horas» (forge timesheet) ---

// TimesheetDaySummary es el estado de un día de la lista.
type TimesheetDaySummary struct {
	Day        string  `json:"day"`
	Status     string  `json:"status"`
	Uses       int     `json:"uses"`
	Unresolved int     `json:"unresolved"`
	Minutes    int     `json:"minutes"`
	WorkHours  float64 `json:"workHours"`
	Export     string  `json:"export"`
}

// TimesheetDays lee el estado de cada día del rango (AAAA-MM-DD).
func (c *Client) TimesheetDays(ctx context.Context, from, to string) ([]TimesheetDaySummary, error) {
	var out struct {
		Days []TimesheetDaySummary `json:"days"`
	}
	path := "/v1/me/timesheets?" + url.Values{"from": {from}, "to": {to}}.Encode()
	err := c.do(ctx, http.MethodGet, path, nil, nil, &out)
	return out.Days, err
}

// TimesheetLine es una línea por tarea del día.
type TimesheetLine struct {
	ChargeCode *ChargeCode `json:"chargeCode"`
	Minutes    int         `json:"minutes"`
	CostEUR    string      `json:"costEur"`
}

// TimesheetGroup es un grupo «Sin tarea» del día: por repo y rama o por carpeta.
type TimesheetGroup struct {
	Kind       string  `json:"kind"`
	Repository *string `json:"repository"`
	Branch     *string `json:"branch"`
	Path       *string `json:"path"`
	CostEUR    string  `json:"costEur"`
	Uses       int     `json:"uses"`
}

// TimesheetDay es el día de «Horas» (solo lo que enseña forge timesheet).
type TimesheetDay struct {
	Day        string          `json:"day"`
	Status     string          `json:"status"`
	Lines      []TimesheetLine `json:"lines"`
	Unassigned struct {
		Groups []TimesheetGroup `json:"groups"`
	} `json:"unassigned"`
}

// Timesheet lee un día de «Horas».
func (c *Client) Timesheet(ctx context.Context, day string) (TimesheetDay, error) {
	var out TimesheetDay
	err := c.do(ctx, http.MethodGet, "/v1/me/timesheets/"+url.PathEscape(day), nil, nil, &out)
	return out, err
}
