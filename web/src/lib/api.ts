export interface GpuHostSummary {
  id: string;
  name: string;
  baseUrl: string;
  concurrencyLimit: number;
  isDefault: boolean;
  autoFailover: boolean;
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
  gpuHosts: GpuHostSummary[];
  workspaces: WorkspaceSummary[];
}

export async function fetchHealthz(): Promise<HealthzResponse> {
  const res = await fetch('/healthz');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchMeta(): Promise<MetaResponse> {
  const res = await fetch('/api/v3/meta');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
