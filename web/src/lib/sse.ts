import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

export interface SSEConsoleLogEvent {
  id: number;
  timestamp: string;
  level: string;
  component: string;
  message: string;
  fields?: Record<string, unknown>;
}

export interface SSEApprovalNotification {
  eventType: 'approval.created' | 'approval.decided';
  approvalId?: string;
  runId?: string;
  irisCaseId?: string;
  caseName?: string;
  tenant?: string;
  severity?: string;
  workspace?: string;
  decision?: string;
  reason?: string;
  decidedBy?: string;
}

function parseEventPayload<T>(ev: MessageEvent<string>): T | null {
  try {
    const parsed = JSON.parse(ev.data) as { payload?: T } | T;
    if (parsed && typeof parsed === 'object' && 'payload' in parsed && (parsed as { payload?: T }).payload) {
      return (parsed as { payload: T }).payload;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

export function useDipteraSSE(
  enabled: boolean,
  onConsoleLog?: (entry: SSEConsoleLogEvent) => void,
  onApprovalEvent?: (ev: SSEApprovalNotification) => void,
) {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const consoleRef = useRef(onConsoleLog);
  consoleRef.current = onConsoleLog;
  const approvalEventRef = useRef(onApprovalEvent);
  approvalEventRef.current = onApprovalEvent;

  useEffect(() => {
    if (!enabled) {
      setConnected(false);
      return;
    }

    const es = new EventSource('/api/v3/events', { withCredentials: true });

    es.addEventListener('connected', () => setConnected(true));
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    const refreshQueue = () => {
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['counters'] });
      void qc.invalidateQueries({ queryKey: ['history'] });
      void qc.invalidateQueries({ queryKey: ['run-detail'] });
    };

    const refreshApprovals = () => {
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['history'] });
      void qc.invalidateQueries({ queryKey: ['run-detail'] });
      void qc.invalidateQueries({ queryKey: ['rejections'] });
    };

    const refreshRejections = () => {
      void qc.invalidateQueries({ queryKey: ['rejections'] });
      void qc.invalidateQueries({ queryKey: ['approvals'] });
    };

    const refreshDelivery = () => {
      void qc.invalidateQueries({ queryKey: ['approvals'] });
      void qc.invalidateQueries({ queryKey: ['run-detail'] });
      void qc.invalidateQueries({ queryKey: ['queue'] });
    };

    es.addEventListener('queue.updated', refreshQueue);
    es.addEventListener('queue.halted', refreshQueue);
    es.addEventListener('run.step', refreshQueue);
    es.addEventListener('counters.updated', () => void qc.invalidateQueries({ queryKey: ['counters'] }));
    es.addEventListener('history.updated', () => void qc.invalidateQueries({ queryKey: ['history'] }));
    es.addEventListener('approval.created', (ev: MessageEvent<string>) => {
      refreshApprovals();
      const payload = parseEventPayload<Record<string, unknown>>(ev);
      if (payload) {
        approvalEventRef.current?.({
          eventType: 'approval.created',
          approvalId: String(payload.approvalId || ''),
          runId: String(payload.runId || ''),
          irisCaseId: String(payload.irisCaseId || ''),
          caseName: String(payload.caseName || ''),
          tenant: String(payload.tenant || ''),
          severity: String(payload.severity || ''),
          workspace: String(payload.workspace || ''),
        });
      }
    });
    es.addEventListener('approval.updated', refreshApprovals);
    es.addEventListener('approval.decided', (ev: MessageEvent<string>) => {
      refreshApprovals();
      const payload = parseEventPayload<Record<string, unknown>>(ev);
      if (payload) {
        approvalEventRef.current?.({
          eventType: 'approval.decided',
          approvalId: String(payload.approvalId || ''),
          runId: String(payload.runId || ''),
          irisCaseId: String(payload.irisCaseId || ''),
          caseName: String(payload.caseName || ''),
          tenant: String(payload.tenant || ''),
          workspace: String(payload.workspace || ''),
          decision: String(payload.decision || payload.status || ''),
          reason: String(payload.reason || ''),
          decidedBy: String(payload.decidedBy || ''),
        });
      }
    });
    es.addEventListener('approval.revised', refreshApprovals);
    es.addEventListener('approval.expired', refreshApprovals);
    es.addEventListener('rejection.created', refreshRejections);
    es.addEventListener('rejection.updated', refreshRejections);
    es.addEventListener('delivery.updated', refreshDelivery);

    es.addEventListener('console.log', (ev: MessageEvent<string>) => {
      const entry = parseEventPayload<SSEConsoleLogEvent>(ev as unknown as MessageEvent<string>);
      if (entry && typeof entry.message === 'string') {
        consoleRef.current?.(entry);
      }
    });

    return () => {
      setConnected(false);
      es.close();
    };
  }, [enabled, qc]);

  return { connected };
}
