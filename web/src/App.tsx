import { Spinner } from '@astryxdesign/core/Spinner';
import { AppProvider, useApp } from './context/AppContext';
import { AuthScreen } from './components/AuthScreen';
import { AppShell } from './components/AppShell';
import { UserModal } from './components/modals/UserModal';
import { ExcludePreviewModal } from './components/modals/ExcludePreviewModal';
import { RawJsonModal } from './components/modals/RawJsonModal';
import { QueueView } from './views/QueueView';
import { HistoryView } from './views/HistoryView';
import { ApprovalsView } from './views/ApprovalsView';
import { TriageView } from './views/TriageView';
import { Batch24hView } from './views/Batch24hView';
import { LiveFeedView } from './views/LiveFeedView';
import { TriageHistoryView } from './views/TriageHistoryView';
import { ExclusionsView } from './views/ExclusionsView';
import { TriageStatsView } from './views/TriageStatsView';
import { InspectorView } from './views/InspectorView';
import { SettingsView } from './views/SettingsView';

function DipteraContent() {
  const { authLoading, authEnabled, currentUser, activeView } = useApp();

  if (authLoading) {
    return (
      <div style={{ minBlockSize: '100dvh', display: 'grid', placeItems: 'center' }}>
        <Spinner size="lg" label="Memuat Diptera…" />
      </div>
    );
  }

  if (authEnabled && !currentUser) {
    return <AuthScreen />;
  }

  return (
    <>
      <AppShell>
        {activeView === 'queue' ? <QueueView /> : null}
        {activeView === 'history' ? <HistoryView /> : null}
        {activeView === 'approvals' ? <ApprovalsView /> : null}
        {activeView === 'triage' ? <TriageView /> : null}
        {activeView === 'triage-24h' ? <Batch24hView /> : null}
        {activeView === 'live-feed' ? <LiveFeedView /> : null}
        {activeView === 'triage-history' ? <TriageHistoryView /> : null}
        {activeView === 'triage-exclusions' ? <ExclusionsView /> : null}
        {activeView === 'triage-stats' ? <TriageStatsView /> : null}
        {activeView === 'triage-inspector' ? <InspectorView /> : null}
        {activeView === 'settings' ? <SettingsView /> : null}
      </AppShell>
      <UserModal />
      <ExcludePreviewModal />
      <RawJsonModal />
    </>
  );
}

export function App() {
  return (
    <AppProvider>
      <DipteraContent />
    </AppProvider>
  );
}
