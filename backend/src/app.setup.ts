// File: backend/src/app.setup.ts
// HTTP pipeline shared by main.ts and the integration tests, so tests run the real configuration.
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AuditService } from './common/audit/audit.service';
import { accessLogMiddleware } from './common/context/access-log';
import { requestContextMiddleware } from './common/context/request-context';
import { AllExceptionsFilter } from './common/errors/all-exceptions.filter';
import { validationExceptionFactory } from './common/errors/validation-exception.factory';
import type { EnvironmentVariables } from './config/env.validation';

export const API_PREFIX = 'api/v1';
export const API_VERSION = '2.0.0';

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const swaggerConfig = new DocumentBuilder()
    .setTitle('ASSET HUB API')
    .setDescription(
      'Enterprise Inventory & Asset Management System — REST API.\n\n' +
        'Authenticate with a Supabase access token: `Authorization: Bearer <token>`. ' +
        'Errors are `{ statusCode, code, message, details?, requestId }`; `message` follows `Accept-Language` (th default, en).',
    )
    .setVersion(API_VERSION)
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    .build();
  return SwaggerModule.createDocument(app, swaggerConfig);
}

export function configureApp(app: INestApplication): void {
  const config = app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);

  if (config.get('TRUST_PROXY', { infer: true })) {
    // One reverse proxy / load balancer in front: req.ip becomes the client address (rate limit, audit).
    (app as NestExpressApplication).set('trust proxy', 1);
  }
  (app as NestExpressApplication).useBodyParser('json', { limit: config.get('BODY_LIMIT', { infer: true }) });
  (app as NestExpressApplication).useBodyParser('urlencoded', { limit: config.get('BODY_LIMIT', { infer: true }), extended: true });
  app.use(requestContextMiddleware);
  if (config.get('ACCESS_LOG', { infer: true })) app.use(accessLogMiddleware);
  app.use(helmet());
  const origins = config
    .get('CORS_ORIGINS', { infer: true })
    .split(',')
    .map((o: string) => o.trim())
    .filter(Boolean);
  app.enableCors({
    origin: origins,
    credentials: true,
    exposedHeaders: ['ETag', 'X-Request-Id', 'Content-Disposition', 'X-Export-Rows', 'X-Export-Truncated', 'X-Report-Rows', 'Idempotent-Replay'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Accept-Language', 'If-Match', 'X-Request-Id', 'Idempotency-Key'],
  });

  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalFilters(new AllExceptionsFilter(app.get(AuditService)));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
      exceptionFactory: validationExceptionFactory,
    }),
  );
  app.enableShutdownHooks();

  if (config.get('SWAGGER_ENABLED', { infer: true })) {
    SwaggerModule.setup('api/docs', app, buildOpenApiDocument(app), { jsonDocumentUrl: 'api/docs-json' });
  }
}
