// File: backend/src/main.ts
import 'reflect-metadata';
import { Logger, LogLevel } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import type { EnvironmentVariables } from './config/env.validation';

const LEVELS: LogLevel[] = ['error', 'warn', 'log', 'debug', 'verbose'];

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);
  const level = config.get('LOG_LEVEL', { infer: true });
  app.useLogger(LEVELS.slice(0, LEVELS.indexOf(level) + 1));

  configureApp(app);

  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  Logger.log(
    `ASSET HUB API listening on :${port}${config.get('SWAGGER_ENABLED', { infer: true }) ? ' — docs at /api/docs' : ''}`,
    'Bootstrap',
  );
}

void bootstrap();
