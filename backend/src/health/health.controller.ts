import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/auth.guard.js';
import { Db } from '../db/db.service.js';

@ApiTags('Health') @Public() @SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(private readonly db: Db) {}

  /** Succeeds only when the database answers. */
  @Get()
  async check(): Promise<{ status: string }> {
    await this.db.ping();
    return { status: 'ok' };
  }
}
