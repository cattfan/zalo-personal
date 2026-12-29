// Chạy lệnh thật trong tiến trình con: stdout chỉ có khung JSON-RPC, log ra stderr, stdin đóng là thoát với mã 0.
// Dùng mã nguồn khi Node tự bỏ kiểu TypeScript được (22.18+), không thì bản dựng dist (CI dựng trước khi chạy test).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const source = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const built = fileURLToPath(new URL('../dist/src/cli.js', import.meta.url));
const stripsTypes = Boolean((process.features as { typescript?: unknown }).typescript);
const entry: string[] | undefined = stripsTypes ? ['--conditions=source', source] : existsSync(built) ? [built] : undefined;

/** Môi trường sạch: không có ZALO_* của máy đang chạy test. */
function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ZALO_') && k !== 'NODE_OPTIONS') out[k] = v;
  return { ...out, ...extra };
}

interface Run { code: number | null; stdout: string; stderr: string }

// Mỗi tiến trình con phải nạp và bỏ kiểu cả thư viện: mất 1–3 s một mình, lâu hơn nhiều khi cả bộ test chạy song song.
const CHILD_TIMEOUT_MS = 25_000;
const TEST_TIMEOUT_MS = 30_000;

function run(args: string[], input: string[], extraEnv: Record<string, string> = {}, wantReplies = 0): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...(entry ?? []), ...args], { env: env(extraEnv), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`timed out; stderr: ${stderr}`)); }, CHILD_TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      // Đủ số trả lời thì đóng stdin như client MCP khi tắt.
      if (wantReplies > 0 && stdout.split('\n').filter((l) => l.trim() !== '').length >= wantReplies) child.stdin.end();
    });
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    for (const line of input) child.stdin.write(`${line}\n`);
    if (wantReplies === 0) child.stdin.end();
  });
}

describe.skipIf(entry === undefined)('zalo-personal-mcp command', () => {
  it('speaks MCP on stdout only, logs to stderr and exits 0 when stdin closes', async () => {
    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'cli-test', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'zalo_status', arguments: {} } },
    ].map((m) => JSON.stringify(m));
    const { code, stdout, stderr } = await run(['--read-only'], messages, { ZALO_SNAPSHOT_KEY: 'not-a-real-key' }, 3);
    expect(code).toBe(0);
    const frames = stdout.trim().split('\n').map((l) => JSON.parse(l) as { id: number; result: any });
    expect(frames.map((f) => f.id).sort()).toEqual([1, 2, 3]);
    expect(frames.every((f) => (f as { jsonrpc?: string }).jsonrpc === '2.0')).toBe(true);
    const tools = frames.find((f) => f.id === 2)?.result.tools as { name: string }[];
    expect(tools.map((t) => t.name)).not.toContain('zalo_send_text');
    const status = JSON.parse(frames.find((f) => f.id === 3)?.result.content[0].text as string);
    expect(status.account).toMatchObject({ id: 'default', state: 'not_configured' });
    expect(status.server.readOnly).toBe(true);
    expect(stderr).toContain('[zalo-personal-mcp] starting');
    expect(stderr).toContain('[zalo-personal-mcp] stopped');
    expect(`${stdout}${stderr}`).not.toContain('not-a-real-key');
  }, TEST_TIMEOUT_MS);

  it('prints its version and help without starting the server', async () => {
    const [version, help] = await Promise.all([run(['--version'], []), run(['--help'], [])]);
    expect([version.code, version.stdout]).toEqual([0, '0.1.0\n']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('ZALO_SNAPSHOT_DIR');
    expect(help.stdout).toContain('--read-only');
  }, TEST_TIMEOUT_MS);
});
