// Dùng zalo-personal như một thư viện: chạy lệnh trong bộ nhớ (test, công cụ khác) thay vì sinh tiến trình con.
export { runCli, mainHelp, type CliIo } from './commands.ts';
export { CliError, describeError, EXIT, type ErrorReport } from './errors.ts';
export type { MessageEvent } from './events.ts';
export type { CliWriter } from './output.ts';
export { BIN, NAME, VERSION } from './version.ts';
