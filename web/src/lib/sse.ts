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

export function useDipteraSSE(enabled: boolean, onConsoleLog?: (entry: SSEConsoleLogEvent) => void) {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const consoleRef = useRef(onConsoleLog);
  consoleRef.current = onConsoleLog;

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
    es.addEventListener('approval.created', refreshApprovals);
    es.addEventListener('approval.updated', refreshApprovals);
    es.addEventListener('approval.decided', refreshApprovals);
    es.addEventListener('approval.revised', refreshApprovals);
    es.addEventListener('approval.expired', refreshApprovals);
    es.addEventListener('rejection.created', refreshRejections);
    es.addEventListener('rejection.updated', refreshRejections);
    es.addEventListener('delivery.updated', refreshDelivery);

    es.addEventListener('console.log', (ev: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(ev.data) as { payload?: SSEConsoleLogEvent } | SSEConsoleLogEvent;
        const entry =
          parsed && typeof parsed === 'object' && 'payload' in parsed && parsed.payload
            ? parsed.payload
            : (parsed as SSEConsoleLogEvent);
        if (entry && typeof entry.message === 'string') {
          consoleRef.current?.(entry);
        }
      } catch {
        // ignore parse errors
      }
    });

    return () => {
      setConnected(false);
      es.close();
    };
  }, [enabled, qc]);

  return { connected };
}
