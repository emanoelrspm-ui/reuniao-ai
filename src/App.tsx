import { useMemo, useState } from 'react';
import { ActionPlanView } from './components/ActionPlanView';
import { AiChatView } from './components/AiChatView';
import { CalendarView } from './components/CalendarView';
import { DashboardView } from './components/DashboardView';
import { HistoryView } from './components/HistoryView';
import { MeetingDetailView } from './components/MeetingDetailView';
import { NewMeetingView } from './components/NewMeetingView';
import { SettingsView } from './components/SettingsView';
import { ErrorBanner, ToastContainer } from './components/SharedUI';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { useAppData } from './hooks/useAppData';
import type { ActionItem, NavigationSection } from './models/entities';
import { purgeEmbeddingsForMeeting } from './services/meetingRetrieval';
import { removeMeetingCascade, saveActionItem } from './services/repositories';

export default function App() {
  const {
    snapshot,
    metrics,
    loading,
    error,
    setError,
    capabilities,
    transcriptionProviders,
    recordedProviders,
    recordedLimits,
    refresh,
    refreshProviders,
    toasts,
    pushToast,
    dismissToast,
  } = useAppData();

  const [activeSection, setActiveSection] = useState<NavigationSection>('dashboard');
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null);
  const [selectedMeetingTab, setSelectedMeetingTab] = useState<
    'overview' | 'transcript' | 'summary' | 'minutes' | 'actions' | undefined
  >(undefined);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  const [chatInitialMeetingId, setChatInitialMeetingId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const selectedMeeting = useMemo(
    () => snapshot.meetings.find((m) => m.id === selectedMeetingId) ?? null,
    [snapshot.meetings, selectedMeetingId]
  );

  const handleSelectSection = (section: NavigationSection) => {
    setActiveSection(section);
    if (section !== 'history') {
      setSelectedMeetingId(null);
      setSelectedMeetingTab(undefined);
      setSelectedSegmentId(null);
    }
  };

  const handleOpenMeeting = (
    meetingId: string,
    options?: {
      tab?: 'overview' | 'transcript' | 'summary' | 'minutes' | 'actions';
      segmentId?: string;
    }
  ) => {
    setSelectedMeetingId(meetingId);
    setSelectedMeetingTab(options?.tab);
    setSelectedSegmentId(options?.segmentId ?? null);
    setActiveSection('history');
  };

  const handleDeleteMeeting = async (meetingId: string) => {
    try {
      await removeMeetingCascade(meetingId);
      purgeEmbeddingsForMeeting(meetingId);
      if (selectedMeetingId === meetingId) {
        setSelectedMeetingId(null);
        setSelectedMeetingTab(undefined);
        setSelectedSegmentId(null);
      }
      if (chatInitialMeetingId === meetingId) {
        setChatInitialMeetingId(null);
      }
      await refresh();
      pushToast('Reunião e registros vinculados excluídos.', 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao excluir reunião.';
      setError(msg);
      pushToast(msg, 'error');
    }
  };

  const handleToggleActionDone = async (action: ActionItem) => {
    try {
      await saveActionItem({
        ...action,
        status: action.status === 'done' ? 'open' : 'done',
      });
      await refresh();
      pushToast('Status da ação atualizado.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao atualizar ação.';
      setError(msg);
      pushToast(msg, 'error');
    }
  };

  const handleOpenInChat = (meetingId: string) => {
    setChatInitialMeetingId(meetingId);
    setSelectedMeetingId(null);
    setActiveSection('ai-chat');
  };

  return (
    <div className="min-h-screen flex bg-[#101114] text-[#F1F2F6]">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={handleSelectSection}
        workspaceName={snapshot.providerSettings.workspaceName}
        counts={{
          meetings: metrics.totalMeetings,
          pendingActions: metrics.pendingActions,
          upcomingEvents: metrics.upcomingEvents,
        }}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopBar
          activeSection={activeSection}
          detailTitle={activeSection === 'history' ? selectedMeeting?.title ?? null : null}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onCreateNewMeeting={() => {
            setSelectedMeetingId(null);
            setActiveSection('new-meeting');
          }}
          onBackToHistory={() => setSelectedMeetingId(null)}
        />

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          <div className="mx-auto w-full max-w-[1280px] space-y-6">
            {error && (
              <ErrorBanner
                message={error}
                onDismiss={() => setError(null)}
                onRetry={() => void refresh()}
              />
            )}

            {activeSection === 'dashboard' && (
              <DashboardView
                snapshot={snapshot}
                metrics={metrics}
                loading={loading}
                onNavigate={handleSelectSection}
                onOpenMeeting={handleOpenMeeting}
                onToggleActionDone={handleToggleActionDone}
              />
            )}

            {activeSection === 'new-meeting' && (
              <NewMeetingView
                settings={snapshot.providerSettings}
                transcriptionProviders={transcriptionProviders}
                recordedProviders={recordedProviders}
                recordedLimits={recordedLimits}
                onOpenSettings={() => handleSelectSection('settings')}
                onSaved={async (meetingId, title) => {
                  await refresh();
                  pushToast(`Reunião "${title}" salva com sucesso.`, 'success');
                  handleOpenMeeting(meetingId);
                }}
              />
            )}

            {activeSection === 'history' &&
              (selectedMeeting ? (
                <MeetingDetailView
                  key={`${selectedMeeting.id}:${selectedSegmentId ?? ''}:${selectedMeetingTab ?? ''}`}
                  meeting={selectedMeeting}
                  snapshot={snapshot}
                  capabilities={capabilities}
                  transcriptionProviders={transcriptionProviders}
                  recordedProviders={recordedProviders}
                  recordedLimits={recordedLimits}
                  initialTab={selectedMeetingTab}
                  initialSegmentId={selectedSegmentId}
                  onBack={() => {
                    setSelectedMeetingId(null);
                    setSelectedMeetingTab(undefined);
                    setSelectedSegmentId(null);
                  }}
                  onDeleteMeeting={handleDeleteMeeting}
                  onRefresh={refresh}
                  onNotify={pushToast}
                  onOpenInChat={handleOpenInChat}
                  onOpenSettings={() => handleSelectSection('settings')}
                />
              ) : (
                <HistoryView
                  snapshot={snapshot}
                  onOpenMeeting={handleOpenMeeting}
                  onOpenInChat={handleOpenInChat}
                  onDeleteMeeting={handleDeleteMeeting}
                  onRefresh={refresh}
                  onNotify={pushToast}
                  onCreateNew={() => handleSelectSection('new-meeting')}
                />
              ))}

            {activeSection === 'action-plan' && (
              <ActionPlanView
                snapshot={snapshot}
                capabilities={capabilities}
                onRefresh={refresh}
                onNotify={pushToast}
                onOpenMeeting={(id) => handleOpenMeeting(id)}
                onCreateMeeting={() => handleSelectSection('new-meeting')}
              />
            )}

            {activeSection === 'calendar' && (
              <CalendarView
                snapshot={snapshot}
                capabilities={capabilities}
                onRefresh={refresh}
                onNotify={pushToast}
                onOpenMeeting={(id) => handleOpenMeeting(id)}
              />
            )}

            {activeSection === 'ai-chat' && (
              <AiChatView
                key={chatInitialMeetingId ?? 'all'}
                snapshot={snapshot}
                capabilities={capabilities}
                initialMeetingId={chatInitialMeetingId}
                onCreateMeeting={() => handleSelectSection('new-meeting')}
                onOpenMeetingSegment={(meetingId, segmentId) =>
                  handleOpenMeeting(
                    meetingId,
                    segmentId ? { tab: 'transcript', segmentId } : undefined
                  )
                }
                onRefresh={refresh}
                onNotify={pushToast}
              />
            )}

            {activeSection === 'settings' && (
              <SettingsView
                snapshot={snapshot}
                capabilities={capabilities}
                transcriptionProviders={transcriptionProviders}
                recordedProviders={recordedProviders}
                recordedLimits={recordedLimits}
                onRefresh={refresh}
                onRefreshProviders={refreshProviders}
                onNotify={pushToast}
              />
            )}
          </div>
        </main>
      </div>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
