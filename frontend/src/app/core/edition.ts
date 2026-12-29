/**
 * Product edition.
 *
 * 'v1'   — primary edition: shows only the features chosen for v1 (the owner's
 *          decision of 2026-12-29). The advanced testing types are hidden from the
 *          menu and their URLs are blocked.
 * 'full' — shows every feature.
 *
 * This switch is fully reversible: change EDITION to 'full' and rebuild the frontend
 * to restore every feature. Nothing is deleted — the hidden features' code, routes,
 * backend and data all remain in place.
 */
export type Edition = 'v1' | 'full';

export const EDITION: Edition = 'v1';

/**
 * The main pages hidden in the v1 edition, by their exact route path. These are the
 * menu entries of the advanced testing types. Their nested detail pages (run, scan,
 * endpoint and change views, e.g. 'pipelines/runs/:id' or 'security/scans/:id') are
 * deliberately NOT listed, so links to them from kept features — the Command Center,
 * Notifications and Reports — keep working.
 *
 * Kept in v1: dashboard, command-center, projects, application-map, requirements,
 * test-plans, test-cases, executions (Manual Testing), scripts + framework
 * (Automation), browser-runs (Browser Testing), defects, reports, and the admin
 * pages Users and Audit log.
 */
const HIDDEN_V1 = new Set<string>([
  'android-tests',
  'api-tests',
  'api-automation',
  'database-tests',
  'performance-tests',
  'visual-tests',
  'security',
  'git',
  'pipelines',
  'schedules',
  'ai',
  'ai-search',
  'ai-risk',
]);

/** True when a section's main page (given as its exact route path, e.g. 'security') is hidden in the current edition. */
export function sectionHidden(section: string | undefined | null): boolean {
  if (EDITION !== 'v1' || !section) return false;
  return HIDDEN_V1.has(section);
}
