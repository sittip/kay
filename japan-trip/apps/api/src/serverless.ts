import type { Request, Response } from 'express';
import { createApp } from './app.setup.js';
import { loadConfig } from './config.js';

let server: Promise<(req: Request, res: Response) => void> | undefined;

/** Vercel entry point: one Nest instance per warm function. A failed start is retried on the next request. */
export default async function handler(req: Request, res: Response): Promise<void> {
  server ??= createApp(loadConfig()).then(async (app) => {
    await app.init();
    return app.getHttpAdapter().getInstance();
  });
  try {
    (await server)(req, res);
  } catch (e) {
    server = undefined;
    console.error(e);
    res.status(503).json({ statusCode: 503, code: 'STARTING', message: 'The service is starting. Try again in a moment' });
  }
}
