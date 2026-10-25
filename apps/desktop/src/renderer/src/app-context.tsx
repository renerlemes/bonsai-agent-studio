import { createContext, useContext } from 'react';
import type { Project } from '@agent-studio/contracts';

export type PageId = 'dashboard' | 'projects' | 'tasks' | 'agents' | 'skills' | 'workflows' | 'runs' | 'integrations' | 'settings';

export interface NavTarget {
  page: PageId;
  /** Identificador opcional a abrir na página (ex.: id da execução ou do workflow). */
  id?: string;
}

export interface AppContextValue {
  projects: Project[];
  currentProject: Project | null;
  selectProject(id: string | null): Promise<void>;
  reloadProjects(): Promise<void>;
  navigate(target: NavTarget): void;
  target: NavTarget;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppContext ausente');
  return ctx;
}
