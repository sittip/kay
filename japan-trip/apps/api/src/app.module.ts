import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Db } from './common/db.js';
import { ErrorFilter } from './common/errors.js';
import { Mailer } from './common/mailer.js';
import { Storage } from './common/storage.js';
import { CONFIG, type Config } from './config.js';
import { AuditController } from './modules/audit/audit.controller.js';
import { AuditService } from './modules/audit/audit.service.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { AuthGuard } from './modules/auth/auth.guard.js';
import { AuthService } from './modules/auth/auth.service.js';
import { TokenVerifier } from './modules/auth/token-verifier.js';
import { BudgetsController } from './modules/budgets/budgets.controller.js';
import { BudgetsRepository } from './modules/budgets/budgets.repository.js';
import { BudgetsService } from './modules/budgets/budgets.service.js';
import { CategoriesController } from './modules/categories/categories.controller.js';
import { CategoriesService } from './modules/categories/categories.service.js';
import { CurrencyController } from './modules/currency/currency.controller.js';
import { CurrencyService } from './modules/currency/currency.service.js';
import { DashboardController } from './modules/dashboard/dashboard.controller.js';
import { DashboardService } from './modules/dashboard/dashboard.service.js';
import { ExpensesController } from './modules/expenses/expenses.controller.js';
import { ExpensesRepository } from './modules/expenses/expenses.repository.js';
import { ExpensesService } from './modules/expenses/expenses.service.js';
import { InvitationsController } from './modules/invitations/invitations.controller.js';
import { InvitationsService } from './modules/invitations/invitations.service.js';
import { MembersController } from './modules/members/members.controller.js';
import { MembersService } from './modules/members/members.service.js';
import { NotificationsController } from './modules/notifications/notifications.controller.js';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { PaymentMethodsController } from './modules/payment-methods/payment-methods.controller.js';
import { PaymentMethodsService } from './modules/payment-methods/payment-methods.service.js';
import { ReportsController } from './modules/reports/reports.controller.js';
import { ReportsService } from './modules/reports/reports.service.js';
import { SettingsController } from './modules/settings/settings.controller.js';
import { BalancesRepository } from './modules/settlements/balances.repository.js';
import { SettlementsController } from './modules/settlements/settlements.controller.js';
import { SettlementsService } from './modules/settlements/settlements.service.js';
import { ShoppingController } from './modules/shopping/shopping.controller.js';
import { ShoppingService } from './modules/shopping/shopping.service.js';
import { TransportController } from './modules/transport/transport.controller.js';
import { TransportService } from './modules/transport/transport.service.js';
import { TripsController } from './modules/trips/trips.controller.js';
import { TripsRepository } from './modules/trips/trips.repository.js';
import { TripsService } from './modules/trips/trips.service.js';
import { UsersController } from './modules/users/users.controller.js';
import { UsersService } from './modules/users/users.service.js';
import { CashRepository } from './modules/wallets/cash.repository.js';
import { WalletsController } from './modules/wallets/wallets.controller.js';
import { WalletsService } from './modules/wallets/wallets.service.js';

/** One deployable with one folder per module under modules/. */
@Module({})
export class AppModule {
  static forRoot(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: config.RATE_LIMIT_PER_MINUTE }])],
      controllers: [
        AuthController, UsersController, TripsController, MembersController, InvitationsController, CategoriesController, PaymentMethodsController, BudgetsController, ExpensesController, CurrencyController,
        SettlementsController, WalletsController, ShoppingController, TransportController, DashboardController, ReportsController, NotificationsController, AuditController, SettingsController,
      ],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: APP_FILTER, useClass: ErrorFilter },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        Db, Storage, Mailer, TokenVerifier, AuthService, UsersService, TripsRepository, TripsService, MembersService, InvitationsService, CategoriesService, PaymentMethodsService, BudgetsRepository, BudgetsService,
        ExpensesRepository, ExpensesService, CurrencyService, BalancesRepository, SettlementsService, CashRepository, WalletsService, ShoppingService, TransportService, DashboardService, ReportsService, NotificationsService, AuditService,
      ],
    };
  }
}
