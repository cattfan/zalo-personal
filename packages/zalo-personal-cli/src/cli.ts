#!/usr/bin/env node
// Điểm vào của lệnh zalo-personal: nối process với runCli. Ctrl+C lần đầu dừng êm (xoá ảnh QR, lưu phiên, đóng kết nối), lần hai thoát ngay.
import process from 'node:process';
import { runCli } from './commands.ts';
import { EXIT } from './errors.ts';

const controller = new AbortController();
let interrupts = 0;
const onSignal = (): void => {
  interrupts++;
  if (interrupts > 1) process.exit(EXIT.interrupted);
  controller.abort();
};
const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
for (const s of signals) process.on(s, onSignal);
// Bên đọc đóng ống (vd: listen --ndjson | head -n 1): dừng êm thay vì văng lỗi EPIPE.
process.stdout.on('error', () => { controller.abort(); });

const code = await runCli(process.argv.slice(2), {
  stdout: process.stdout,
  stderr: process.stderr,
  env: process.env,
  cwd: process.cwd(),
  // Chỉ chạm tới process.stdin khi lệnh thật sự đọc (send --text -).
  stdin: { [Symbol.asyncIterator]: () => process.stdin[Symbol.asyncIterator]() },
  signal: controller.signal,
});

for (const s of signals) process.off(s, onSignal);
// Chờ stdout/stderr ghi hết (ống trên POSIX ghi bất đồng bộ) rồi mới thoát, kể cả khi lõi mạng còn giữ tay cầm nào.
const drain = (stream: NodeJS.WriteStream): Promise<void> => new Promise((resolve) => {
  if (stream.destroyed || !stream.writable) { resolve(); return; }
  stream.write('', () => { resolve(); });
});
await Promise.all([drain(process.stdout), drain(process.stderr)]);
process.exit(code);
