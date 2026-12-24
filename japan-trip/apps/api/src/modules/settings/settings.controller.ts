import { CURRENCIES, type Currency } from '@jtrip/shared-types';
import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CONFIG, type Config } from '../../config.js';
import { Db } from '../../common/db.js';
import { Doc } from '../../common/http.js';
import { MAX_UPLOAD_BYTES } from '../../common/storage.js';

@ApiTags('Application settings')
@Controller()
export class SettingsController {
  constructor(@Inject(CONFIG) private readonly config: Config, private readonly db: Db) {}

  @Get('settings')
  @Doc('Application settings the client needs', { public: true })
  settings() {
    return {
      currencies: (Object.keys(CURRENCIES) as Currency[]).map((code) => ({ code, ...CURRENCIES[code] })),
      defaults: { baseCurrency: 'THB', localCurrency: 'JPY', country: 'Japan' },
      maxUploadBytes: MAX_UPLOAD_BYTES,
      emailInvitations: Boolean(this.config.SMTP_URL),
    };
  }

  @Get('health')
  @Doc('Liveness and database check', { public: true })
  async health() {
    await this.db.pool.query('SELECT 1');
    return { status: 'ok' };
  }
}
