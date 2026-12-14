export class APIError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...((init?.headers as Record<string, string>) ?? {}),
  };
  if (init?.body && typeof init.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    const errObj = data as { error?: string; message?: string };
    throw new APIError(res.status, errObj.error || errObj.message || `HTTP ${res.status}`);
  }
  return data as T;
}

// ---------- Types ----------

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'analyst';
  isActive: boolean;
  hasAvatar: boolean;
  avatarUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export function avatarUrlForUser(u?: { id?: string; userId?: string; hasAvatar?: boolean; avatarUpdatedAt?: string; avatarUrl?: string }): string | undefined {
  if (!u || !u.hasAvatar) return undefined;
  if (u.avatarUrl) return u.avatarUrl;
  const uid = u.id || u.userId;
  if (!uid) return undefined;
  const ver = u.avatarUpdatedAt ? encodeURIComponent(u.avatarUpdatedAt) : '1';
  return `/api/auth/avatar?userId=${encodeURIComponent(uid)}&v=${ver}`;
}

export interface GpuHostSummary {
  id: string;
  name: string;
  baseUrl: string;
  concurrencyLimit: number;
  isActive?: boolean;
  isDefault: boolean;
  autoFailover: boolean;
  fallbackGpuId?: string;
  queueStat?: {
    gpuId: string;
    active: number;
    waiting: number;
    concurrencyLimit: number;
  };
}

export interface WorkspaceSummary {
  workspace: string;
  displayName: string;
  caseIdMode: string;
  hasRepeating: boolean;
  tenantCount: number;
}

export interface HealthzResponse {
  ok: boolean;
  service: string;
  db: string;
  sandboxMode: boolean;
}

export interface MetaResponse {
  version: string;
  sandboxMode: boolean;
  neuropetraBaseUrl: string;
  ipIntelUrl: string;
  gotenbergUrl: string;
  irisBaseUrl: string;
  socIrisBaseUrl?: string;
  gpuHosts: GpuHostSummary[];
  workspaces: WorkspaceSummary[];
}

export interface CounterSnapshot {
  workspace: string;
  lastIrisCaseId: string;
  ticketsByTenant: Record<string, string>;
  tenants: string[];
  updatedAt: string;
  updatedBy: string;
}

export interface QueueFailsafeState {
  haltOnFailure: boolean;
  halted: boolean;
  haltedAt?: string;
  haltedByRunId?: string;
  haltedTicket?: string;
  haltedTenant?: string;
  haltedReason?: string;
  pausedBy?: string;
}

export interface PipelineRunSummary {
  id: string;
  workspace: 'asoc' | 'soc';
  mode: 'reporting' | 'repeating';
  tenant: string;
  ticketNumber: string;
  irisCaseId: string;
  caseName?: string;
  classification?: string;
  severity?: string;
  gpuHostId: string;
  status: string;
  currentStep: string;
  isDryRun: boolean;
  errorSummary?: string;
  stageModelsSnapshot?: Record<string, unknown>;
  createdByUserId?: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueueItemOutcome {
  index: number;
  clientId?: string;
  status: 'queued' | 'skipped' | 'error' | 'duplicate_warning';
  runId?: string;
  ticketNumber?: string;
  gpuHostId?: string;
  reason?: string;
  error?: string;
  duplicateRunId?: string;
  duplicateCreatedBy?: string;
  duplicateCreatedAt?: string;
}

export interface EnqueueBatchResult {
  ok: boolean;
  enqueuedCount: number;
  skippedCount: number;
  duplicateCount: number;
  failedCount: number;
  items: EnqueueItemOutcome[];
}

export interface AiPresetItem {
  id: string;
  name: string;
  gpuHostId: string;
  description: string;
  stages: Record<
    string,
    {
      enabled: boolean;
      model: string;
      temperature: number;
      numCtx: number;
      numPredict?: number;
      jsonMode?: boolean;
      stripThinkTags?: boolean;
      think?: boolean;
    }
  >;
  isDefault: boolean;
}

export interface ModelDiscoveryResult {
  gpuId: string;
  baseUrl: string;
  reachable: boolean;
  models: string[];
  loadedVram: string[];
  error?: string;
}

export interface StepLogItem {
  id: number;
  stepKey: string;
  attempt: number;
  status: string;
  durationMs: number;
  gpuUsed?: string;
  modelUsed?: string;
  tokensPerSec?: number;
  input?: Record<string, unknown>;
  promptSent?: string;
  rawOutput?: string;
  errorMessage?: string;
  createdAt: string;
}

export interface DeliveryChannelState {
  id: number;
  runId: string;
  channel: string;
  status: string;
  idempotencyKey: string;
  attemptCount: number;
  externalRef?: string;
  lastError?: string;
  updatedAt: string;
}

export interface RankedIPIndicator {
  ip: string;
  hits?: number;
  abuseScore?: number;
  country?: string;
  isExternal?: boolean;
  isTarget?: boolean;
  reputation?: string;
}

export interface HistoryEntry {
  id: string;
  workspace: string;
  mode: string;
  tenant?: string;
  ticketNumber?: string;
  irisCaseId?: string;
  caseName?: string;
  severity?: string;
  status?: string;
  createdByUserId?: string;
  createdByName?: string;
  reviewedByName?: string;
  approvalStatus?: string;
  hasRawLog?: boolean;
  matchSnippet?: string;
  data: {
    reportMarkdown?: string;
    markdown?: string;
    reportClassification?: string;
    classification?: string;
    lockedClassification?: string;
    sourceIps?: string[];
    ipIndicators?: RankedIPIndicator[];
    gpuHostId?: string;
    warnings?: string[];
    [key: string]: unknown;
  };
  createdAt: string;
  updatedAt: string;
}

export interface RejectionItem {
  id: string;
  workspace: string;
  status: string;
  approvalId?: string;
  jobId?: string;
  irisCaseId?: string;
  caseName?: string;
  tenant?: string;
  decidedBy?: string;
  completedByName?: string;
  data: {
    reason?: string;
    severity?: string;
    [key: string]: unknown;
  };
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalItem {
  id: string;
  workspace: string;
  status: string;
  jobId?: string;
  irisCaseId?: string;
  caseName?: string;
  tenant?: string;
  severity?: string;
  createdByUserId?: string;
  createdByName?: string;
  decidedByUserId?: string;
  decidedBy?: string;
  decidedAt?: string;
  decision?: string;
  reason?: string;
  deadlineAt?: string;
  expiredAt?: string;
  revisionCount: number;
  data: {
    reportMarkdown?: string;
    classification?: string;
    lockedClassification?: string;
    ticketNumber?: string;
    previousMarkdown?: string;
    lastRevisionReason?: string;
    lastRevisedBy?: string;
    sourceIps?: string[];
    ipIndicators?: RankedIPIndicator[];
    [key: string]: unknown;
  };
  deliveryChannels?: DeliveryChannelState[];
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalListResult {
  items: ApprovalItem[];
  total: number;
  limit?: number;
  offset?: number;
  counts: {
    pending: number;
    approved: number;
    rejected: number;
    expired: number;
    cancelled?: number;
  };
}

export interface RunDetailResponse {
  run: PipelineRunSummary & { rawAlert?: string; reportMarkdown?: string; parsedContext?: Record<string, unknown> };
  steps: StepLogItem[];
  deliveryChannels: DeliveryChannelState[];
  approval?: ApprovalItem | null;
  failsafe?: QueueFailsafeState;
}

export interface ActorSearchResponse {
  query: string;
  normalized: string;
  queryType: 'ipv4' | 'ipv6' | 'cidr';
  neuropetraUrl?: string;
  intel?: {
    ip: string;
    isPrivate: boolean;
    score: number;
    country: string;
    asn: string;
    isp: string;
    reputationSource: string;
    cacheHit: boolean;
    attackTypes?: string[];
    mitreTactics?: string[];
    targetHosts?: string[];
    endpointsTargeted?: string[];
    httpMethodsUsed?: string[];
    totalAlertCount?: number;
    firstSeen?: string;
    lastSeen?: string;
  };
  summary: {
    totalMatches: number;
    uniqueCases: number;
    tenantsSeen: string[];
    firstSeenAt?: string;
    lastSeenAt?: string;
    classifications: Record<string, number>;
    severities: Record<string, number>;
  };
  analytics?: {
    targetTenants: Array<{ tenant: string; count: number; pct: number }>;
    targetHosts: string[];
    endpointsTargeted: string[];
    attackTactics: Array<{ name: string; count: number }>;
    topRules: Array<{ name: string; count: number }>;
    timeline: Array<{ date: string; count: number }>;
    intentSummary: string;
  };
  matches: Array<{
    indicatorId: number;
    ipAddress: string;
    subnet24?: string;
    historyEntryId?: string;
    runId?: string;
    irisCaseId?: string;
    caseName?: string;
    ticketNumber?: string;
    workspace: string;
    tenant?: string;
    classification?: string;
    severity?: string;
    ruleDescription?: string;
    seenAt: string;
  }>;
}

export interface ActorBatchSearchItem {
  query: string;
  normalized: string;
  queryType: 'ipv4' | 'ipv6' | 'cidr';
  neuropetraUrl?: string;
  intel?: ActorSearchResponse['intel'];
  uniqueCases: number;
  totalMatches: number;
  tenantsSeen: string[];
  dominantSeverity?: string;
  dominantClassification?: string;
  lastSeenAt?: string;
}

export interface ActorBatchSearchResponse {
  totalInput: number;
  truncatedCount: number;
  totals: {
    totalTargets: number;
    maliciousCount: number;
    seenInDipteraCount: number;
    totalUniqueCases: number;
  };
  items: ActorBatchSearchItem[];
}

export interface StatsUserRow {
  userId: string;
  username: string;
  displayName: string;
  role: string;
  hasAvatar: boolean;
  avatarUrl?: string;
  alertsSubmitted: number;
  casesCreated: number;
  reviewsCompleted: number;
  avgReviewDurationMs: number;
  streak: {
    todayKey: string;
    currentStreak: number;
    bestStreak: number;
    bestComputed?: number;
    bestStart?: string;
    bestEnd?: string;
    streakStatus: string;
    weekStrip: Array<{
      dateKey: string;
      label: string;
      isWeekend: boolean;
      isToday: boolean;
      isFuture: boolean;
      active: boolean;
    }>;
  };
}

export interface StatsPeriodCounters {
  alertsSubmitted: number;
  casesCreated: number;
  reviewsCompleted: number;
  avgReviewDurationMs: number;
}

export interface StatsResponse {
  period: string;
  todayKey: string;
  sinceKey: string;
  totals: {
    alertsSubmitted: number;
    casesCreated: number;
    reviewsCompleted: number;
  };
  personal?: {
    user: StatsUserRow;
    periods: Record<'today' | 'week' | 'month' | 'year', StatsPeriodCounters>;
    streak: StatsUserRow['streak'];
  } | null;
  users: StatsUserRow[];
  recentActivities?: Array<{
    id: string;
    type: string;
    workspace: string;
    tenant?: string;
    actorName?: string;
    summary: string;
    ticketNumber?: string;
    irisCaseId?: string;
    createdAt: string;
  }>;
}

export interface WazuhTenantIndexer {
  id: string;
  name: string;
  pattern: string;
}

export interface WazuhTenantGroup {
  id: string;
  name: string;
  tenantIds: string[];
}

export interface WazuhConfig {
  indexerUrl: string;
  username: string;
  password?: string;
  clearPassword?: boolean;
  hasPassword?: boolean;
  indexPattern: string;
  verifyTls: boolean;
  tenantIndexers: WazuhTenantIndexer[];
  tenantGroups?: WazuhTenantGroup[];
}

export interface WazuhHitsResponse {
  ok: boolean;
  total: number;
  severitySummary: string;
  selectionMode?: string;
  groupName?: string;
  tenants: Array<{
    id: string;
    name: string;
    pattern: string;
    count: number;
    error?: string;
  }>;
  bySeverity?: {
    low: number;
    medium: number;
    high: number;
    critical: number;
  };
  topAgents?: Array<{ key: string; label?: string; count: number }>;
  topRules?: Array<{ key: string; label?: string; count: number }>;
  formattedFull?: string;
  formattedShort?: string;
  queriedAt?: string;
}

export interface StudioOverviewResponse {
  gpuHosts: GpuHostSummary[];
  aiPresets: AiPresetItem[];
  workspaceProfiles: Array<{
    workspace: string;
    displayName: string;
    caseIdMode: string;
    hasRepeating: boolean;
    headerTemplateKey: string;
    tenants: Array<{
      key: string;
      label: string;
      irisCustomerId: number;
      gdocFolderId: string;
      rawFolderId: string;
      emails?: string[];
    }>;
    deliveryDefaults: Record<string, boolean>;
    sheetConfig: {
      spreadsheetId?: string;
      sheetName?: string;
      columns?: string[];
    };
  }>;
  pipelineConfigs: {
    runtime?: {
      sandboxMode?: boolean;
      approvalDeadlineWib?: string;
      stepPayloadRetentionDays?: number;
      ipIntelUrl?: string;
      neuropetraBaseUrl?: string;
      gotenbergUrl?: string;
      irisBaseUrl?: string;
      socIrisBaseUrl?: string;
    };
    stages?: Array<{ key: string; label: string; enabled: boolean; order?: number }>;
    delivery_channels?: Array<{ key: string; label: string; enabled: boolean; order: number }>;
    wazuh_config?: WazuhConfig;
  };
  promptTemplates: Array<{
    key: string;
    title: string;
    category: string;
    currentVersion: number;
    content: string;
    variables: string[];
    updatedBy?: string;
    updatedAt?: string;
  }>;
}

export interface PromptVersionItem {
  id: number;
  templateKey: string;
  versionNum: number;
  content: string;
  changeNote?: string;
  updatedBy?: string;
  createdAt: string;
}

export interface HealthMatrixResponse {
  checkedAt: string;
  overall: string;
  services: Array<{
    service: string;
    label: string;
    category: string;
    status: string;
    latencyMs: number;
    target?: string;
    details?: string;
  }>;
}

export interface AuditEntry {
  id: number;
  actorId?: string;
  actorName?: string;
  actorType: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  reason?: string;
  ipAddress?: string;
  createdAt: string;
}

export interface GoogleOAuthStatus {
  configured: boolean;
  connected: boolean;
  hasRefresh: boolean;
  accountEmail?: string;
  redirectUri?: string;
  expiresAt?: string;
}

// ---------- Public ----------

export const fetchHealthz = () => request<HealthzResponse>('/healthz');
export const fetchMeta = () => request<MetaResponse>('/api/v3/meta');

// ---------- Auth ----------

export const getAuthMe = () => request<{ ok: boolean; authEnabled: boolean; user?: AuthUser }>('/api/auth/me');
export const login = (username: string, password: string) =>
  request<{ ok: boolean; user: AuthUser }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
export const logout = () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
export interface UserDirectoryItem {
  id: string;
  username: string;
  displayName: string;
  role: string;
  hasAvatar: boolean;
  avatarUpdatedAt?: string;
}

export const listUserDirectory = () => request<{ ok: boolean; users: UserDirectoryItem[] }>('/api/users/directory');
export const changePassword = (currentPassword: string, newPassword: string) =>
  request<{ ok: boolean }>('/api/auth/password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
export const uploadAvatar = (dataUrl: string) =>
  request<{ ok: boolean }>('/api/auth/avatar', {
    method: 'PUT',
    body: JSON.stringify({ data: dataUrl }),
  });
export const deleteAvatar = () => request<{ ok: boolean }>('/api/auth/avatar', { method: 'DELETE' });

// ---------- Counters & Queue ----------

export const getCounters = (workspace = 'all') =>
  request<Record<string, CounterSnapshot> | CounterSnapshot>(`/api/counters?workspace=${encodeURIComponent(workspace)}`);
export const reserveCounter = (workspace: string, tenant: string, reserveIrisCase = false) =>
  request<{ reservedTicket?: string; reservedCaseId?: string; counters: CounterSnapshot }>('/api/counters/reserve', {
    method: 'POST',
    body: JSON.stringify({
      workspace,
      tenant,
      wantTicket: true,
      wantCaseId: reserveIrisCase,
    }),
  });
export const syncCounters = (payload: {
  workspace: string;
  lastIrisCaseId?: string;
  ticketsByTenant?: Record<string, string>;
  tenants?: string[];
}) => request<CounterSnapshot>('/api/counters/sync', { method: 'POST', body: JSON.stringify(payload) });

export const listQueue = (workspace = 'all') =>
  request<{ items: PipelineRunSummary[]; count: number; failsafe?: QueueFailsafeState }>(
    `/api/queue?workspace=${encodeURIComponent(workspace)}&limit=150`,
  );
export const enqueueBatch = (payload: {
  workspace: string;
  gpuProfile: string;
  autoNumber?: boolean;
  isDryRun?: boolean;
  jobs: Array<Record<string, unknown>>;
}) => request<EnqueueBatchResult>('/api/queue/enqueue', { method: 'POST', body: JSON.stringify(payload) });
export const resumeQueue = () =>
  request<{ ok: boolean; failsafe: QueueFailsafeState }>('/api/queue/resume', { method: 'POST', body: JSON.stringify({}) });
export const pauseQueue = (reason = '') =>
  request<{ ok: boolean; failsafe: QueueFailsafeState }>('/api/queue/pause', {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
export const setQueueFailsafe = (haltOnFailure: boolean) =>
  request<{ ok: boolean; failsafe: QueueFailsafeState }>('/api/queue/failsafe', {
    method: 'PUT',
    body: JSON.stringify({ haltOnFailure }),
  });
export interface CancelledRunDraft {
  id: string;
  workspace: string;
  mode: string;
  gpuHostId: string;
  tenant: string;
  ticketNumber: string;
  irisCaseId: string;
  rawAlert: string;
  repeatOptions?: Record<string, unknown>;
  isDryRun: boolean;
}

export const cancelRun = (id: string) =>
  request<{ ok: boolean; draft?: CancelledRunDraft }>(`/api/queue/${id}/cancel`, { method: 'POST' });
export const retryRun = (id: string) => request<{ ok: boolean }>(`/api/queue/${id}/retry`, { method: 'POST' });
export const dismissQueueRun = (id: string) =>
  request<{ ok: boolean }>(`/api/queue/${id}/dismiss`, { method: 'POST' });
export const purgeQueue = (workspace: string, confirmPhrase: string) =>
  request<{ ok: boolean; deleted: number }>('/api/queue/purge', {
    method: 'POST',
    body: JSON.stringify({ workspace, confirmPhrase }),
  });

export interface RetryStepPayload {
  stepKey?: string;
  resumeQueue?: boolean;
  overrideRawAlert?: string;
  overridePrompt?: string;
  overrideStageConfig?: {
    model?: string;
    numCtx?: number;
    numPredict?: number;
    temperature?: number;
    gpuHostId?: string;
  };
}

export interface RetryStepResponse {
  ok: boolean;
  result?: {
    runId: string;
    retriedStep: string;
    status: string;
    resumedDirectly: boolean;
    queueResumed: boolean;
  };
}

export const getRunDetail = (id: string) => request<RunDetailResponse>(`/api/runs/${id}`);
export const getRunSteps = (id: string) => request<{ runId: string; items: StepLogItem[] }>(`/api/runs/${id}/steps`);
export const retryRunStep = (id: string, payload: string | RetryStepPayload = '') => {
  const body: RetryStepPayload = typeof payload === 'string' ? { stepKey: payload } : payload;
  return request<RetryStepResponse>(`/api/runs/${id}/retry-step`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
};
export const getRunDelivery = (id: string) =>
  request<{ runId: string; items: DeliveryChannelState[] }>(`/api/runs/${id}/delivery`);
export const retryDeliveryChannel = (runId: string, channel: string) =>
  request<{ ok: boolean }>(`/api/runs/${runId}/delivery/${encodeURIComponent(channel)}/retry`, {
    method: 'POST',
    body: JSON.stringify({}),
  });

// ---------- GPUs & Presets ----------

export const listGPUs = () => request<{ items: GpuHostSummary[] }>('/api/gpus');
export const discoverGPUModels = (gpuId: string) =>
  request<ModelDiscoveryResult>(`/api/gpus/${encodeURIComponent(gpuId)}/models`);
export const listPresets = () => request<{ items: AiPresetItem[] }>('/api/presets');

// ---------- History & Rejections ----------

export const listHistory = (
  params: {
    workspace?: string;
    tenant?: string;
    mode?: string;
    creator?: string;
    q?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  } = {},
) => {
  const sp = new URLSearchParams();
  if (params.workspace) sp.set('workspace', params.workspace);
  if (params.tenant) sp.set('tenant', params.tenant);
  if (params.mode && params.mode !== 'all') sp.set('mode', params.mode);
  if (params.creator) sp.set('creator', params.creator);
  if (params.q) sp.set('q', params.q);
  if (params.from) sp.set('from', params.from);
  if (params.to) sp.set('to', params.to);
  sp.set('limit', String(params.limit ?? 10));
  sp.set('offset', String(params.offset ?? 0));
  return request<{ items: HistoryEntry[]; total: number; limit: number; offset: number }>(`/api/history?${sp.toString()}`);
};
export const getHistory = (id: string) => request<HistoryEntry>(`/api/history/${id}`);
export const getHistoryRawLog = (id: string) => request<{ ok: boolean; rawLog: string }>(`/api/history/${encodeURIComponent(id)}/log`);
export const deleteHistory = (id: string) => request<{ ok: boolean }>(`/api/history/${id}`, { method: 'DELETE' });
export const listRejections = (status = 'open') =>
  request<{ items: RejectionItem[] }>(`/api/rejections?status=${encodeURIComponent(status)}`);
export const completeRejection = (id: string) =>
  request<{ ok: boolean }>(`/api/rejections/${id}/complete`, { method: 'POST', body: JSON.stringify({}) });

// ---------- Approvals ----------

export const listApprovals = (
  params: {
    workspace?: string;
    status?: string;
    q?: string;
    tenant?: string;
    severity?: string;
    classification?: string;
    creator?: string;
    from?: string;
    to?: string;
    sortBy?: 'time' | 'case' | 'severity';
    sortDir?: 'desc' | 'asc';
    limit?: number;
    offset?: number;
  } = {},
) => {
  const sp = new URLSearchParams();
  if (params.workspace) sp.set('workspace', params.workspace);
  if (params.status) sp.set('status', params.status);
  if (params.q) sp.set('q', params.q);
  if (params.tenant && params.tenant !== 'all') sp.set('tenant', params.tenant);
  if (params.severity && params.severity !== 'all') sp.set('severity', params.severity);
  if (params.classification && params.classification !== 'all') sp.set('classification', params.classification);
  if (params.creator && params.creator !== 'all') sp.set('creator', params.creator);
  if (params.from) sp.set('from', params.from);
  if (params.to) sp.set('to', params.to);
  if (params.sortBy) sp.set('sortBy', params.sortBy);
  if (params.sortDir) sp.set('sortDir', params.sortDir);
  sp.set('limit', String(params.limit ?? 10));
  sp.set('offset', String(params.offset ?? 0));
  return request<ApprovalListResult>(`/api/approvals?${sp.toString()}`);
};
export const syncApprovalClassification = (id: string, payload: { classification?: string; severity?: string }) =>
  request<{ ok: boolean; approval: ApprovalItem }>(`/api/approvals/${encodeURIComponent(id)}/classification`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
export const getApproval = (id: string) =>
  request<{ ok: boolean; approval: ApprovalItem }>(`/api/approvals/${encodeURIComponent(id)}`);
export const updateApprovalInline = (
  id: string,
  payload: { reportMarkdown?: string; classification?: string; severity?: string },
) =>
  request<{ ok: boolean; approval: ApprovalItem }>(`/api/approvals/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
export const decideApproval = (
  id: string,
  payload: { decision: 'approve' | 'reject' | 'revise'; reason?: string; reviseWithAi?: boolean; sync?: boolean },
) =>
  request<{ ok: boolean; approval: ApprovalItem }>(`/api/approvals/${encodeURIComponent(id)}/decide`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export const reportPdfUrl = (source: 'approval' | 'history' | 'run', id: string, download = false) =>
  `/api/reports/${encodeURIComponent(source)}/${encodeURIComponent(id)}/pdf${download ? '?download=1' : ''}`;
export const reportDocxUrl = (source: 'approval' | 'history' | 'run', id: string) =>
  `/api/reports/${encodeURIComponent(source)}/${encodeURIComponent(id)}/docx`;
export const checkApprovalDeadlines = () =>
  request<{ ok: boolean; result: { checked: number; expired: number } }>(
    '/api/approvals/check-deadlines',
    { method: 'POST', body: JSON.stringify({}) },
  );
export const deleteApproval = (id: string, confirmPhrase: string) =>
  request<{ ok: boolean; cancelledRun?: boolean; irisDeleted?: boolean; irisPreserved?: boolean }>(
    `/api/approvals/${encodeURIComponent(id)}`,
    { method: 'DELETE', body: JSON.stringify({ confirmPhrase }) },
  );
export const cancelApproval = (id: string, confirmPhrase: string) =>
  request<{ ok: boolean; status?: string; alreadyCancelled?: boolean; cancelledRun?: boolean; irisPreserved?: boolean; deliverySkipped?: boolean }>(
    `/api/approvals/${encodeURIComponent(id)}/cancel`,
    { method: 'POST', body: JSON.stringify({ confirmPhrase }) },
  );
export const purgeApprovals = (payload: { workspace?: string; status?: string; confirmPhrase: string }) =>
  request<{
    ok: boolean;
    result: { deletedCount: number; irisDeletedCount: number; irisPreservedCount: number; cancelledRuns: number };
  }>('/api/approvals/purge', { method: 'POST', body: JSON.stringify(payload) });

// ---------- Actor Search ----------

export const searchActor = (params: { q: string; workspace?: string; tenant?: string }) => {
  const sp = new URLSearchParams({ q: params.q });
  if (params.workspace && params.workspace !== 'all') sp.set('workspace', params.workspace);
  if (params.tenant && params.tenant !== 'all') sp.set('tenant', params.tenant);
  return request<ActorSearchResponse>(`/api/actors/search?${sp.toString()}`);
};
export const searchActorsBatch = (params: { raw: string; workspace?: string; tenant?: string }) =>
  request<ActorBatchSearchResponse>('/api/actors/search-batch', {
    method: 'POST',
    body: JSON.stringify({
      raw: params.raw,
      workspace: params.workspace && params.workspace !== 'all' ? params.workspace : '',
      tenant: params.tenant && params.tenant !== 'all' ? params.tenant : '',
    }),
  });
export const backfillActors = () =>
  request<{ ok: boolean; result: { scannedHistory: number; insertedIndicators: number; skippedExisting: number } }>(
    '/api/actors/backfill',
    { method: 'POST', body: JSON.stringify({}) },
  );

// ---------- Stats & Wazuh ----------

export const getStats = (workspace = 'all', period = 'week') =>
  request<StatsResponse>(`/api/stats?workspace=${encodeURIComponent(workspace)}&period=${encodeURIComponent(period)}`);
export const getWazuhConfig = () => request<{ ok: boolean; config: WazuhConfig }>('/api/wazuh/config');
export const saveWazuhConfig = (cfg: WazuhConfig) =>
  request<{ ok: boolean; config: WazuhConfig }>('/api/wazuh/config', { method: 'PUT', body: JSON.stringify(cfg) });
export const testWazuh = (config?: Record<string, unknown>) =>
  request<{ ok: boolean; totalHits?: number; indexPattern?: string; error?: string }>('/api/wazuh/test', {
    method: 'POST',
    body: JSON.stringify({ config: config ?? {} }),
  });
export const getWazuhHits = (payload: {
  from: string;
  to: string;
  severities?: string[];
  minLevel?: number | null;
  maxLevel?: number | null;
  agentFilter?: string;
  ruleId?: string;
  selectionMode?: 'all' | 'tenants' | 'group';
  groupId?: string;
  tenantIds?: string[];
  config?: Record<string, unknown>;
}) => request<WazuhHitsResponse>('/api/wazuh/hits', { method: 'POST', body: JSON.stringify(payload) });

// ---------- Studio & Secrets ----------

export const getStudioOverview = () => request<StudioOverviewResponse>('/api/studio/overview');
export const upsertStudioGPU = (gpu: GpuHostSummary) =>
  request<{ ok: boolean; gpuHost: GpuHostSummary }>('/api/studio/gpus', { method: 'POST', body: JSON.stringify(gpu) });
export const deleteStudioGPU = (id: string) =>
  request<{ ok: boolean }>(`/api/studio/gpus/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const upsertStudioPreset = (preset: AiPresetItem) =>
  request<{ ok: boolean; preset: AiPresetItem }>('/api/studio/presets', {
    method: 'POST',
    body: JSON.stringify(preset),
  });
export const deleteStudioPreset = (id: string) =>
  request<{ ok: boolean }>(`/api/studio/presets/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const updateStudioWorkspace = (workspace: string, body: Record<string, unknown>) =>
  request<{ ok: boolean }>(`/api/studio/workspaces/${encodeURIComponent(workspace)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
export const updateStudioPipelineConfig = (key: string, value: unknown) =>
  request<{ ok: boolean }>(`/api/studio/pipeline-configs/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ value }),
  });
export const updateStudioPrompt = (key: string, content: string, changeNote: string) =>
  request<{ ok: boolean; prompt: StudioOverviewResponse['promptTemplates'][number] }>(
    `/api/studio/prompts/${encodeURIComponent(key)}`,
    { method: 'PUT', body: JSON.stringify({ content, changeNote }) },
  );
export const listPromptVersions = (key: string) =>
  request<{ key: string; items: PromptVersionItem[] }>(`/api/studio/prompts/${encodeURIComponent(key)}/versions`);
export const rollbackStudioPrompt = (key: string, versionNum: number, reason: string) =>
  request<{ ok: boolean; prompt: StudioOverviewResponse['promptTemplates'][number] }>(
    `/api/studio/prompts/${encodeURIComponent(key)}/rollback`,
    { method: 'POST', body: JSON.stringify({ versionNum, reason }) },
  );
export const resetStudioPrompt = (key: string) =>
  request<{ ok: boolean; prompt: StudioOverviewResponse['promptTemplates'][number] }>(
    `/api/studio/prompts/${encodeURIComponent(key)}/reset`,
    { method: 'POST', body: JSON.stringify({}) },
  );
export const previewPromptPdf = async (payload: {
  workspace?: 'asoc' | 'soc';
  markdown?: string;
  headerTemplate?: string;
  reportTemplateBody?: string;
  customCss?: string;
  alertSample?: string;
}): Promise<Blob> => {
  const res = await fetch('/api/studio/prompts/preview-pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/pdf' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      msg = parsed.error || parsed.message || msg;
    } catch {
      if (text) msg = text;
    }
    throw new APIError(res.status, msg);
  }
  return res.blob();
};

export const listStudioSecrets = () =>
  request<{ items: Array<{ key: string; description?: string; updatedBy?: string; updatedAt: string }> }>(
    '/api/studio/secrets',
  );
export const putStudioSecret = (key: string, value: string, description = '') =>
  request<{ ok: boolean }>(`/api/studio/secrets/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ value, description }),
  });
export const deleteStudioSecret = (key: string) =>
  request<{ ok: boolean }>(`/api/studio/secrets/${encodeURIComponent(key)}`, { method: 'DELETE' });

export const exportStudioBundle = () => request<Record<string, unknown>>('/api/studio/export');
export const importStudioBundle = (bundle: unknown) =>
  request<{ ok: boolean; imported: Record<string, number> }>('/api/studio/import', {
    method: 'POST',
    body: JSON.stringify(bundle),
  });

// ---------- Google OAuth ----------

export const getGoogleOAuthStatus = () => request<GoogleOAuthStatus>('/api/integrations/google/status');
export const saveGoogleOAuthConfig = (cfg: { clientId: string; clientSecret: string; redirectUri: string }) =>
  request<{ ok: boolean; status: GoogleOAuthStatus }>('/api/integrations/google/config', {
    method: 'POST',
    body: JSON.stringify(cfg),
  });
export const getGoogleOAuthAuthURL = () => request<{ ok: boolean; url: string }>('/api/integrations/google/auth-url');
export const disconnectGoogleOAuth = () =>
  request<{ ok: boolean }>('/api/integrations/google/disconnect', { method: 'POST', body: JSON.stringify({}) });

// ---------- Troubleshooting & Users ----------

export const getAuditLogs = (params: { action?: string; resourceType?: string; actor?: string } = {}) => {
  const sp = new URLSearchParams();
  if (params.action) sp.set('action', params.action);
  if (params.resourceType) sp.set('resourceType', params.resourceType);
  if (params.actor) sp.set('actor', params.actor);
  sp.set('limit', '150');
  return request<{ items: AuditEntry[] }>(`/api/audit?${sp.toString()}`);
};
export const getHealthMatrix = () => request<HealthMatrixResponse>('/api/troubleshooting/health-matrix');
export const testHealthMatrix = () =>
  request<HealthMatrixResponse>('/api/troubleshooting/health-matrix/test', { method: 'POST', body: JSON.stringify({}) });
export const getConsoleRecent = (level = '', component = '') => {
  const sp = new URLSearchParams({ limit: '200' });
  if (level) sp.set('level', level);
  if (component) sp.set('component', component);
  return request<{ items: Array<{ id: number; timestamp: string; level: string; component: string; message: string; fields?: Record<string, unknown> }> }>(
    `/api/troubleshooting/console/recent?${sp.toString()}`,
  );
};
export const runRetentionPrune = (days = 0) =>
  request<{ ok: boolean; result: { retentionDays: number; stepPayloadsPruned: number; expiredRawLogsCleaned: number; expiredSessionsCleaned: number } }>(
    '/api/troubleshooting/prune',
    { method: 'POST', body: JSON.stringify({ days }) },
  );

export const listUsers = () => request<{ items: AuthUser[] }>('/api/users');
export const createUser = (payload: { username: string; displayName: string; password: string; role: string }) =>
  request<{ ok: boolean; user: AuthUser }>('/api/users', { method: 'POST', body: JSON.stringify(payload) });
export const updateUser = (
  id: string,
  payload: { displayName?: string; role?: string; isActive?: boolean; password?: string },
) => request<{ ok: boolean; user: AuthUser }>(`/api/users/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
export const deleteUser = (id: string) => request<{ ok: boolean }>(`/api/users/${id}`, { method: 'DELETE' });
