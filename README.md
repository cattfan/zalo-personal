<a id="readme-top"></a>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/hero-light.png">
  <img alt="zalo-personal: thư viện TypeScript cho Zalo Web, tầng mạng Rust BoringSSL chạy native, cô lập nhiều tài khoản, CLI, MCP server và cầu nối HTTP/Webhook" src="./docs/assets/hero-light.png" width="100%">
</picture>

<p align="center">
  <a href="https://github.com/cattfan/zalo-personal/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/cattfan/zalo-personal/actions/workflows/ci.yml/badge.svg"></a>
  <a href="./LICENSE"><img alt="Giấy phép MIT" src="https://img.shields.io/badge/license-MIT-171717?style=flat-square"></a>
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-171717?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Node.js 20.19+, Bun, Deno" src="https://img.shields.io/badge/runtime-Node%2020%2B%20%C2%B7%20Bun%20%C2%B7%20Deno-171717?style=flat-square">
  <img alt="Một phụ thuộc khi chạy" src="https://img.shields.io/badge/runtime%20deps-1-171717?style=flat-square">
</p>

<p align="center">
  <a href="#bắt-đầu-nhanh">Bắt đầu nhanh</a> &nbsp;·&nbsp;
  <a href="#đa-nền-tảng--hệ-sinh-thái">Đa nền tảng</a> &nbsp;·&nbsp;
  <a href="#kiến-trúc">Kiến trúc</a> &nbsp;·&nbsp;
  <a href="#bền-bỉ--vòng-đời-kết-nối">Bền bỉ</a> &nbsp;·&nbsp;
  <a href="#bảo-mật--cô-lập">Bảo mật</a> &nbsp;·&nbsp;
  <a href="#bề-mặt-api">API</a> &nbsp;·&nbsp;
  <a href="#kiểm-thử--chạy-thử-thực-tế">Kiểm thử</a>
  <br>
  <sub><b>Tiếng Việt</b> &nbsp;·&nbsp; <a href="./README.en.md">English</a></sub>
</p>

<br>

**zalo-personal** (`@nextstudio/zalo-personal`) nói chuyện trực tiếp với Zalo Web từ **Node.js 20+, Bun và Deno**: đăng nhập QR, quản lý phiên mã hoá AES-256-GCM sẵn có, đường nghe thời gian thực tự hồi phục và **209 hàm + 7 lớp** có kiểu chặt. Mọi kết nối đi qua tầng mạng Rust BoringSSL chạy native (`wreq-js`) nên nhìn từ máy chủ giống một trình duyệt desktop thật. Đi kèm sẵn **CLI**, **MCP server** (Claude Desktop, Cursor, Antigravity, OpenClaw) và **HTTP/Webhook/SSE bridge** (Python, Go, Rust, n8n, Docker).

Một bot trả lời tự động, trọn vẹn:

```ts
import { writeFileSync } from 'node:fs';
import { ZaloAccountClient, readDirectMessage, sendText } from '@nextstudio/zalo-personal';

const account = await ZaloAccountClient.create({ id: 'shop-1', browser: 'chrome', os: 'windows' });
await account.loginWithQr({ onQr: ({ png }) => writeFileSync('qr.png', Buffer.from(png, 'base64')) });

let clientId = Date.now();
await account.listen({
  onMessages(messages) {
    for (const msg of messages.map(readDirectMessage)) {
      if (msg === undefined || msg.fromMe || account.session === undefined) continue;
      sendText(
        account.session,
        { toId: msg.peerId, clientId: clientId++ },
        'Cảm ơn bạn! Shop sẽ trả lời ngay.',
      ).catch(console.error);
    }
  },
  onClosed: (kind, code) => console.log(`Đường nghe đóng: ${kind} (${code})`),
});
```

## Vì sao chọn zalo-personal

- **Lưu lượng chuẩn trình duyệt.** Rust `wreq` và BoringSSL (qua `wreq-js`) tái tạo đúng một bản Chrome, Edge, Firefox hoặc Safari: TLS ClientHello (JA3/JA4), thiết lập HTTP/2, thứ tự header, Client Hints và `Sec-Fetch-*`. WebSocket bắt tay bằng cùng vân tay BoringSSL và không lộ header điều hướng HTML. Không mở trình duyệt ẩn, không lộ vân tay OpenSSL của Node.
- **Đa runtime & đa nền tảng.** Chạy mượt trên **Node.js 20.19 / 22 / 24 / 26 LTS**, **Bun 1.5+** và **Deno 2.9+**, với 9 bản nhị phân BoringSSL dựng sẵn cho macOS (Intel & Apple Silicon), Linux (x64/arm64, glibc & Alpine musl), Windows (x64/arm64) và Android ARM64 (Termux).
- **Mỗi tài khoản một danh tính.** Mỗi `ZaloAccountClient` giữ cố định hồ sơ trình duyệt, `deviceId`, kho cookie, pool kết nối và proxy riêng. `ZaloAccountPool` chạy hàng trăm tài khoản trong cùng một tiến trình, ghim proxy bằng SHA-256 rendezvous hashing, giới hạn `maxAccountsPerProxy` và đổi proxy nóng `updateProxy` không đứt phiên.
- **Đường nghe tự hồi phục.** Lùi theo hàm mũ có jitter, xoay endpoint, làm mới phiên, watchdog đóng socket zombie (mã `4000`) và keep-alive. Khi phiên hoặc tài khoản proxy thật sự hết hạn, đường nghe dừng hẳn.
- **Sẵn hệ sinh thái tích hợp.** Dùng trực tiếp bằng TypeScript/JS, gọi từ dòng lệnh với **CLI** (`listen --ndjson`), cắm thẳng vào AI agent qua **MCP server** (`@nextstudio/zalo-personal-mcp`), hoặc nối với Python, Go, Rust, n8n và Docker qua **HTTP/Webhook/SSE bridge** (`@nextstudio/zalo-personal-bridge`).
- **Mặc định an toàn.** Allowlist tên miền ở từng bước chuyển hướng, lỗi không bao giờ chứa URL, cookie hay mật khẩu proxy, kho phiên mã hoá AES-256-GCM (`createEncryptedFileStore`) tích hợp sẵn và hộp kín WebAssembly không chạy JavaScript khi mở tin đồng bộ từ điện thoại.

## Đa nền tảng & hệ sinh thái

| Gói | Lệnh / Nhiệm vụ | Phụ thuộc ngoài | Dùng khi |
|---|---|---:|---|
| [`@nextstudio/zalo-personal`](./packages/zalo-personal) | Core SDK (209 hàm, 7 lớp, `createEncryptedFileStore`, `checkPlatformSupport`) | 1 (`wreq-js`) | Tích hợp trực tiếp vào ứng dụng Node.js, Bun hoặc Deno |
| [`@nextstudio/zalo-personal-cli`](./packages/zalo-personal-cli) | `zalo-personal` (`doctor`, `keygen`, `login`, `send`, `friends`, `groups`, `listen --ndjson`, `sync`, `logout`) | 0 | Quản trị từ terminal, cron job, ống dẫn Unix / `jq`, Termux |
| [`@nextstudio/zalo-personal-mcp`](./packages/zalo-personal-mcp) | `zalo-personal-mcp` (10 công cụ MCP + `zalo://status`, hỗ trợ `--read-only`) | 0 | Cắm vào Claude Desktop, Cursor, Antigravity, Windsurf, OpenClaw |
| [`@nextstudio/zalo-personal-bridge`](./packages/zalo-personal-bridge) | `zalo-personal-bridge` (HTTP REST, OpenAPI 3.1, SSE `/v1/events`, HMAC-SHA256 Webhook) | 0 | Gọi từ Python, Go, Rust, PHP, Java, C#, n8n, Make hoặc Docker |
| [`@nextstudio/zalo-personal-sim`](./tooling/zalo-personal-sim) | Máy chủ Zalo Web và điện thoại giả lập trong bộ nhớ | 0 | Viết test cho ứng dụng mà không cần tài khoản thật |

| Runtime / Hệ điều hành | Hỗ trợ | Ghi chú |
|---|---|---|
| **Node.js 22.15+ / 24 LTS / 26** | Đầy đủ | Bao gồm `zstd` gốc cho `syncFromPhone` và `await using` |
| **Node.js 20.19+ / 22.0–22.14** | Đầy đủ (trừ `syncFromPhone`) | Tự nhận thiếu `zstd` ở lúc gọi, các API còn lại chạy bình thường |
| **Bun 1.5+ & Deno 2.9+** | Đầy đủ | Đã kiểm chứng bộ test & smoke test trên CI |
| **macOS · Linux (glibc & Alpine musl) · Windows · Android ARM64** | 9 target BoringSSL dựng sẵn | Gọi `checkPlatformSupport()` hoặc `zalo-personal doctor` để kiểm tra máy chạy |

Ví dụ cấu hình sẵn nằm trong [`examples/`](./examples): [Claude Desktop MCP](./examples/mcp-claude-desktop.json), [Cursor MCP](./examples/mcp-cursor.json), [n8n Webhook Auto-Reply](./examples/n8n-webhook-workflow.json), [Python client](./examples/python-bridge-client.py), [Go client](./examples/go-bridge-client.go) và triển khai container qua [`Dockerfile`](./Dockerfile) + [`docker-compose.yml`](./docker-compose.yml).

## Kiến trúc

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-light.svg">
  <img alt="Sơ đồ kiến trúc: ứng dụng điều khiển ZaloAccountPool; mỗi ZaloAccountClient có ZaloHttp, CookieJar, ReconnectingListener, đường ra wreq-js và proxy cố định riêng, nói chuyện với Zalo Web qua HTTPS, WSS và CDN đồng bộ" src="./docs/assets/architecture-light.svg" width="100%">
</picture>

Mỗi tài khoản nằm trong một ranh giới riêng gồm hồ sơ, `deviceId`, `CookieJar`, pool `wreq-js` và proxy cố định, áp dụng cho cả HTTPS lẫn WSS. Pool chỉ dùng chung tài nguyên công khai: phiên bản API của Zalo Web và mô-đun WebAssembly dùng khi đồng bộ từ điện thoại.

## Bắt đầu nhanh

Yêu cầu **Node.js 20.19+** (khuyến nghị Node 22/24 LTS), **Bun 1.5+** hoặc **Deno 2.9+**, cùng **pnpm 12** khi build từ mã nguồn.

```bash
git clone https://github.com/cattfan/zalo-personal.git
cd zalo-personal
pnpm install
pnpm build
```

Trong `package.json` của ứng dụng, trỏ tới gói vừa build (dùng `link:` với pnpm hoặc `file:` với npm; sau khi phát hành npm thì chỉ cần cài `@nextstudio/zalo-personal`):

```json
{
  "type": "module",
  "dependencies": {
    "@nextstudio/zalo-personal": "link:../zalo-personal/packages/zalo-personal"
  }
}
```

Tạo khoá 32 byte ngẫu nhiên để niêm phong phiên trên đĩa:

```bash
node -e "import('./packages/zalo-personal/dist/src/index.js').then((m) => console.log('ZALO_SNAPSHOT_KEY=' + m.generateSnapshotKey()))"
```

### 1 · Một tài khoản

Quét QR một lần, lưu phiên mã hoá AES-256-GCM bằng `createEncryptedFileStore` tích hợp sẵn, rồi trả lời mọi tin nhắn 1-1.

**`single.ts`**

```ts
import { writeFileSync } from 'node:fs';
import {
  createEncryptedFileStore,
  isAuthError,
  readDirectMessage,
  sendText,
  ZaloAccountClient,
  type QrLoginEvents,
} from '@nextstudio/zalo-personal';

const store = createEncryptedFileStore({
  dir: './.zalo-snapshots',
  key: process.env.ZALO_SNAPSHOT_KEY ?? '',
});

const qr: QrLoginEvents = {
  // Ảnh PNG là chìa khoá đăng nhập: chỉ đưa cho chủ tài khoản, không ghi log, không lưu lâu.
  onQr: ({ png, second }) => {
    writeFileSync('qr.png', Buffer.from(png, 'base64'));
    console.log(second ? 'Zalo cần quét lần hai: qr.png đã được cập nhật.' : 'Mở Zalo trên điện thoại và quét qr.png.');
  },
  onScanned: ({ name }) => console.log(`${name} đã quét. Bấm xác nhận trên điện thoại.`),
};

const saved = await store.load('shop-1');
const account = saved
  ? await ZaloAccountClient.fromSnapshot(saved, { onSnapshotChange: store.save })
  : await ZaloAccountClient.create({ id: 'shop-1', browser: 'chrome', os: 'windows', onSnapshotChange: store.save });

if (saved === undefined) await account.loginWithQr(qr);

// Cookie đã lưu thường vẫn dùng được. Zalo từ chối thì quét lại một lần.
await account.openSession().catch(async (error: unknown) => {
  if (!isAuthError(error)) throw error;
  await account.loginWithQr(qr);
  return account.openSession();
});

let clientId = Date.now();

async function reply(toId: string, text: string): Promise<void> {
  // Lấy phiên ngay lúc gửi: đường nghe có thể vừa làm mới nó.
  const session = account.session ?? (await account.openSession());
  await sendText(session, { toId, clientId: clientId++ }, text);
}

await account.listen(
  {
    onReady: () => console.log('Đang nghe.'),
    onMessages(messages) {
      for (const msg of messages.map(readDirectMessage)) {
        if (msg === undefined || msg.fromMe) continue;
        reply(msg.peerId, 'Cảm ơn bạn! Shop sẽ trả lời ngay.').catch(console.error);
      }
    },
    onClosed: (kind, code) => console.log(`Đường nghe đóng: ${kind} (${code})`),
  },
  { onSessionExpired: () => console.warn('Phiên đã hết hạn. Chạy lại để quét QR mới.') },
);

// close() dừng đường nghe, lưu snapshot cuối cùng và giải phóng đường ra mạng.
process.once('SIGINT', () => {
  account.close().catch(console.error);
});
```

`createEncryptedFileStore` mã hoá mỗi tài khoản thành một tệp `<id>.snapshot` theo định dạng `ZPS1` (AES-256-GCM, ràng `id` vào AAD, ghi nguyên tử `0o600` + `fsync`, chặn path traversal và tên thiết bị đặc biệt của Windows).

### 2 · Nhiều tài khoản trên một máy chủ

Khôi phục các tài khoản đã lưu, đăng nhập tài khoản mới, rồi nối tất cả với số kết nối song song có giới hạn.

**`pool.ts`**

```ts
import { writeFileSync } from 'node:fs';
import {
  createEncryptedFileStore,
  readDirectMessage,
  sendText,
  ZaloAccountPool,
} from '@nextstudio/zalo-personal';

const store = createEncryptedFileStore({
  dir: './.zalo-snapshots',
  key: process.env.ZALO_SNAPSHOT_KEY ?? '',
});

const pool = new ZaloAccountPool({
  proxies: ['socks5h://user:pass@proxy-1.example:1080', 'socks5h://user:pass@proxy-2.example:1080'],
  maxAccountsPerProxy: 5,
  profileOptions: { families: ['chrome', 'edge'], os: ['windows', 'macos'] },
  maxConcurrentConnects: 3,
  onSnapshotChange: store.save,
});

for (const id of ['shop-1', 'shop-2', 'shop-3']) {
  const snapshot = await store.load(id);
  if (snapshot !== undefined) {
    await pool.restore(snapshot); // giữ nguyên hồ sơ, deviceId, proxy và cookie của lần trước
  } else {
    const account = await pool.add({ id }); // danh tính mới; proxy được ghim bằng rendezvous hashing
    await account.loginWithQr({ onQr: ({ png }) => writeFileSync(`${id}-qr.png`, Buffer.from(png, 'base64')) });
  }
}

let clientId = Date.now();

const { ok, failed } = await pool.connectAll(
  (account) => ({
    onMessages(messages) {
      const session = account.session;
      if (session === undefined) return;
      for (const msg of messages.map(readDirectMessage)) {
        if (msg === undefined || msg.fromMe) continue;
        sendText(
          session,
          { toId: msg.peerId, clientId: clientId++ },
          'Cảm ơn bạn! Shop sẽ trả lời ngay.',
        ).catch(console.error);
      }
    },
    onClosed: (kind, code) => console.log(`[${account.id}] đóng: ${kind} (${code})`),
  }),
  (account) => ({ onSessionExpired: () => console.warn(`[${account.id}] cần quét QR đăng nhập lại`) }),
);

console.log(`đã nối ${ok.length}, lỗi ${failed.length}`, pool.stats());

process.once('SIGTERM', () => {
  pool.closeAll().catch(console.error);
});
```

`pool.stats()` đếm tài khoản theo trạng thái đường nghe và theo proxy, mật khẩu proxy đã được che. `connectAll` gom lỗi của từng tài khoản vào `failed` và không bao giờ reject chỉ vì một tài khoản.

### 3 · Chạy bằng CLI, MCP Server hoặc Docker Bridge

```bash
# Kiểm tra runtime, BoringSSL và tạo khoá mã hoá bằng CLI
node packages/zalo-personal-cli/dist/src/cli.js doctor
node packages/zalo-personal-cli/dist/src/cli.js keygen

# Đăng nhập và nghe tin nhắn ra luồng NDJSON để nối với jq / Python / Go
ZALO_SNAPSHOT_KEY="<key>" node packages/zalo-personal-cli/dist/src/cli.js login --account shop-1
ZALO_SNAPSHOT_KEY="<key>" node packages/zalo-personal-cli/dist/src/cli.js listen --account shop-1 --ndjson

# Chạy cầu nối HTTP REST + HMAC Webhook + SSE bằng Docker Compose (n8n / Python / Go)
docker compose up -d --build
```

<details>
<summary><b>Công thức khác</b>: điều nhịp tuỳ chọn · đồng bộ tin cũ từ điện thoại · kiểm tra nền tảng</summary>

<br>

**Điều nhịp.** Không truyền `Pace` thì không lệnh nào bị chặn. Trần đếm theo người chứ không theo lệnh: một lệnh chạm tới mười người tốn mười lượt.

```ts
import { createPace, findUserByPhone, sendFriendRequest, type ZaloSession } from '@nextstudio/zalo-personal';

// Tuỳ chọn, mỗi tài khoản một bộ. Vượt trần thì ném `rate_limited` trước khi có gì tới Zalo.
const pace = createPace({
  minDelayMs: 3_000,
  maxDelayMs: 8_000,
  limits: {
    find_user: { max: 30, windowMs: 60 * 60_000 },
    friend_request: { max: 20, windowMs: 24 * 60 * 60_000 },
  },
});

export async function connectByPhone(session: ZaloSession, phone: string): Promise<boolean> {
  const user = await findUserByPhone(session, pace, phone); // undefined: không có tài khoản, hoặc người đó tắt tìm bằng số điện thoại
  if (user === undefined) return false;
  await sendFriendRequest(session, pace, user.id, 'Chào bạn! Mình là shop bạn vừa liên hệ.');
  return true;
}
```

**Tin cũ từ điện thoại.** Lấy những hội thoại cũ hơn phần máy chủ còn giữ, giống nút "Đồng bộ tin nhắn" của Zalo Web. Dữ liệu được mã hoá trên điện thoại và thư viện mở nó trong hộp kín WebAssembly (cần `zstd` gốc: Node 22.15+, Node 24/26, Bun hoặc Deno).

```ts
import { downloadMedia, parseMessage, readDirectMessage, readGroupMessage, type ZaloAccountClient } from '@nextstudio/zalo-personal';

// Cần đường nghe đang chạy (account.listen) và chủ tài khoản bấm đồng ý trên điện thoại.
export async function importPhoneHistory(account: ZaloAccountClient): Promise<void> {
  const result = await account.syncFromPhone({
    from: 0, // mọi tin điện thoại còn giữ
    onStatus: (status) => console.log('điện thoại:', status),
    onProgress: (p) => console.log(`[${p.phase}] ${p.conversationsDone}/${p.conversationsTotal} hội thoại · ${p.messagesSynced} tin`),
    async onMessages(conversation, messages) {
      for (const raw of messages) {
        const msg = conversation.group ? readGroupMessage(raw) : readDirectMessage(raw);
        if (msg === undefined) continue;
        const parsed = parseMessage(msg);
        if (parsed.kind === 'photo' && parsed.url !== undefined) {
          // Tự động đổi ảnh /jxl/ từ Zalo Mobile sang bản /jpg/ chuẩn cho trình duyệt & Vision AI
          const media = await downloadMedia(account, parsed.url);
          console.log(conversation.threadId, media.contentType, media.bytes.byteLength);
        }
      }
    },
  });
  console.log(result); // { conversations, messages, unsent, unresolved, failed }
}
```

**Kiểm tra nền tảng lúc khởi động.**

```ts
import { checkPlatformSupport } from '@nextstudio/zalo-personal';

const support = checkPlatformSupport();
console.log(support.runtime.runtime, support.target, support.boringSslReady);
if (support.notes.length > 0) console.warn(support.notes.join('\n'));
```

</details>

## Bền bỉ & vòng đời kết nối

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/lifecycle-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/lifecycle-light.svg">
  <img alt="Vòng đời đường nghe: idle, connecting, ready, reconnecting có lùi và làm mới phiên, rồi expired khi lỗi xác thực hoặc closed khi dừng" src="./docs/assets/lifecycle-light.svg" width="100%">
</picture>

`account.listen()` chạy một `ReconnectingListener`, luôn giữ đúng một WebSocket đang sống cho mỗi tài khoản. Callback của bạn có ném lỗi thì lỗi được chuyển sang `onCallbackError`, còn vòng nối lại vẫn chạy tiếp.

| Trạng thái | Ý nghĩa |
|---|---|
| `idle` | Đã tạo, chưa chạy |
| `connecting` | Đang mở socket; chờ khung khoá đầu tiên tối đa 20 giây |
| `ready` | Đang sống. Keep-alive khoảng 4 phút một lần (±20 %) |
| `reconnecting` | Đang chờ lùi trước khi thử endpoint kế tiếp |
| `expired` | Phiên hoặc tài khoản proxy bị từ chối. Dừng hẳn và gọi `onSessionExpired` |
| `closed` | Do bạn dừng, chạm `maxAttempts`, hoặc Zalo Web được mở ở nơi khác |

| Tuỳ chọn | Mặc định | Tác dụng |
|---|---|---|
| `baseDelayMs` · `maxDelayMs` | 1 s · 60 s | Khoảng lùi |
| `factor` · `jitter` | 2 · ±35 % | Hệ số tăng mỗi lần, độ lệch ngẫu nhiên |
| `stableAfterMs` | 60 s | Chỉ đặt lại số lần thử khi kết nối giữ được chừng này |
| `refreshAfterAttempts` | 3 | Mở lại phiên sau mỗi N lần hỏng, và luôn mở lại sau `kicked` |
| `reconnectOnDuplicate` | `false` | Có giành lại đường nghe từ tab Zalo Web khác hay không |
| `listenerOptions.staleTimeoutMs` | 2 × ping + 15 s | Socket im lặng quá lâu bị đóng ép với mã `4000` |

Lỗi là `ZaloWebError` với `code` ổn định, kèm `zaloCode`, `httpStatus` hoặc `transportCause` khi có. Bốn hàm phân loại:

| Hàm | Đúng khi | Cách xử lý thường gặp |
|---|---|---|
| `isAuthError` | `not_logged_in`, mã Zalo `102`, HTTP `401` / `403` | Quét QR mới |
| `isProxyError` | `bad_proxy`, `proxy_failed`, `proxy_auth` (407) | Đổi proxy |
| `isRateLimitedError` | Mã Zalo `221`, HTTP `429`, trần của `Pace` | Giãn nhịp |
| `isRetryableError` | `network`, `timeout`, `proxy_failed`, HTTP `429` / `502` / `503` / `504` | Thử lại có lùi |

Proxy chết có thể đổi ngay khi tài khoản đang chạy. `setProxy` và `pool.updateProxy` dựng đường ra mạng mới nhưng giữ nguyên kho cookie, hồ sơ và `deviceId`:

```ts
import { isProxyError, sendText, type ZaloAccountClient, type ZaloAccountPool } from '@nextstudio/zalo-personal';

const SPARE_PROXY = 'socks5h://user:pass@proxy-3.example:1080';

export async function sendOrSwapProxy(
  pool: ZaloAccountPool,
  account: ZaloAccountClient,
  toId: string,
  text: string,
): Promise<void> {
  const session = account.session ?? (await account.openSession());
  try {
    await sendText(session, { toId, clientId: Date.now() }, text);
  } catch (error) {
    if (!isProxyError(error)) throw error;
    // Dựng đường ra mạng mới qua proxy dự phòng, giữ nguyên cookie, hồ sơ và deviceId. Đường nghe đang chạy sẽ nối lại qua đường mới.
    await pool.updateProxy(account.id, SPARE_PROXY);
    await sendText(session, { toId, clientId: Date.now() }, text);
  }
}
```

## Bảo mật & cô lập

| Ranh giới | Phạm vi | Bảo đảm |
|---|---|---|
| Hồ sơ trình duyệt · `deviceId` | Từng tài khoản | Cố định suốt vòng đời tài khoản, lưu trong snapshot |
| `CookieJar` | Từng tài khoản | Chỉ nhận cookie của `zalo.me` và `zaloapp.com`; tôn trọng `Secure`, host-only, `Path` và hạn dùng |
| TLS · HTTP/2 · WebSocket | Từng tài khoản | Đường ra `wreq-js` riêng, mặc định 16 kết nối; `close()` đóng mọi socket |
| Proxy | Từng tài khoản | HTTPS và WSS đi chung một đường; mật khẩu được che trong `stats()` và `proxyRedacted` |
| Snapshot trên đĩa | Từng tài khoản | AES-256-GCM (`ZPS1`), ràng `id` vào AAD, quyền `0o600`, xoá đệm bản rõ sau khi niêm phong |
| Phiên bản API · bytes WASM | Dùng chung trong pool | Chỉ tài nguyên công khai, không cookie, không dữ liệu người dùng |

- **Allowlist tên miền.** `zaloUrl` kiểm tra mọi request và từng bước chuyển hướng trước khi gắn bất kỳ cookie nào. Chỉ cho `https:` và `wss:`, không cổng riêng, không thông tin đăng nhập trong URL, và chỉ tới `zalo.me`, `zaloapp.com`, `zadn.vn`, `zdn.vn`, `dlfl.vn`, `dlfl.me`, `dlmd.me`, `z-cdn.me` cùng các tên miền con. Tối đa 8 lần chuyển hướng, phản hồi API tối đa 12 MiB.
- **Lỗi mang mã, không mang bí mật.** Không `ZaloWebError` nào chứa URL, query string, cookie, `deviceId` hay mật khẩu proxy. Host bị chặn chỉ được ghi dạng `scheme://host`.
- **Hộp kín WebAssembly.** Mô-đun đồng bộ của Zalo Web chỉ có bộ nhớ riêng và một nguồn số ngẫu nhiên: không mạng, không tệp, không biến môi trường, không `process`, không cookie. Thư viện không bao giờ chạy đoạn JavaScript mà mô-đun trả ra.
- **Chính sách bảo mật.** Xem thêm [`SECURITY.md`](./SECURITY.md) khi báo cáo lỗ hổng.

## Bề mặt API

Gốc gói `@nextstudio/zalo-personal` xuất **209 hàm**, **7 lớp** và **5 hằng số**, có kiểu chặt dưới `strict` và `noUncheckedIndexedAccess`.

| Nhóm | Số export | Tiêu biểu |
|---|---:|---|
| Tài khoản & phiên | 8 | `ZaloAccountClient`, `ZaloAccountPool`, `createEncryptedFileStore`, `generateSnapshotKey`, `loginWithQr`, `openSession`, `logout` |
| Đường ra mạng, danh tính & runtime | 19 | `createBrowserTransport`, `createBrowserProfile`, `randomBrowserProfile`, `detectRuntime`, `checkPlatformSupport`, `ZaloHttp`, `CookieJar` |
| Thời gian thực | 6 | `ZaloListener`, `ReconnectingListener`, `readDirectMessage`, `readGroupMessage`, `messageRef` |
| Gửi tin | 15 | `sendText`, `sendPhoto`, `sendFile`, `sendGif`, `sendSticker`, `sendVoice`, `sendVideo`, `sendLink` |
| Thao tác trên tin | 6 | `react`, `recallMessage`, `deleteMessage`, `markSeen`, `markDelivered`, `sendTyping` |
| Lịch sử | 6 | `readGroupHistory`, `readGroupCloudHistory`, `syncFromPhone`, `loadSyncCrypto` |
| Liên hệ & mở rộng kết nối | 39 | `listFriends`, `readProfiles`, `findUserByPhone`, `sendFriendRequest`, `createGroup`, `createPace` |
| Nhóm & bảng tin | 41 | `readGroups`, `readGroupMembers`, `updateGroupSettings`, `createPoll`, `createReminder`, `createNote` |
| Hộp thư & tài khoản | 33 | `setPinned`, `setMuted`, `setArchived`, `writeLabels`, `readOwnProfile`, `updateSetting` |
| Công cụ bán hàng | 25 | `addQuickMessage`, `createAutoReply`, `createProduct`, `listBankAccounts`, `sendBankCard` |
| Sticker & GIF | 12 | `searchStickers`, `suggestStickers`, `searchGifs`, `listTrendingGifs` |
| Lỗi | 6 | `ZaloWebError`, `isAuthError`, `isProxyError`, `isRateLimitedError`, `isRetryableError` |

Danh sách export đầy đủ nằm ở [`packages/zalo-personal/src/index.ts`](./packages/zalo-personal/src/index.ts), kèm tài liệu theo nhóm ở [`docs/api-reference.md`](./docs/api-reference.md).

## Kiểm thử & chạy thử thực tế

```bash
pnpm test                              # 507 test trong 24 tệp (SDK + CLI + MCP + Bridge + Simulator)
pnpm typecheck                         # kiểm tra kiểu chặt toàn bộ monorepo
pnpm spike --gia-lap                   # kịch bản chạy thử thực tế trên bộ giả lập (hoặc --sim)
node scripts/check-runtime-smoke.mjs   # smoke test chạy giống nhau trên Node 20+, Bun và Deno
node scripts/check-readme-snippets.mjs # biên dịch kiểm tra toàn bộ ví dụ TypeScript trong README
pnpm spike                             # chạy trên tài khoản phụ thật: quét QR rồi làm theo hướng dẫn
pnpm spike --browser firefox --os linux --proxy socks5h://user:pass@host:1080
```

Bộ giả lập trong `tooling/zalo-personal-sim` là máy chủ Zalo Web và điện thoại chạy trong bộ nhớ. Nó cắm vào qua `ZaloTransport`, không mở cổng mạng nào, và phục vụ lệnh dịch vụ có mã hoá, khung WebSocket cùng các lượt đồng bộ từ điện thoại. Kịch bản `spike` không lưu cookie, nội dung tin hay mã người dùng; chỉ ghi hình dạng JSON vào `.verify/zalo-spike/` và luôn đăng xuất khi kết thúc.

Lần chạy thật gần nhất trên tài khoản phụ (`chrome_149` trên Windows qua `wreq-js`, Zalo Web API bản 700):

| Hạng mục | Kết quả |
|---|---|
| Đăng nhập QR, kể cả vòng quét lần hai Zalo đòi | Đạt |
| Mở lại phiên bằng cookie đã lưu · đăng xuất | Đạt |
| Đường nghe WebSocket | 30 phút, 0 khung hỏng |
| Lệnh chỉ đọc | 10 / 10 |
| Tin nhắn và sự kiện 1-1 | 16 / 16 |
| Tin nhóm, nhắc tên và lịch sử nhóm | Đạt |
| Báo đã nhận, đã xem | Đạt |
| Mô-đun WebAssembly đồng bộ | Tải được từ `chat.zalo.me` |
| `syncFromPhone` | Đã sửa sau lần chạy đó; còn chờ một lần chạy thật |
| Kết bạn, ghi cài đặt, ngân hàng | Chỉ chạy trên giả lập, có chủ đích |

<details>
<summary><b>Cấu trúc kho mã</b></summary>

<br>

```text
zalo-personal/
├── packages/
│   ├── zalo-personal/          Core SDK (@nextstudio/zalo-personal)
│   ├── zalo-personal-cli/      CLI (zalo-personal)
│   ├── zalo-personal-mcp/      MCP stdio server (Claude Desktop, Cursor, Antigravity, OpenClaw)
│   └── zalo-personal-bridge/   HTTP REST + OpenAPI 3.1 + HMAC Webhook + SSE bridge
├── tooling/zalo-personal-sim/  máy chủ và điện thoại giả lập, test tích hợp, kịch bản spike
├── examples/                   ví dụ TypeScript, MCP, n8n, Python và Go
├── scripts/                    smoke test đa runtime & kiểm tra mã ví dụ README
├── docs/                       tài liệu API và sơ đồ Archify
└── assets/logo/                bộ nhận diện Next Studio
```

</details>

## Lưu ý sử dụng

zalo-personal là dự án độc lập. Dự án không liên kết với, không được bảo trợ hay hỗ trợ bởi Zalo hoặc đơn vị sở hữu Zalo. Thư viện gọi cùng các endpoint mà Zalo Web dùng, và các endpoint này có thể đổi bất cứ lúc nào mà không báo trước. Zalo có thể đăng xuất, hạn chế hoặc khoá những tài khoản mà họ cho là chạy tự động. Hãy phát triển trên tài khoản phụ, giữ cố định hồ sơ, `deviceId` và proxy của từng tài khoản, và tuân thủ điều khoản của Zalo cùng pháp luật nơi bạn hoạt động, kể cả việc có sự đồng ý của người bạn nhắn tin.

## Đóng góp & giấy phép

Xem [`CONTRIBUTING.md`](./CONTRIBUTING.md), [`CHANGELOG.md`](./CHANGELOG.md) và [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).

[MIT](./LICENSE) © 2026 cattfan

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/logo/png/lockup-on-dark@4x.png">
    <source media="(prefers-color-scheme: light)" srcset="./assets/logo/png/lockup-on-light@4x.png">
    <img alt="Next Studio" src="./assets/logo/png/lockup-on-light@4x.png" width="140">
  </picture>
  <br>
  <sub>Thiết kế và phát triển bởi Next Studio</sub>
</p>

<p align="right"><a href="#readme-top">Về đầu trang ↑</a></p>
