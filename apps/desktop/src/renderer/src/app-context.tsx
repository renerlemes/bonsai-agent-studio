import { createContext, useContext } from 'react';
import type { Project, ProjectGroup } from '@agent-studio/contracts';

export type PageId = 'dashboard' | 'board' | 'projects' | 'tasks' | 'agents' | 'skills' | 'mcp' | 'workflows' | 'runs' | 'assistants' | 'integrations' | 'settings';

/** Quadro ou lista na tela do projeto. Vale só nesta sessão. */
export type BoardView = 'board' | 'list';

export interface NavTarget {
  page: PageId;
  /** Identificador opcional a abrir na página (ex.: id da execução ou do workflow). */
  id?: string;
}

export interface AppContextValue {
  projects: Project[];
  groups: ProjectGroup[];
  currentProject: Project | null;
  selectProject(id: string | null): Promise<void>;
  reloadProjects(): Promise<void>;
  reloadGroups(): Promise<void>;
  refreshApprovals(): void;
  navigate(target: NavTarget): void;
  target: NavTarget;
  /** Padrão oculto. Ligado, a barra volta a listar as seções do projeto. */
  showProjectTopMenu: boolean;
  setShowProjectTopMenu(value: boolean): void;
  boardView: BoardView;
  setBoardView(view: BoardView): void;
  pendingApprovals: number;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppContext ausente');
  return ctx;
}
