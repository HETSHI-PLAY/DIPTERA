export type WorkspaceId = 'asoc' | 'soc';
export type ColorSchemeMode = 'dark' | 'light' | 'system';

export type ViewId =
  | 'queue'
  | 'history'
  | 'approvals'
  | 'triage'
  | 'triage-24h'
  | 'live-feed'
  | 'triage-history'
  | 'triage-exclusions'
  | 'triage-stats'
  | 'triage-inspector'
  | 'settings';

export type AsocMode = 'reporting' | 'repeating';

export interface RepeatOptions {
  createIrisCase: boolean;
  updateIrisSummary: boolean;
  requireApproval: boolean;
  sendEmailPdf: boolean;
  uploadGdoc: boolean;
  appendSheet: boolean;
  returnMarkdown: boolean;
}

export interface WorkspaceFieldDef {
  key: string;
  label: string;
  type: 'text' | 'select' | 'textarea';
  placeholder?: string;
  required?: boolean;
  json?: boolean;
  options?: string[];
  role: 'ticket' | 'tenant' | 'caseId' | 'alert' | string;
}

export interface WorkspaceSettings {
  baseUrl: string;
  formPath: string;
  irisBaseUrl: string;
  caseIdMode: 'auto_iris' | 'manual';
  submitMode: 'sequential' | 'parallel';
  timeoutMin: number;
  autoNumber: boolean;
  autoCollapse: boolean;
  autoResume: boolean;
  rewriteHost: boolean;
  desktopNotify: boolean;
  fields: WorkspaceFieldDef[];
}

export interface WorkspaceCounters {
  lastIrisCaseId?: string | null;
  ticketsByTenant?: Record<string, string>;
  tenants?: string[];
  updatedAt?: string | null;
}

export interface CardResult {
  found: boolean;
  noOutput?: boolean;
  caseId?: string | null;
  caseName?: string | null;
  severity?: string | null;
  classification?: string | null;
  markdown?: string | null;
  awaitingApproval?: boolean;
  fromCallback?: boolean;
  pageText?: string;
}

export interface QueueCard {
  id: string;
  workspace: WorkspaceId;
  mode: AsocMode;
  repeatOptions: RepeatOptions;
  values: Record<string, string>;
  ticketAuto: boolean;
  ticketFor: string | null;
  caseIdAuto: boolean;
  forceManualCaseId?: boolean;
  status: 'idle' | 'running' | 'done' | 'error';
  busy: boolean;
  collapsed: boolean;
  nsStatus: string | null;
  waitingUrl: string | null;
  execId: string | null;
  historyId: string | null;
  irisCaseId: string | null;
  resumed: boolean;
  startedAt: number | null;
  elapsedMs: number | null;
  result: CardResult | null;
  errorMsg: string | null;
  errorHint: string | null;
  errorDetail: string | null;
}

export interface AuthUser {
  id: string;
  username: string;
  displayName?: string;
  role: 'admin' | 'analyst';
  isActive?: boolean;
  active?: boolean;
  createdAt?: string;
}

export interface HistoryRecord {
  id: string;
  workspace: WorkspaceId;
  mode?: string;
  tenant?: string | null;
  ticketNumber?: string | null;
  irisCaseId?: string | null;
  caseName?: string | null;
  severity?: string | null;
  classification?: string | null;
  status: string;
  markdown?: string | null;
  errorMsg?: string | null;
  execId?: string | null;
  createdByName?: string | null;
  createdByUserId?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ApprovalItem {
  id: string;
  workspace?: WorkspaceId;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'revised';
  caseName?: string | null;
  irisCaseId?: string | null;
  ticketNumber?: string | null;
  tenant?: string | null;
  severity?: string | null;
  classification?: string | null;
  markdown?: string | null;
  reason?: string | null;
  createdByUserId?: string | null;
  createdByUsername?: string | null;
  createdByName?: string | null;
  decidedByUserId?: string | null;
  decidedByUsername?: string | null;
  decidedBy?: string | null;
  createdAt?: string;
  deadlineAt?: string | null;
  expiresAt?: string | null;
  decidedAt?: string | null;
  resumeUrl?: string | null;
  resumeMethod?: string | null;
  resumeHttpStatus?: number | null;
  resumeResponse?: string | null;
  lastError?: string | null;
  requestPayload?: unknown;
}

export interface ApprovalCreatorOption {
  key: string;
  userId?: string | null;
  username?: string | null;
  name: string;
  pendingCount: number;
  totalCount: number;
}

export interface RejectionItem {
  id: string;
  workspace?: WorkspaceId;
  caseName?: string | null;
  irisCaseId?: string | null;
  tenant?: string | null;
  reason?: string | null;
  decidedBy?: string | null;
  createdAt?: string;
  canResume?: boolean;
}

export interface TriageSubAlert {
  alert_id: string;
  timestamp?: string | null;
  rule_id?: string;
  rule_level?: number;
  rule_description?: string;
  src_ip?: string;
  agent_name?: string;
  raw_wazuh_alert?: Record<string, any>;
}

export interface TriageGroup {
  group_id: string;
  group_key?: string;
  tenant_mapped?: string;
  verdict: 'TRUE_POSITIVE' | 'NEEDS_REVIEW' | 'FALSE_POSITIVE' | string;
  ai_score?: number;
  ai_severity?: string;
  ai_reasoning?: string;
  incident_title?: string;
  alert_count?: number;
  unanalyzed?: boolean;
  unanalyzed_reason?: string;
  source_ips?: string[];
  rule_ids?: string[];
  agents?: Array<{ id?: string; name?: string }>;
  first_seen?: string;
  last_seen?: string;
  alerts?: TriageSubAlert[];
}

export interface WorkerStatus {
  enabled?: boolean;
  workerEnabled?: boolean;
  aiEnabled?: boolean;
  running?: boolean;
  phase?: string;
  phaseMessage?: string;
  aiActive?: boolean;
  activeTenant?: string;
  fetchedCount?: number;
  excludedCount?: number;
  analyzedCount?: number;
  processedChunks?: number;
  totalChunks?: number;
  lastBatchCount?: number;
  lastExcludedCount?: number;
  lastAnalyzedCount?: number;
  lastDurationMs?: number;
  lastSuccessAt?: string | null;
  lastError?: string | null;
  aiModel?: string | null;
  wazuhConfigured?: boolean;
  ollamaConfigured?: boolean;
  workerPausedAt?: string | null;
}

export interface TriageSnapshot {
  groups: TriageGroup[];
  counts?: {
    TRUE_POSITIVE?: number;
    NEEDS_REVIEW?: number;
    FALSE_POSITIVE?: number;
    total?: number;
  };
  tenants?: string[];
  workerEnabled?: boolean;
  aiEnabled?: boolean;
  workerPausedAt?: string | null;
  watermarkTimestamp?: string | null;
  unanalyzedCount?: number;
  unanalyzedReasons?: Array<{ reason: string; count: number }>;
  exclusionRulesCount?: number;
  historyCount?: number;
  workerStatus?: WorkerStatus;
  running?: boolean;
  phase?: string;
  phaseMessage?: string;
  fetchedCount?: number;
  excludedCount?: number;
  analyzedCount?: number;
  processedChunks?: number;
  totalChunks?: number;
  lastFetchedAt?: string | null;
  fromIso?: string | null;
  toIso?: string | null;
  lastError?: string | null;
}

export interface ExclusionRule {
  id?: string;
  enabled?: boolean;
  tenant?: string;
  target: string;
  mode: string;
  pattern: string;
  ruleIds?: string[];
  httpStatuses?: string[];
  srcIps?: string[];
  userAgent?: string;
  referer?: string;
  source?: string;
  note?: string;
  hitCount?: number;
  lastHitAt?: string | null;
}

export interface TriageConfig {
  workerEnabled?: boolean;
  aiEnabled?: boolean;
  wazuh?: {
    url?: string;
    indexPattern?: string;
    username?: string;
    hasPassword?: boolean;
    allowSelfSigned?: boolean;
    severityPreset?: string;
    minRuleLevel?: number;
    maxRuleLevel?: number;
    pollIntervalMin?: number;
    liveRefreshSec?: number;
    tenantMapping?: Record<string, string>;
  };
  ollama?: {
    baseUrl?: string;
    model?: string;
    numCtx?: number;
    numPredict?: number;
    temperature?: number;
    topP?: number;
    topK?: number;
    repeatPenalty?: number;
    microBatchSize?: number;
    timeoutSec?: number;
    keepAlive?: string;
    think?: boolean;
    useJsonSchema?: boolean;
    systemPrompt?: string;
  };
  exclusionRules?: ExclusionRule[];
}

export interface DipteraToastItem {
  id: string;
  type: 'info' | 'error' | 'success';
  title: string;
  body?: string;
}
