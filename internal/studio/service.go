package studio

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const BundleSchemaVersion = "diptera.v3.config/1"

// GPUHostRecord models a row in gpu_hosts.
type GPUHostRecord struct {
	ID               string    `json:"id"`
	Name             string    `json:"name"`
	BaseURL          string    `json:"baseUrl"`
	ConcurrencyLimit int       `json:"concurrencyLimit"`
	IsActive         bool      `json:"isActive"`
	IsDefault        bool      `json:"isDefault"`
	AutoFailover     bool      `json:"autoFailover"`
	FallbackGPUID    string    `json:"fallbackGpuId,omitempty"`
	UpdatedAt        time.Time `json:"updatedAt,omitempty"`
}

// AIPresetRecord models a row in ai_presets.
type AIPresetRecord struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	GPUHostID   string         `json:"gpuHostId"`
	Description string         `json:"description,omitempty"`
	Stages      map[string]any `json:"stages"`
	IsDefault   bool           `json:"isDefault"`
	UpdatedAt   time.Time      `json:"updatedAt,omitempty"`
}

// WorkspaceProfileRecord models a row in workspace_profiles.
type WorkspaceProfileRecord struct {
	Workspace         string           `json:"workspace"`
	DisplayName       string           `json:"displayName"`
	CaseIDMode        string           `json:"caseIdMode"`
	HasRepeating      bool             `json:"hasRepeating"`
	HeaderTemplateKey string           `json:"headerTemplateKey"`
	Tenants           []map[string]any `json:"tenants"`
	DeliveryDefaults  map[string]bool  `json:"deliveryDefaults"`
	SheetConfig       map[string]any   `json:"sheetConfig"`
	UpdatedAt         time.Time        `json:"updatedAt,omitempty"`
}

// PromptTemplateRecord models an editable prompt/template in prompt_templates.
type PromptTemplateRecord struct {
	Key            string    `json:"key"`
	Title          string    `json:"title"`
	Category       string    `json:"category"`
	CurrentVersion int       `json:"currentVersion"`
	Content        string    `json:"content"`
	Variables      []string  `json:"variables"`
	UpdatedBy      string    `json:"updatedBy,omitempty"`
	UpdatedAt      time.Time `json:"updatedAt,omitempty"`
}

// PromptVersionRecord models a historical immutable snapshot in prompt_template_versions.
type PromptVersionRecord struct {
	ID          int64     `json:"id"`
	TemplateKey string    `json:"templateKey"`
	VersionNum  int       `json:"versionNum"`
	Content     string    `json:"content"`
	ChangeNote  string    `json:"changeNote,omitempty"`
	UpdatedBy   string    `json:"updatedBy,omitempty"`
	CreatedAt   time.Time `json:"createdAt"`
}

// DeliveryChannelConfig defines order & toggle state for one delivery channel.
type DeliveryChannelConfig struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Enabled bool   `json:"enabled"`
	Order   int    `json:"order"`
}

// ConfigBundle represents a portable, secret-free configuration export/import payload.
type ConfigBundle struct {
	SchemaVersion     string                   `json:"schemaVersion"`
	ExportedAt        time.Time                `json:"exportedAt"`
	GPUHosts          []GPUHostRecord          `json:"gpuHosts"`
	AIPresets         []AIPresetRecord         `json:"aiPresets"`
	WorkspaceProfiles []WorkspaceProfileRecord `json:"workspaceProfiles"`
	PipelineConfigs   map[string]any           `json:"pipelineConfigs"`
	PromptTemplates   []PromptTemplateRecord   `json:"promptTemplates"`
}

// Overview aggregates read-only Studio state for frontend hydration.
type Overview struct {
	GPUHosts          []GPUHostRecord          `json:"gpuHosts"`
	AIPresets         []AIPresetRecord         `json:"aiPresets"`
	WorkspaceProfiles []WorkspaceProfileRecord `json:"workspaceProfiles"`
	PipelineConfigs   map[string]any           `json:"pipelineConfigs"`
	PromptTemplates   []PromptTemplateRecord   `json:"promptTemplates"`
}

// Service manages Pipeline Studio CRUD, prompt version history/rollback, and config export/import.
type Service struct {
	pool *pgxpool.Pool
}

// NewService constructs a Studio Service backed by PostgreSQL.
func NewService(pool *pgxpool.Pool) *Service {
	return &Service{pool: pool}
}

// Overview returns all Studio configuration entities in one call.
func (s *Service) Overview(ctx context.Context) (Overview, error) {
	gpus, err := s.ListGPUHosts(ctx)
	if err != nil {
		return Overview{}, err
	}
	presets, err := s.ListPresets(ctx)
	if err != nil {
		return Overview{}, err
	}
	workspaces, err := s.ListWorkspaces(ctx)
	if err != nil {
		return Overview{}, err
	}
	cfgs, err := s.ListPipelineConfigs(ctx)
	if err != nil {
		return Overview{}, err
	}
	prompts, err := s.ListPrompts(ctx)
	if err != nil {
		return Overview{}, err
	}
	return Overview{
		GPUHosts:          gpus,
		AIPresets:         presets,
		WorkspaceProfiles: workspaces,
		PipelineConfigs:   cfgs,
		PromptTemplates:   prompts,
	}, nil
}

// ListGPUHosts returns all configured Ollama GPU hosts.
func (s *Service) ListGPUHosts(ctx context.Context) ([]GPUHostRecord, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, name, base_url, concurrency_limit, is_active, is_default, auto_failover, COALESCE(fallback_gpu_id,''), updated_at
		FROM gpu_hosts ORDER BY is_default DESC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []GPUHostRecord{}
	for rows.Next() {
		var g GPUHostRecord
		if err := rows.Scan(&g.ID, &g.Name, &g.BaseURL, &g.ConcurrencyLimit, &g.IsActive, &g.IsDefault, &g.AutoFailover, &g.FallbackGPUID, &g.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// UpsertGPUHost validates and saves a GPU host record, ensuring at most one default host.
func (s *Service) UpsertGPUHost(ctx context.Context, g GPUHostRecord) (GPUHostRecord, error) {
	g.ID = strings.ToLower(strings.TrimSpace(g.ID))
	g.Name = strings.TrimSpace(g.Name)
	g.BaseURL = strings.TrimRight(strings.TrimSpace(g.BaseURL), "/")
	if g.ID == "" || g.Name == "" {
		return g, &auth.APIError{Status: 400, Message: "ID dan nama GPU host wajib diisi"}
	}
	u, err := url.Parse(g.BaseURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return g, &auth.APIError{Status: 400, Message: "baseUrl GPU harus URL http:// atau https:// valid"}
	}
	if g.ConcurrencyLimit < 1 {
		g.ConcurrencyLimit = 1
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return g, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if g.IsDefault {
		if _, err := tx.Exec(ctx, `UPDATE gpu_hosts SET is_default = FALSE WHERE id <> $1`, g.ID); err != nil {
			return g, err
		}
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO gpu_hosts (id, name, base_url, concurrency_limit, is_active, is_default, auto_failover, fallback_gpu_id, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, NULLIF($8,''), NOW())
		ON CONFLICT (id) DO UPDATE SET
			name = EXCLUDED.name,
			base_url = EXCLUDED.base_url,
			concurrency_limit = EXCLUDED.concurrency_limit,
			is_active = EXCLUDED.is_active,
			is_default = EXCLUDED.is_default,
			auto_failover = EXCLUDED.auto_failover,
			fallback_gpu_id = EXCLUDED.fallback_gpu_id,
			updated_at = NOW()`,
		g.ID, g.Name, g.BaseURL, g.ConcurrencyLimit, g.IsActive, g.IsDefault, g.AutoFailover, strings.TrimSpace(g.FallbackGPUID),
	); err != nil {
		return g, err
	}
	if err := tx.Commit(ctx); err != nil {
		return g, err
	}
	list, err := s.ListGPUHosts(ctx)
	if err == nil {
		for _, item := range list {
			if item.ID == g.ID {
				return item, nil
			}
		}
	}
	return g, nil
}

// DeleteGPUHost removes a GPU host if at least one active host remains and no AI preset references it.
func (s *Service) DeleteGPUHost(ctx context.Context, id string) error {
	cleanID := strings.ToLower(strings.TrimSpace(id))
	var activeOther int
	_ = s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM gpu_hosts WHERE is_active = TRUE AND id <> $1`, cleanID).Scan(&activeOther)
	if activeOther < 1 {
		return &auth.APIError{Status: 409, Message: "Minimal 1 GPU host aktif harus dipertahankan"}
	}
	var refCount int
	_ = s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM ai_presets WHERE gpu_host_id = $1`, cleanID).Scan(&refCount)
	if refCount > 0 {
		return &auth.APIError{Status: 409, Message: "GPU host masih digunakan oleh AI preset; pindahkan atau hapus preset terlebih dahulu"}
	}
	tag, err := s.pool.Exec(ctx, `DELETE FROM gpu_hosts WHERE id = $1`, cleanID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return &auth.APIError{Status: 404, Message: "GPU host tidak ditemukan"}
	}
	return nil
}

// ListPresets lists all 3-Stage AI presets.
func (s *Service) ListPresets(ctx context.Context) ([]AIPresetRecord, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, name, gpu_host_id, COALESCE(description,''), stages_json, is_default, updated_at
		FROM ai_presets ORDER BY is_default DESC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []AIPresetRecord{}
	for rows.Next() {
		var p AIPresetRecord
		var raw []byte
		if err := rows.Scan(&p.ID, &p.Name, &p.GPUHostID, &p.Description, &raw, &p.IsDefault, &p.UpdatedAt); err != nil {
			return nil, err
		}
		p.Stages = map[string]any{}
		_ = json.Unmarshal(raw, &p.Stages)
		out = append(out, p)
	}
	return out, rows.Err()
}

// UpsertPreset validates and persists an AI preset configuration, scoping isDefault per gpuHostId.
func (s *Service) UpsertPreset(ctx context.Context, p AIPresetRecord) (AIPresetRecord, error) {
	p.ID = strings.ToLower(strings.TrimSpace(p.ID))
	p.Name = strings.TrimSpace(p.Name)
	p.GPUHostID = strings.ToLower(strings.TrimSpace(p.GPUHostID))
	if p.ID == "" || p.Name == "" || p.GPUHostID == "" || len(p.Stages) == 0 {
		return p, &auth.APIError{Status: 400, Message: "id, name, gpuHostId, dan stages preset wajib diisi"}
	}
	stagesBytes, err := json.Marshal(p.Stages)
	if err != nil {
		return p, err
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return p, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if p.IsDefault {
		if _, err := tx.Exec(ctx, `UPDATE ai_presets SET is_default = FALSE WHERE gpu_host_id = $1 AND id <> $2`, p.GPUHostID, p.ID); err != nil {
			return p, err
		}
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO ai_presets (id, name, gpu_host_id, description, stages_json, is_default, updated_at)
		VALUES ($1, $2, $3, NULLIF($4,''), $5::jsonb, $6, NOW())
		ON CONFLICT (id) DO UPDATE SET
			name = EXCLUDED.name,
			gpu_host_id = EXCLUDED.gpu_host_id,
			description = EXCLUDED.description,
			stages_json = EXCLUDED.stages_json,
			is_default = EXCLUDED.is_default,
			updated_at = NOW()`,
		p.ID, p.Name, p.GPUHostID, strings.TrimSpace(p.Description), string(stagesBytes), p.IsDefault,
	); err != nil {
		return p, err
	}
	if err := tx.Commit(ctx); err != nil {
		return p, err
	}
	return p, nil
}

// DeletePreset deletes an AI preset by ID.
func (s *Service) DeletePreset(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM ai_presets WHERE id = $1`, strings.ToLower(strings.TrimSpace(id)))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return &auth.APIError{Status: 404, Message: "AI preset tidak ditemukan"}
	}
	return nil
}

// ListWorkspaces retrieves all configured workspace profiles (asoc / soc).
func (s *Service) ListWorkspaces(ctx context.Context) ([]WorkspaceProfileRecord, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT workspace, display_name, case_id_mode, has_repeating, header_template_key,
		       tenants_json, delivery_defaults_json, sheet_config_json, updated_at
		FROM workspace_profiles ORDER BY workspace ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []WorkspaceProfileRecord{}
	for rows.Next() {
		var w WorkspaceProfileRecord
		var tenRaw, delRaw, shRaw []byte
		if err := rows.Scan(&w.Workspace, &w.DisplayName, &w.CaseIDMode, &w.HasRepeating, &w.HeaderTemplateKey, &tenRaw, &delRaw, &shRaw, &w.UpdatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(tenRaw, &w.Tenants)
		_ = json.Unmarshal(delRaw, &w.DeliveryDefaults)
		_ = json.Unmarshal(shRaw, &w.SheetConfig)
		out = append(out, w)
	}
	return out, rows.Err()
}

// UpdateWorkspace updates an existing workspace profile (`asoc` or `soc`).
func (s *Service) UpdateWorkspace(ctx context.Context, ws string, patch WorkspaceProfileRecord) (*WorkspaceProfileRecord, error) {
	key := strings.ToLower(strings.TrimSpace(ws))
	list, err := s.ListWorkspaces(ctx)
	if err != nil {
		return nil, err
	}
	var cur *WorkspaceProfileRecord
	for i := range list {
		if list[i].Workspace == key {
			cur = &list[i]
			break
		}
	}
	if cur == nil {
		return nil, &auth.APIError{Status: 404, Message: "Workspace profile tidak ditemukan"}
	}

	if strings.TrimSpace(patch.DisplayName) != "" {
		cur.DisplayName = strings.TrimSpace(patch.DisplayName)
	}
	if strings.TrimSpace(patch.CaseIDMode) != "" {
		cur.CaseIDMode = strings.TrimSpace(patch.CaseIDMode)
	}
	cur.HasRepeating = patch.HasRepeating
	if strings.TrimSpace(patch.HeaderTemplateKey) != "" {
		cur.HeaderTemplateKey = strings.TrimSpace(patch.HeaderTemplateKey)
	}
	if patch.Tenants != nil {
		cur.Tenants = patch.Tenants
	}
	if patch.DeliveryDefaults != nil {
		cur.DeliveryDefaults = patch.DeliveryDefaults
	}
	if patch.SheetConfig != nil {
		cur.SheetConfig = patch.SheetConfig
	}

	tenB, _ := json.Marshal(cur.Tenants)
	delB, _ := json.Marshal(cur.DeliveryDefaults)
	shB, _ := json.Marshal(cur.SheetConfig)
	if _, err := s.pool.Exec(ctx, `
		UPDATE workspace_profiles
		SET display_name = $1, case_id_mode = $2, has_repeating = $3, header_template_key = $4,
		    tenants_json = $5::jsonb, delivery_defaults_json = $6::jsonb, sheet_config_json = $7::jsonb, updated_at = NOW()
		WHERE workspace = $8`,
		cur.DisplayName, cur.CaseIDMode, cur.HasRepeating, cur.HeaderTemplateKey,
		string(tenB), string(delB), string(shB), key,
	); err != nil {
		return nil, err
	}
	return cur, nil
}

// ListPipelineConfigs returns all entries from pipeline_configs keyed by name.
func (s *Service) ListPipelineConfigs(ctx context.Context) (map[string]any, error) {
	rows, err := s.pool.Query(ctx, `SELECT key, value_json FROM pipeline_configs ORDER BY key ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[string]any{}
	for rows.Next() {
		var k string
		var raw []byte
		if err := rows.Scan(&k, &raw); err != nil {
			return nil, err
		}
		var val any
		_ = json.Unmarshal(raw, &val)
		out[k] = val
	}
	return out, rows.Err()
}

// PipelineStageConfig defines order & toggle state for one pipeline stage.
type PipelineStageConfig struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Enabled bool   `json:"enabled"`
	Order   int    `json:"order"`
}

// UpdatePipelineConfig validates and updates runtime, stages, delivery_channels, wazuh_config, or queue_failsafe config.
func (s *Service) UpdatePipelineConfig(ctx context.Context, key string, value any, actor string) (any, error) {
	k := strings.TrimSpace(key)
	switch k {
	case "runtime", "stages", "delivery_channels", "wazuh_config", "queue_failsafe":
	default:
		return nil, &auth.APIError{Status: 400, Message: "Kunci pipeline_configs harus runtime, stages, delivery_channels, wazuh_config, atau queue_failsafe"}
	}

	normalized := value
	switch k {
	case "delivery_channels":
		raw, _ := json.Marshal(value)
		var chs []DeliveryChannelConfig
		if err := json.Unmarshal(raw, &chs); err != nil {
			return nil, &auth.APIError{Status: 400, Message: "Format delivery_channels tidak valid"}
		}
		normalized = NormalizeDeliveryChannelsOrder(chs)
	case "stages":
		raw, _ := json.Marshal(value)
		var stgs []PipelineStageConfig
		if err := json.Unmarshal(raw, &stgs); err != nil {
			return nil, &auth.APIError{Status: 400, Message: "Format stages tidak valid"}
		}
		for i := range stgs {
			stgs[i].Order = i + 1
		}
		normalized = stgs
	}

	b, err := json.Marshal(normalized)
	if err != nil {
		return nil, err
	}
	_, err = s.pool.Exec(ctx, `
		INSERT INTO pipeline_configs (key, value_json, updated_by, updated_at)
		VALUES ($1, $2::jsonb, $3, NOW())
		ON CONFLICT (key) DO UPDATE SET
			value_json = EXCLUDED.value_json,
			updated_by = EXCLUDED.updated_by,
			updated_at = NOW()`,
		k, string(b), strings.TrimSpace(actor),
	)
	return normalized, err
}

// NormalizeDeliveryChannelsOrder sorts channels by requested Order and re-indexes sequentially starting at 1.
func NormalizeDeliveryChannelsOrder(chs []DeliveryChannelConfig) []DeliveryChannelConfig {
	out := make([]DeliveryChannelConfig, 0, len(chs))
	for _, c := range chs {
		if strings.TrimSpace(c.Key) == "" {
			continue
		}
		out = append(out, c)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Order < out[j].Order
	})
	for i := range out {
		out[i].Order = i + 1
	}
	return out
}

// ListPrompts lists all prompt and document templates.
func (s *Service) ListPrompts(ctx context.Context) ([]PromptTemplateRecord, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT key, title, category, current_version, content, variables_json, COALESCE(updated_by,''), updated_at
		FROM prompt_templates ORDER BY category ASC, key ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []PromptTemplateRecord{}
	for rows.Next() {
		var p PromptTemplateRecord
		var varRaw []byte
		if err := rows.Scan(&p.Key, &p.Title, &p.Category, &p.CurrentVersion, &p.Content, &varRaw, &p.UpdatedBy, &p.UpdatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(varRaw, &p.Variables)
		out = append(out, p)
	}
	return out, rows.Err()
}

// UpdatePrompt updates a prompt template atomically and appends an immutable version snapshot.
func (s *Service) UpdatePrompt(ctx context.Context, key, content, changeNote, actor string) (*PromptTemplateRecord, string, error) {
	k := strings.TrimSpace(key)
	if strings.TrimSpace(content) == "" {
		return nil, "", &auth.APIError{Status: 400, Message: "Konten prompt tidak boleh kosong"}
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var cur PromptTemplateRecord
	var varRaw []byte
	err = tx.QueryRow(ctx, `
		SELECT key, title, category, current_version, content, variables_json
		FROM prompt_templates WHERE key = $1 FOR UPDATE`, k).Scan(
		&cur.Key, &cur.Title, &cur.Category, &cur.CurrentVersion, &cur.Content, &varRaw,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, "", &auth.APIError{Status: 404, Message: "Prompt template tidak ditemukan"}
		}
		return nil, "", err
	}
	_ = json.Unmarshal(varRaw, &cur.Variables)

	beforeContent := cur.Content
	nextVer := cur.CurrentVersion + 1
	if strings.TrimSpace(changeNote) == "" {
		changeNote = fmt.Sprintf("Pembaruan versi %d", nextVer)
	}

	var updatedAt time.Time
	if err := tx.QueryRow(ctx, `
		UPDATE prompt_templates
		SET content = $1, current_version = $2, updated_by = $3, updated_at = NOW()
		WHERE key = $4
		RETURNING updated_at`, content, nextVer, strings.TrimSpace(actor), k).Scan(&updatedAt); err != nil {
		return nil, "", err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO prompt_template_versions (template_key, version_num, content, change_note, updated_by)
		VALUES ($1, $2, $3, $4, $5)`, k, nextVer, content, strings.TrimSpace(changeNote), strings.TrimSpace(actor)); err != nil {
		return nil, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, "", err
	}

	cur.CurrentVersion = nextVer
	cur.Content = content
	cur.UpdatedBy = strings.TrimSpace(actor)
	cur.UpdatedAt = updatedAt
	return &cur, beforeContent, nil
}

// ListPromptVersions returns version history for key newest-first.
func (s *Service) ListPromptVersions(ctx context.Context, key string) ([]PromptVersionRecord, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, template_key, version_num, content, COALESCE(change_note,''), COALESCE(updated_by,''), created_at
		FROM prompt_template_versions
		WHERE template_key = $1
		ORDER BY version_num DESC`, strings.TrimSpace(key))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []PromptVersionRecord{}
	for rows.Next() {
		var v PromptVersionRecord
		if err := rows.Scan(&v.ID, &v.TemplateKey, &v.VersionNum, &v.Content, &v.ChangeNote, &v.UpdatedBy, &v.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// RollbackPrompt restores a historical version's content as a new incremented version snapshot.
func (s *Service) RollbackPrompt(ctx context.Context, key string, targetVersion int, reason, actor string) (*PromptTemplateRecord, int, error) {
	if targetVersion <= 0 {
		return nil, 0, &auth.APIError{Status: 400, Message: "versionNum target harus > 0"}
	}
	var targetContent string
	err := s.pool.QueryRow(ctx, `
		SELECT content FROM prompt_template_versions WHERE template_key = $1 AND version_num = $2`,
		strings.TrimSpace(key), targetVersion).Scan(&targetContent)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, 0, &auth.APIError{Status: 404, Message: "Versi target tidak ditemukan"}
		}
		return nil, 0, err
	}

	note := fmt.Sprintf("Rollback ke v%d", targetVersion)
	if strings.TrimSpace(reason) != "" {
		note += ": " + strings.TrimSpace(reason)
	}
	updated, _, err := s.UpdatePrompt(ctx, key, targetContent, note, actor)
	return updated, targetVersion, err
}

// ResetPromptToDefault restores the canonical default n8n ACAD CSIRT template (or version 1 fallback) as a new version snapshot.
func (s *Service) ResetPromptToDefault(ctx context.Context, key, actor string) (*PromptTemplateRecord, error) {
	k := strings.TrimSpace(key)
	if defContent, ok := db.DefaultPromptTemplateMap()[k]; ok && strings.TrimSpace(defContent) != "" {
		updated, _, err := s.UpdatePrompt(ctx, k, defContent, "Reset ke template default resmi n8n ACAD CSIRT", actor)
		return updated, err
	}
	updated, _, err := s.RollbackPrompt(ctx, k, 1, "Reset ke template default awal", actor)
	return updated, err
}

// ExportBundle exports all non-secret Studio configuration into a portable JSON bundle.
func (s *Service) ExportBundle(ctx context.Context) (ConfigBundle, error) {
	ov, err := s.Overview(ctx)
	if err != nil {
		return ConfigBundle{}, err
	}
	return ConfigBundle{
		SchemaVersion:     BundleSchemaVersion,
		ExportedAt:        time.Now().UTC(),
		GPUHosts:          ov.GPUHosts,
		AIPresets:         ov.AIPresets,
		WorkspaceProfiles: ov.WorkspaceProfiles,
		PipelineConfigs:   ov.PipelineConfigs,
		PromptTemplates:   ov.PromptTemplates,
	}, nil
}

// ValidateBundle validates structural integrity of an imported ConfigBundle.
func ValidateBundle(b ConfigBundle) error {
	if strings.TrimSpace(b.SchemaVersion) != BundleSchemaVersion {
		return &auth.APIError{Status: 400, Message: "schemaVersion harus " + BundleSchemaVersion}
	}
	if len(b.GPUHosts) == 0 && len(b.AIPresets) == 0 && len(b.WorkspaceProfiles) == 0 && len(b.PipelineConfigs) == 0 && len(b.PromptTemplates) == 0 {
		return &auth.APIError{Status: 400, Message: "Bundle konfigurasi kosong"}
	}
	for _, g := range b.GPUHosts {
		if strings.TrimSpace(g.ID) == "" || strings.TrimSpace(g.BaseURL) == "" {
			return &auth.APIError{Status: 400, Message: "GPU host pada bundle harus memiliki id dan baseUrl"}
		}
	}
	return nil
}

// ImportBundle atomically restores GPUs, presets, workspaces, pipeline configs, and prompts from a bundle.
func (s *Service) ImportBundle(ctx context.Context, b ConfigBundle, actor string) (map[string]int, error) {
	if err := ValidateBundle(b); err != nil {
		return nil, err
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	counts := map[string]int{}

	for _, g := range b.GPUHosts {
		limit := g.ConcurrencyLimit
		if limit < 1 {
			limit = 1
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO gpu_hosts (id, name, base_url, concurrency_limit, is_active, is_default, auto_failover, fallback_gpu_id, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, NULLIF($8,''), NOW())
			ON CONFLICT (id) DO UPDATE SET
				name = EXCLUDED.name, base_url = EXCLUDED.base_url, concurrency_limit = EXCLUDED.concurrency_limit,
				is_active = EXCLUDED.is_active, is_default = EXCLUDED.is_default, auto_failover = EXCLUDED.auto_failover,
				fallback_gpu_id = EXCLUDED.fallback_gpu_id, updated_at = NOW()`,
			strings.ToLower(strings.TrimSpace(g.ID)), g.Name, strings.TrimRight(g.BaseURL, "/"), limit,
			g.IsActive, g.IsDefault, g.AutoFailover, g.FallbackGPUID); err != nil {
			return nil, err
		}
		counts["gpuHosts"]++
	}

	for _, p := range b.AIPresets {
		sb, _ := json.Marshal(p.Stages)
		if _, err := tx.Exec(ctx, `
			INSERT INTO ai_presets (id, name, gpu_host_id, description, stages_json, is_default, updated_at)
			VALUES ($1, $2, $3, NULLIF($4,''), $5::jsonb, $6, NOW())
			ON CONFLICT (id) DO UPDATE SET
				name = EXCLUDED.name, gpu_host_id = EXCLUDED.gpu_host_id, description = EXCLUDED.description,
				stages_json = EXCLUDED.stages_json, is_default = EXCLUDED.is_default, updated_at = NOW()`,
			strings.ToLower(strings.TrimSpace(p.ID)), p.Name, strings.ToLower(strings.TrimSpace(p.GPUHostID)), p.Description, string(sb), p.IsDefault); err != nil {
			return nil, err
		}
		counts["aiPresets"]++
	}

	for _, w := range b.WorkspaceProfiles {
		tenB, _ := json.Marshal(w.Tenants)
		delB, _ := json.Marshal(w.DeliveryDefaults)
		shB, _ := json.Marshal(w.SheetConfig)
		if _, err := tx.Exec(ctx, `
			INSERT INTO workspace_profiles (workspace, display_name, case_id_mode, has_repeating, header_template_key, tenants_json, delivery_defaults_json, sheet_config_json, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, NOW())
			ON CONFLICT (workspace) DO UPDATE SET
				display_name = EXCLUDED.display_name, case_id_mode = EXCLUDED.case_id_mode, has_repeating = EXCLUDED.has_repeating,
				header_template_key = EXCLUDED.header_template_key, tenants_json = EXCLUDED.tenants_json,
				delivery_defaults_json = EXCLUDED.delivery_defaults_json, sheet_config_json = EXCLUDED.sheet_config_json, updated_at = NOW()`,
			w.Workspace, w.DisplayName, w.CaseIDMode, w.HasRepeating, w.HeaderTemplateKey, string(tenB), string(delB), string(shB)); err != nil {
			return nil, err
		}
		counts["workspaceProfiles"]++
	}

	for k, val := range b.PipelineConfigs {
		vb, _ := json.Marshal(val)
		if _, err := tx.Exec(ctx, `
			INSERT INTO pipeline_configs (key, value_json, updated_by, updated_at)
			VALUES ($1, $2::jsonb, $3, NOW())
			ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
			k, string(vb), actor); err != nil {
			return nil, err
		}
		counts["pipelineConfigs"]++
	}

	for _, pt := range b.PromptTemplates {
		var curVer int
		var curContent string
		err := tx.QueryRow(ctx, `SELECT current_version, content FROM prompt_templates WHERE key = $1 FOR UPDATE`, pt.Key).Scan(&curVer, &curContent)
		if errors.Is(err, pgx.ErrNoRows) {
			vb, _ := json.Marshal(pt.Variables)
			if _, err := tx.Exec(ctx, `
				INSERT INTO prompt_templates (key, title, category, current_version, content, variables_json, updated_by)
				VALUES ($1, $2, $3, 1, $4, $5::jsonb, $6)`,
				pt.Key, pt.Title, pt.Category, pt.Content, string(vb), actor); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO prompt_template_versions (template_key, version_num, content, change_note, updated_by)
				VALUES ($1, 1, $2, 'Imported from ConfigBundle', $3)
				ON CONFLICT (template_key, version_num) DO NOTHING`, pt.Key, pt.Content, actor); err != nil {
				return nil, err
			}
		} else if err != nil {
			return nil, err
		} else if curContent != pt.Content {
			nextVer := curVer + 1
			if _, err := tx.Exec(ctx, `
				UPDATE prompt_templates SET content = $1, current_version = $2, updated_by = $3, updated_at = NOW() WHERE key = $4`,
				pt.Content, nextVer, actor, pt.Key); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO prompt_template_versions (template_key, version_num, content, change_note, updated_by)
				VALUES ($1, $2, $3, 'Imported from ConfigBundle', $4)`,
				pt.Key, nextVer, pt.Content, actor); err != nil {
				return nil, err
			}
		}
		counts["promptTemplates"]++
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return counts, nil
}
