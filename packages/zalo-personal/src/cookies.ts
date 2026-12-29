// Cookie của phiên Zalo Web: đủ phần của RFC 6265 mà Zalo dùng, chỉ nhận cookie của zalo.me và zaloapp.com (SSO).
export interface StoredCookie { name: string; value: string; domain: string; hostOnly: boolean; path: string; secure: boolean; /** ms; null là cookie phiên. */ expiresAt: number | null }

const inZalo = (d: string): boolean => d === 'zalo.me' || d.endsWith('.zalo.me') || d === 'zaloapp.com' || d.endsWith('.zaloapp.com');

export class CookieJar {
  #items: StoredCookie[];
  readonly #listeners = new Set<(revision: number) => void>();
  /** Tăng mỗi khi có cookie đổi: bên giữ phiên biết lúc nào phải lưu lại. */
  revision = 0;

  constructor(items: readonly StoredCookie[] = [], onChange?: (revision: number) => void) {
    this.#items = items.filter((c) => inZalo(c.domain)).map((c) => ({ ...c }));
    if (onChange !== undefined) this.#listeners.add(onChange);
  }

  /** Đăng ký nhận thông báo mỗi khi cookie thay đổi (xoay zpsid/zpw_sek...) để tự lưu snapshot tránh mất phiên khi crash. */
  onChange(fn: (revision: number) => void): () => void {
    this.#listeners.add(fn);
    return () => { this.#listeners.delete(fn); };
  }

  #bump(): void {
    this.revision++;
    for (const fn of this.#listeners) {
      try { fn(this.revision); } catch { /* lỗi ở listener lưu trữ không được làm hỏng luồng HTTP */ }
    }
  }

  /** Nhận một dòng Set-Cookie từ phản hồi của host. Sai dạng hoặc sai tên miền thì bỏ qua, như trình duyệt. */
  accept(host: string, line: string, now = Date.now()): void {
    const [pair = '', ...attrs] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq < 1) return;
    const c: StoredCookie = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: host.toLowerCase(), hostOnly: true, path: '/', secure: false, expiresAt: null };
    let maxAge: number | undefined;
    for (const a of attrs) {
      const i = a.indexOf('=');
      const key = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase();
      const value = i < 0 ? '' : a.slice(i + 1).trim();
      if (key === 'domain' && value !== '') {
        const d = value.replace(/^\./, '').toLowerCase();
        const h = host.toLowerCase();
        if (h !== d && !h.endsWith(`.${d}`)) return;
        c.domain = d;
        c.hostOnly = false;
      } else if (key === 'path' && value.startsWith('/')) c.path = value;
      else if (key === 'secure') c.secure = true;
      else if (key === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
      else if (key === 'expires') {
        const t = Date.parse(value);
        if (!Number.isNaN(t)) c.expiresAt = t;
      }
    }
    if (!inZalo(c.domain)) return;
    if (maxAge !== undefined) c.expiresAt = now + maxAge * 1000;
    const same = (o: StoredCookie): boolean => o.name === c.name && o.domain === c.domain && o.hostOnly === c.hostOnly && o.path === c.path;
    const old = this.#items.find(same);
    const gone = c.expiresAt !== null && c.expiresAt <= now;
    if (gone ? old === undefined : old !== undefined && old.value === c.value && old.expiresAt === c.expiresAt && old.secure === c.secure) return;
    this.#items = this.#items.filter((o) => !same(o));
    if (!gone) this.#items.push(c);
    this.#bump();
  }

  /** Xoá toàn bộ cookie trong jar (dùng sau khi logout). */
  clear(): void {
    if (this.#items.length === 0) return;
    this.#items = [];
    this.#bump();
  }

  header(url: URL, now = Date.now()): string {
    const host = url.hostname.toLowerCase();
    const secure = url.protocol === 'https:' || url.protocol === 'wss:';
    return this.#items
      .filter((c) => !c.secure || secure)
      .filter((c) => (c.hostOnly ? host === c.domain : host === c.domain || host.endsWith(`.${c.domain}`)))
      .filter((c) => c.path === '/' || url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : `${c.path}/`))
      .filter((c) => c.expiresAt === null || c.expiresAt > now)
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }

  /** Tên cookie còn hạn, để soi hình dạng mà không lộ giá trị. */
  names(now = Date.now()): { name: string; domain: string; expiresAt: number | null }[] {
    return this.#items.filter((c) => c.expiresAt === null || c.expiresAt > now).map(({ name, domain, expiresAt }) => ({ name, domain, expiresAt }));
  }

  /** Xuất danh sách cookie còn hạn để lưu trữ. */
  toJSON(now = Date.now()): StoredCookie[] {
    return this.#items.filter((c) => c.expiresAt === null || c.expiresAt > now).map((c) => ({ ...c }));
  }
}
