import { useApp } from '../app-context';
import { AgentsPage } from './AgentsPage';
import { ProjectIntegrationsSection } from './IntegrationsPage';
import { McpPage } from './McpPage';
import { SkillsPage } from './SkillsPage';
import { WorkflowsPage } from './WorkflowsPage';
import { Empty } from '../ui';

export function PluginsPage() {
  const { currentProject } = useApp();

  return (
    <div className="settings-page project-page">
      <div className="settings-main plugins-page settings-centered" data-testid="plugins-panel">
        {!currentProject ? (
          <Empty title="Nenhum projeto selecionado">Escolha um projeto na árvore para ver os plugins.</Empty>
        ) : (
          <>
            <AgentsPage embedded />
            <ProjectIntegrationsSection projectId={currentProject.id} />
            <McpPage embedded />
            <SkillsPage embedded />
            <WorkflowsPage embedded />
          </>
        )}
      </div>
    </div>
  );
}
