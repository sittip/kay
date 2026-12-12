// File: backend/src/serverless.ts
// Entry point for serverless hosting (Vercel): one Nest app per function instance, created on the
// first request and reused while the instance stays warm. api/index.js re-exports `handler`.
// The long-running server (Docker) keeps using main.ts.
import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { LogLevel } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import type { EnvironmentVariables } from './config/env.validation';

type Listener = (req: IncomingMessage, res: ServerResponse) => void;

const LEVELS: LogLevel[] = ['error', 'warn', 'log', 'debug', 'verbose'];
let listener: Promise<Listener> | null = null;

async function createListener(): Promise<Listener> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  const config = app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);
  const level = config.get('LOG_LEVEL', { infer: true });
  app.useLogger(LEVELS.slice(0, LEVELS.indexOf(level) + 1));
  configureApp(app);
  await app.init();
  return app.getHttpAdapter().getInstance() as Listener;
}

export async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!listener) {
    listener = createListener().catch((err: unknown) => {
      listener = null; // retry on the next request instead of caching a failed boot
      throw err;
    });
  }
  const app = await listener;
  app(req, res);
}
