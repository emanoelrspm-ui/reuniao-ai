import { Menu, Plus } from 'lucide-react';
import type { NavigationSection } from '../models/entities';

const SECTION_TITLES: Record<NavigationSection, string> = {
  dashboard: 'Dashboard',
  'new-meeting': 'Nova reunião',
  history: 'Histórico',
  'action-plan': 'Plano de ação',
  calendar: 'Agenda',
  'ai-chat': 'Chat com IA',
  settings: 'Configurações',
};

interface TopBarProps {
  activeSection: NavigationSection;
  detailTitle?: string | null;
  onOpenMobileMenu: () => void;
  onCreateNewMeeting: () => void;
  onBackToHistory?: () => void;
}

export function TopBar({
  activeSection,
  detailTitle,
  onOpenMobileMenu,
  onCreateNewMeeting,
  onBackToHistory,
}: TopBarProps) {
  const showPrimaryAction = activeSection !== 'new-meeting';

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-[#252832] bg-[#101114]/95 px-4 sm:px-6 lg:px-8 backdrop-blur-sm">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Abrir menu lateral"
          className="lg:hidden flex h-10 w-10 items-center justify-center rounded-lg text-[#A1A6B5] hover:bg-[#1C1F26] hover:text-[#F1F2F6] transition-colors shrink-0"
        >
          <Menu className="h-5 w-5" />
        </button>

        <nav aria-label="Navegação estrutural" className="flex items-center gap-2 text-sm min-w-0">
          <span className="hidden sm:inline text-[#707587] whitespace-nowrap shrink-0">
            Meeting AI
          </span>
          <span className="hidden sm:inline text-[#3D4254] shrink-0" aria-hidden="true">
            /
          </span>
          {detailTitle && onBackToHistory ? (
            <>
              <button
                type="button"
                onClick={onBackToHistory}
                className="text-[#A1A6B5] hover:text-[#F1F2F6] transition-colors whitespace-nowrap shrink-0"
              >
                {SECTION_TITLES[activeSection]}
              </button>
              <span className="text-[#3D4254] shrink-0" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-[#F1F2F6] truncate">{detailTitle}</span>
            </>
          ) : (
            <span className="font-medium text-[#F1F2F6] truncate">
              {SECTION_TITLES[activeSection]}
            </span>
          )}
        </nav>
      </div>

      {showPrimaryAction && (
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onCreateNewMeeting}
            className="inline-flex items-center gap-2 rounded-lg bg-[#6366F1] px-4 py-2 min-h-[40px] text-sm font-medium text-white hover:bg-[#5255E5] transition-colors duration-150 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span>Nova reunião</span>
          </button>
        </div>
      )}
    </header>
  );
}
