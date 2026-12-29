import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// Các gói trong workspace export mã nguồn TS qua điều kiện "source". Mọi gói mới ở packages/* và tooling/* (cli, mcp, bridge…)
// tự được chạy test khi có thư mục test/ với tệp *.test.ts, không cần sửa tệp này.
export default defineConfig({
  resolve: { conditions: ['source', ...defaultClientConditions] },
  ssr: { resolve: { conditions: ['source', ...defaultServerConditions] } },
  test: { include: ['packages/*/test/**/*.test.ts', 'tooling/*/test/**/*.test.ts'] },
});
