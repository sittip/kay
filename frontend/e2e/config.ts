// File: frontend/e2e/config.ts
export const E2E = {
  apiPort: 3100,
  webPort: 5174,
  get apiUrl() {
    return `http://localhost:${this.apiPort}`;
  },
  get webUrl() {
    return `http://localhost:${this.webPort}`;
  },
  supabaseUrl: 'http://supabase.e2e.test',
  jwtSecret: 'iams-e2e-secret-iams-e2e-secret-0123456789',
  password: 'Passw0rd!e2e',
  databaseUrl: process.env.E2E_DATABASE_URL ?? 'postgres://iams:iams_dev_password@localhost:5432/iams_e2e',
};
