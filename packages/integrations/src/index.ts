import type { TaskProviderId } from '@bonsai-agent-studio/contracts';
import { azureDevOpsProvider } from './azure-devops';
import { jiraProvider } from './jira';
import { linearProvider } from './linear';
import type { TaskProvider } from './types';

export * from './types';
export { linearProvider, azureDevOpsProvider, jiraProvider };
export { azureProjectName, azureSprintBacklog, azureTeamAreas, azureTeamSprints, azureTeams, azureUpdateWorkItemState, azureWorkItemStates, azureWorkItemsByIds } from './azure-devops';
export { linearIssueViews, linearIssuesByIds, linearUpdateIssueState, linearViewIssues, linearWorkflowStates } from './linear';
export { adfToText } from './jira';

export const TASK_PROVIDERS: Readonly<Record<TaskProviderId, TaskProvider>> = {
  linear: linearProvider,
  azure_devops: azureDevOpsProvider,
  jira: jiraProvider,
};
