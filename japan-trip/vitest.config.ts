import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// swc emits the decorator metadata Nest's dependency injection reads.
const plugins = [swc.vite({ module: { type: 'es6' }, jsc: { target: 'es2022', parser: { syntax: 'typescript', decorators: true }, transform: { legacyDecorator: true, decoratorMetadata: true } } })];

export default defineConfig({
  test: {
    projects: [
      { plugins, test: { name: 'unit', include: ['packages/*/src/**/*.spec.ts', 'apps/api/src/**/*.spec.ts', 'apps/web/src/**/*.spec.ts'] } },
      { plugins, test: { name: 'integration', include: ['apps/api/test/**/*.int-spec.ts'], testTimeout: 30_000, hookTimeout: 60_000 } },
    ],
  },
});
