import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import type pg from 'pg';
import { z } from 'zod';
import { ConfigSchema } from '@onboarding/shared';
import { AdminGuard } from '../admin/admin.guard.js';
import { PG_POOL } from '../infra/infra.module.js';
import { inTransaction } from '../infra/transaction.js';

const SaveBody = z.object({ config: z.unknown(), baseVersion: z.number().int().positive() });

/** Versioned engine config (DESIGN s4.10). Saving adds a version; workflows pick it up at their next step. */
@Controller('admin')
@UseGuards(AdminGuard)
export class ConfigController {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  /** Newest first; the first one is live. */
  @Get('config')
  async versions() {
    const { rows } = await this.pool.query('SELECT version, config, created_at, created_by FROM config_versions ORDER BY version DESC LIMIT 50');
    return { items: rows };
  }

  @Get('cros')
  async cros() {
    const { rows } = await this.pool.query('SELECT id, name, is_lead FROM cros ORDER BY id');
    return { items: rows };
  }

  @Post('config')
  @HttpCode(200)
  async save(@Body() body: unknown) {
    const b = SaveBody.safeParse(body);
    if (!b.success) throw new BadRequestException(b.error.issues);
    const p = ConfigSchema.safeParse(b.data.config);
    if (!p.success) {
      throw new BadRequestException({
        message: 'Please fix the marked values',
        issues: p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const config = p.data;
    return inTransaction(this.pool, async (db) => {
      await db.query('LOCK TABLE config_versions IN SHARE ROW EXCLUSIVE MODE'); // one save at a time; readers are not blocked
      const live = await db.query<{ version: number }>('SELECT max(version) AS version FROM config_versions');
      if (live.rows[0]!.version !== b.data.baseVersion) {
        throw new ConflictException(`Someone saved v${live.rows[0]!.version} while you were editing. Reload to see it.`);
      }
      const croId = config.escalation.escalationContactCroId;
      if (croId !== null && !(await db.query('SELECT 1 FROM cros WHERE id = $1', [croId])).rowCount) {
        throw new BadRequestException({ message: 'Please fix the marked values', issues: [{ path: 'escalation.escalationContactCroId', message: 'unknown CRO' }] });
      }
      const { rows } = await db.query<{ version: number }>(
        `INSERT INTO config_versions (config, created_by) VALUES ($1, 'admin') RETURNING version`, [JSON.stringify(config)]);
      return rows[0]!;
    });
  }
}
