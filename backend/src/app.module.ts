import { Module, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AiController, AiSettingsController } from './ai/ai.controller.js';
import { Analyst } from './ai/analyst.js';
import { AiEngine } from './ai/engine.js';
import { Knowledge } from './ai/knowledge.js';
import { AuditController } from './audit/audit.controller.js';
import { AuditService } from './audit/audit.service.js';
import { AuthGuard } from './auth/auth.guard.js';
import { KeycloakAdmin } from './auth/keycloak-admin.js';
import { ProblemFilter } from './common/http.js';
import { ExplorerController } from './automation/explorer.controller.js';
import { JobStarter } from './automation/job-starter.js';
import { JobsController } from './automation/jobs.controller.js';
import { Live } from './automation/live.js';
import { JobQueue } from './automation/queue.js';
import { RunnerController } from './automation/runner.controller.js';
import { ScriptsController } from './automation/scripts.controller.js';
import { CONFIG, loadConfig } from './config.js';
import { Db } from './db/db.service.js';
import { EditorsController } from './editors/editors.controller.js';
import { GitController } from './git/git.controller.js';
import { GitService } from './git/git.service.js';
import { HealthController } from './health/health.controller.js';
import { Automatic } from './pipelines/automatic.js';
import { CiController } from './pipelines/ci.controller.js';
import { PipelinesController } from './pipelines/pipelines.controller.js';
import { PipelineService } from './pipelines/pipelines.service.js';
import { SchedulesController } from './pipelines/schedules.controller.js';
import { News } from './notifications/news.js';
import { NotificationsController } from './notifications/notifications.controller.js';
import { CommandCenterController } from './projects/command-center.controller.js';
import { ProjectsController } from './projects/projects.controller.js';
import { DefectsController } from './qa/defects.controller.js';
import { EvidenceController } from './qa/evidence.controller.js';
import { EvidenceStore } from './qa/evidence-store.js';
import { ExecutionsController } from './qa/executions.controller.js';
import { PlansController } from './qa/plans.controller.js';
import { ProjectScope } from './qa/project-scope.js';
import { ReportsController } from './qa/reports.controller.js';
import { RequirementsController } from './qa/requirements.controller.js';
import { TestCasesController } from './qa/test-cases.controller.js';
import { FrameworkController } from './framework/framework.controller.js';
import { ApiFrameworkController } from './api-framework/api-framework.controller.js';
import { AndroidAppsController, AppStore } from './services/android-apps.controller.js';
import { ServicesController } from './services/services.controller.js';
import { ScanStarter } from './security/scan-starter.js';
import { SecurityController } from './security/security.controller.js';
import { UsersController } from './users/users.controller.js';

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env['RATE_LIMIT_PER_MINUTE'] ?? 300) }])],
  controllers: [
    HealthController, UsersController, ProjectsController, NotificationsController, CommandCenterController, AuditController, RequirementsController, TestCasesController,
    PlansController, ExecutionsController, DefectsController, EvidenceController, ReportsController,
    ScriptsController, JobsController, RunnerController, ExplorerController, EditorsController, ServicesController, AndroidAppsController, FrameworkController, ApiFrameworkController,
    GitController, PipelinesController, SchedulesController, CiController, SecurityController,
    AiSettingsController, AiController,
  ],
  providers: [
    { provide: CONFIG, useFactory: loadConfig },
    Db, AuditService, KeycloakAdmin, ProjectScope, EvidenceStore, AppStore, AuthGuard, Live, JobQueue, JobStarter, ScanStarter, GitService, PipelineService, Automatic, News, AiEngine, Knowledge, Analyst,
    // Order matters: rate limiting runs before authentication.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: APP_PIPE, useValue: new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }) },
  ],
})
export class AppModule {}
