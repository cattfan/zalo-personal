// Mọi chữ CLI in ra đều đi qua đây: che bí mật lần cuối, bỏ ký tự điều khiển ở bảng cho người đọc, NDJSON một dòng một sự kiện.
/** Đủ phần của process.stdout mà CLI dùng; test đưa vào bộ đệm. */
export interface CliWriter { write(chunk: string): unknown }

/** Địa chỉ có tài khoản:mật khẩu (proxy) ở bất kỳ đâu trong chữ. */
const USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]*@/gi;
/** Ký tự điều khiển C0/C1 (gồm ESC của mã ANSI): tên Zalo do người khác đặt, không được điều khiển terminal. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
/** Bí mật ngắn hơn chừng này không che theo chuỗi (dễ trúng chữ thường); địa chỉ proxy vẫn được che theo dạng. */
const MIN_SECRET = 8;

export class Output {
  readonly #stdout: CliWriter;
  readonly #stderr: CliWriter;
  readonly #secrets = new Set<string>();
  #sorted: string[] = [];

  constructor(stdout: CliWriter, stderr: CliWriter) {
    this.#stdout = stdout;
    this.#stderr = stderr;
  }

  /** Thêm chuỗi không bao giờ được in (khoá, deviceId, cookie, mật khẩu proxy). */
  secret(...values: (string | undefined | null)[]): void {
    let changed = false;
    for (const v of values) {
      if (typeof v !== 'string') continue;
      for (const s of new Set([v, v.trim(), encodeURIComponent(v)])) {
        if (s.length >= MIN_SECRET && !this.#secrets.has(s)) {
          this.#secrets.add(s);
          changed = true;
        }
      }
    }
    if (changed) this.#sorted = [...this.#secrets].sort((a, b) => b.length - a.length);
  }

  redact(text: string): string {
    let s = text.replace(USERINFO, '$1***:***@');
    for (const secret of this.#sorted) if (s.includes(secret)) s = s.split(secret).join('***');
    return s;
  }

  /** Một dòng lên stdout. */
  line(text = ''): void { this.#stdout.write(`${this.redact(text)}\n`); }
  /** Một dòng lên stderr: tiến trình, gợi ý, lỗi. */
  note(text = ''): void { this.#stderr.write(`${this.redact(text)}\n`); }
  /** Kết quả JSON có thụt lề. */
  json(value: unknown): void { this.line(JSON.stringify(value, null, 2)); }
  /** Một sự kiện NDJSON: đúng một dòng, không xuống dòng bên trong. */
  event(value: unknown): void { this.line(JSON.stringify(value)); }
  /** Lỗi dạng JSON lên stderr. */
  jsonError(value: unknown): void { this.note(JSON.stringify(value)); }
}

/** Chữ do Zalo hoặc người khác đặt, trước khi in cho người đọc. */
export const plain = (v: unknown): string => (v === undefined || v === null ? '' : String(v)).replace(CONTROL, ' ');

const width = (s: string): number => [...s].length;

/** Bảng chữ: cột cuối không đệm (để tên dài hay có emoji không làm lệch cột trước). */
export function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const all = [header, ...rows].map((r) => r.map(plain));
  const widths = header.map((_, i) => Math.max(...all.map((r) => width(r[i] ?? ''))));
  return all.map((r) => r.map((cell, i) => (i === r.length - 1 ? cell : cell + ' '.repeat((widths[i] ?? 0) - width(cell)))).join('  ').trimEnd());
}

/** Giờ địa phương HH:MM:SS. */
export function clock(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
