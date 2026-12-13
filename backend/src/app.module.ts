// File: backend/src/app.module.ts
import { Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ipTracker, userTracker } from './common/throttle/throttle-trackers';
import { AuditModule } from './common/audit/audit.module';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { WarehouseAccessGuard } from './common/guards/warehouse-access.guard';
import { EnvironmentVariables, validateEnv } from './config/env.validation';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { JwtAuthGuard } from './modules/auth/jwt-auth.guard';
import { CategoriesModule } from './modules/categories/categories.controller';
import { DepartmentsModule } from './modules/departments/departments.controller';
import { HealthModule } from './modules/health/health.module';
import { LocationsModule } from './modules/locations/locations.controller';
import { ProductsModule } from './modules/products/products.controller';
import { ReportsModule } from './modules/reports/reports.controller';
import { RolesModule } from './modules/roles/roles.module';
import { StockModule } from './modules/stock/stock.controller';
import { LotsModule } from './modules/lots/lots.controller';
import { AssetsModule } from './modules/assets/assets.controller';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { RepairsModule } from './modules/repairs/repairs.controller';
import { StorageModule } from './modules/storage/storage.service';
import { SuppliersModule } from './modules/suppliers/suppliers.controller';
import { SystemModule } from './modules/system/system.controller';
import { UnitsModule } from './modules/units/units.controller';
import { UsersModule } from './modules/users/users.module';
import { WarehousesModule } from './modules/warehouses/warehouses.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: ['.env'],
      validate: validateEnv,
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      // Per signed-in user (or IP without a token) and, more generously, per IP: see throttle-trackers.ts.
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => [
        { name: 'default', ttl: config.get('THROTTLE_TTL_MS', { infer: true }), limit: config.get('THROTTLE_LIMIT', { infer: true }), getTracker: userTracker },
        { name: 'ip', ttl: config.get('THROTTLE_TTL_MS', { infer: true }), limit: config.get('THROTTLE_IP_LIMIT', { infer: true }), getTracker: ipTracker },
      ],
    }),
    DatabaseModule,
    AuditModule,
    AuthModule,
    HealthModule,
    UsersModule,
    RolesModule,
    StorageModule,
    DepartmentsModule,
    WarehousesModule,
    LocationsModule,
    CategoriesModule,
    UnitsModule,
    SuppliersModule,
    ProductsModule,
    StockModule,
    LotsModule,
    SystemModule,
    AssetsModule,
    RepairsModule,
    NotificationsModule,
    ReportsModule,
  ],
  providers: [
    // Global guards run in this order: rate limit -> authentication -> permissions -> warehouse scope.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useClass: WarehouseAccessGuard },
  ],
})
export class AppModule implements OnApplicationShutdown {
  /** Runs after every provider closed (in-flight report job finished, database pool ended). */
  onApplicationShutdown(signal?: string): void {
    if (signal) new Logger('Shutdown').log(`Graceful shutdown complete (${signal})`);
  }
}
