import { inject } from '@angular/core';
import { CanActivateChildFn, CanActivateFn, Router, Routes } from '@angular/router';
import { Session } from './core/api';
import { sectionHidden } from './core/edition';
import { CurrentProject } from './core/project';

/** Hides pages the role cannot use. The API and the database enforce the rule. */
const needs = (permission: string): CanActivateFn => () =>
  inject(Session).can(permission) || inject(Router).createUrlTree(['/dashboard']);

/** Blocks the URLs of sections hidden in the current edition (see core/edition.ts). */
const inEdition: CanActivateChildFn = (child) =>
  !sectionHidden(child.routeConfig?.path) || inject(Router).createUrlTree(['/dashboard']);

const SERVICE_KINDS = [['api', 'API'], ['database', 'Database'], ['performance', 'Performance'], ['visual', 'Visual'], ['android', 'Android']];

export const routes: Routes = [
  { path: 'dashboard', title: 'Dashboard · TestiQ', loadComponent: () => import('./pages/dashboard').then((m) => m.Dashboard) },
  { path: 'projects', title: 'Projects · TestiQ', loadComponent: () => import('./pages/projects').then((m) => m.Projects) },
  { path: 'projects/:id', title: 'Project · TestiQ', loadComponent: () => import('./pages/project').then((m) => m.ProjectPage) },
  {
    path: 'p/:pid', canActivate: [(route) => { inject(CurrentProject).select(route.params['pid']); return true; }], canActivateChild: [inEdition],
    children: [
      { path: 'command-center', title: 'Command Center · TestiQ', loadComponent: () => import('./pages/command/command-center').then((m) => m.CommandCenter) },
      { path: 'requirements', title: 'Requirements · TestiQ', canActivate: [needs('requirement.view')], loadComponent: () => import('./pages/qa/requirements').then((m) => m.Requirements) },
      { path: 'requirements/:id', title: 'Requirement · TestiQ', canActivate: [needs('requirement.view')], loadComponent: () => import('./pages/qa/requirements').then((m) => m.RequirementPage) },
      { path: 'test-plans', title: 'Test plans · TestiQ', canActivate: [needs('plan.manage')], loadComponent: () => import('./pages/qa/plans').then((m) => m.Plans) },
      { path: 'test-plans/:id', title: 'Test plan · TestiQ', canActivate: [needs('plan.manage')], loadComponent: () => import('./pages/qa/plans').then((m) => m.PlanPage) },
      { path: 'test-cases', title: 'Test cases · TestiQ', loadComponent: () => import('./pages/qa/test-cases').then((m) => m.TestCases) },
      { path: 'test-cases/:id', title: 'Test case · TestiQ', loadComponent: () => import('./pages/qa/test-case').then((m) => m.TestCasePage) },
      { path: 'executions', title: 'Manual testing · TestiQ', loadComponent: () => import('./pages/qa/executions').then((m) => m.Executions) },
      { path: 'executions/:id', title: 'Test run · TestiQ', loadComponent: () => import('./pages/qa/execution').then((m) => m.ExecutionPage) },
      { path: 'defects', title: 'Defects · TestiQ', loadComponent: () => import('./pages/qa/defects').then((m) => m.Defects) },
      { path: 'defects/:id', title: 'Defect · TestiQ', loadComponent: () => import('./pages/qa/defects').then((m) => m.DefectPage) },
      { path: 'scripts', title: 'Automation scripts · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/scripts').then((m) => m.Scripts) },
      { path: 'framework', title: 'Test framework · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/framework').then((m) => m.FrameworkPage) },
      { path: 'scripts/:id', title: 'Script · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/scripts').then((m) => m.ScriptPage) },
      { path: 'api-automation', title: 'API automation · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/java/overview').then((m) => m.ApiAutomation) },
      { path: 'api-automation/runs/:id', title: 'API run · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/run').then((m) => m.RunPage) },
      { path: 'api-automation/endpoints/:id', title: 'Endpoint · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/java/endpoint').then((m) => m.ApiEndpoint) },
      { path: 'browser-runs', title: 'Browser testing · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/runs').then((m) => m.BrowserRuns) },
      { path: 'browser-runs/:id', title: 'Automated run · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/run').then((m) => m.RunPage) },
      ...SERVICE_KINDS.flatMap(([kind, name]) => [
        { path: `${kind}-tests`, title: `${name} testing · TestiQ`, data: { kind }, canActivate: [needs('automation.view')], loadComponent: () => import('./pages/services/collections').then((m) => m.Collections) },
        { path: `${kind}-tests/runs/:id`, title: `${name} test run · TestiQ`, canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/run').then((m) => m.RunPage) },
        { path: `${kind}-tests/:id`, title: `${name} tests · TestiQ`, canActivate: [needs('automation.view')], loadComponent: () => import('./pages/services/collection').then((m) => m.CollectionPage) },
      ]),
      { path: 'security', title: 'Security testing · TestiQ', canActivate: [needs('security.view')], loadComponent: () => import('./pages/security/security').then((m) => m.Security) },
      { path: 'security/scans/:id', title: 'Security scan · TestiQ', canActivate: [needs('security.view')], loadComponent: () => import('./pages/security/scan').then((m) => m.ScanPage) },
      { path: 'security/findings/:id', title: 'Finding · TestiQ', canActivate: [needs('security.view')], loadComponent: () => import('./pages/security/finding').then((m) => m.FindingPage) },
      { path: 'security-tests/runs/:id', title: 'Security scan · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/run').then((m) => m.RunPage) },
      { path: 'recordings/:id', title: 'Recorder · TestiQ', canActivate: [needs('automation.manage')], loadComponent: () => import('./pages/auto/recorder').then((m) => m.Recorder) },
      { path: 'application-map', title: 'Application Explorer · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/explorer').then((m) => m.Explorer) },
      { path: 'application-map/:id', title: 'Application map · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/auto/explorer').then((m) => m.MapPage) },
      { path: 'git', title: 'Git Intelligence · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/git/git').then((m) => m.GitPage) },
      ...['commits', 'pulls'].map((kind) => ({ path: `git/${kind}/:id`, title: 'Change · TestiQ', data: { kind }, canActivate: [needs('automation.view')], loadComponent: () => import('./pages/git/change').then((m) => m.ChangePage) })),
      { path: 'pipelines', title: 'CI/CD Pipelines · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/pipelines/pipelines').then((m) => m.Pipelines) },
      { path: 'pipelines/runs/:id', title: 'Pipeline run · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/pipelines/pipeline-run').then((m) => m.PipelineRunPage) },
      { path: 'pipelines/:id', title: 'Pipeline · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/pipelines/pipeline').then((m) => m.PipelinePage) },
      { path: 'schedules', title: 'Schedules · TestiQ', canActivate: [needs('automation.view')], loadComponent: () => import('./pages/pipelines/schedules').then((m) => m.Schedules) },
      { path: 'ai', title: 'AI Intelligence · TestiQ', canActivate: [needs('ai.use')], loadComponent: () => import('./pages/ai/ai').then((m) => m.AiPage) },
      { path: 'ai/:id', title: 'AI request · TestiQ', canActivate: [needs('ai.use')], loadComponent: () => import('./pages/ai/analysis').then((m) => m.AnalysisPage) },
      { path: 'ai-search', title: 'Search by meaning · TestiQ', canActivate: [needs('ai.use')], loadComponent: () => import('./pages/ai/ai').then((m) => m.AiSearch) },
      { path: 'ai-risk', title: 'What to test first · TestiQ', canActivate: [needs('ai.use')], loadComponent: () => import('./pages/ai/ai').then((m) => m.AiRisk) },
      { path: 'reports', title: 'Reports · TestiQ', loadComponent: () => import('./pages/qa/reports').then((m) => m.Reports) },
    ],
  },
  { path: 'notifications', title: 'Notifications · TestiQ', loadComponent: () => import('./pages/notifications').then((m) => m.NotificationsPage) },
  { path: 'settings/editors', title: 'Connected editors · TestiQ', loadComponent: () => import('./pages/editors').then((m) => m.Editors) },
  { path: 'settings/users', title: 'Users · TestiQ', canActivate: [needs('user.manage')], loadComponent: () => import('./pages/users').then((m) => m.Users) },
  { path: 'settings/audit', title: 'Audit log · TestiQ', canActivate: [needs('audit.view')], loadComponent: () => import('./pages/audit').then((m) => m.Audit) },
  { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
  { path: '**', redirectTo: 'dashboard' },
];
