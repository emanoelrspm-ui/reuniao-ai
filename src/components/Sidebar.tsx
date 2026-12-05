import {
  Calendar,
  CheckSquare,
  History,
  LayoutDashboard,
  MessageSquare,
  PlusCircle,
  Settings,
  X,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { NavigationSection } from '../models/entities';

interface NavItem {
  id: NavigationSection;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'new-meeting', label: 'Nova reunião', icon: PlusCircle },
  { id: 'history', label: 'Histórico', icon: History },
  { id: 'action-plan', label: 'Plano de ação', icon: CheckSquare },
  { id: 'calendar', label: 'Agenda', icon: Calendar },
  { id: 'ai-chat', label: 'Chat com IA', icon: MessageSquare },
  { id: 'settings', label: 'Configurações', icon: Settings },
];

interface SidebarProps {
  activeSection: NavigationSection;
  onSelectSection: (section: NavigationSection) => void;
  workspaceName: string;
  counts: {
    meetings: number;
    pendingActions: number;
    upcomingEvents: number;
  };
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeSection,
  onSelectSection,
  workspaceName,
  counts,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const handleSelect = (id: NavigationSection) => {
    onSelectSection(id);
    onCloseMobile();
  };

  const getCounter = (id: NavigationSection): number | null => {
    if (id === 'history' && counts.meetings > 0) return counts.meetings;
    if (id === 'action-plan' && counts.pendingActions > 0) return counts.pendingActions;
    if (id === 'calendar' && counts.upcomingEvents > 0) return counts.upcomingEvents;
    return null;
  };

  const content = (
    <div className="flex h-full flex-col bg-[#14161B] border-r border-[#252832]">
      <div className="flex h-16 items-center justify-between px-5 border-b border-[#252832] shrink-0">
        <button
          type="button"
          onClick={() => handleSelect('dashboard')}
          className="flex items-center gap-2.5 text-left group whitespace-nowrap shrink-0"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#6366F1] text-white font-display text-sm font-bold tracking-tight shrink-0">
            M
          </span>
          <span className="font-display text-base font-semibold tracking-tight text-[#F1F2F6]">
            Meeting AI
          </span>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Fechar menu lateral"
          className="lg:hidden flex h-10 w-10 items-center justify-center rounded-lg text-[#A1A6B5] hover:bg-[#1C1F26] hover:text-[#F1F2F6] transition-colors"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1" aria-label="Menu principal">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          const counter = getCounter(item.id);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 min-h-[42px] rounded-lg text-sm font-medium transition-colors duration-150 whitespace-nowrap ${
                isActive
                  ? 'bg-[#6366F1]/14 text-[#F1F2F6]'
                  : 'text-[#A1A6B5] hover:bg-[#1C1F26] hover:text-[#F1F2F6]'
              }`}
            >
              <span className="flex items-center gap-3 min-w-0">
                <Icon
                  className={`h-[18px] w-[18px] shrink-0 ${
                    isActive ? 'text-[#818CF8]' : 'text-[#707587]'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </span>
              {counter !== null && (
                <span className="font-mono text-xs tabular-nums text-[#707587] shrink-0">
                  {counter}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="px-5 py-4 border-t border-[#252832] shrink-0">
        <p className="text-xs font-medium text-[#A1A6B5] truncate">{workspaceName}</p>
        <p className="mt-0.5 text-xs text-[#707587] truncate">
          Assistente Inteligente de Reuniões
        </p>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-[256px] shrink-0 h-screen sticky top-0">
        {content}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[272px] max-w-[85vw] h-full shadow-2xl">
            {content}
          </aside>
        </div>
      )}
    </>
  );
}
