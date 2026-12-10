// File: backend/jest.config.js
// unit:        *.spec.ts next to sources, no database needed
// integration: test/**/*.int-spec.ts, needs TEST_DATABASE_URL (a PostgreSQL 15+ server;
//              each test file creates and drops its own database)
const base = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  testEnvironment: 'node',
};

module.exports = {
  testTimeout: 120000, // integration tests create databases and run migrations
  projects: [
    { ...base, displayName: 'unit', rootDir: 'src', testRegex: '.*\\.spec\\.ts$' },
    {
      ...base,
      displayName: 'integration',
      rootDir: '.',
      testRegex: 'test/.*\\.int-spec\\.ts$',
    },
  ],
};
