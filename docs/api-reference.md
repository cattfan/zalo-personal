# API Reference — `@nextstudio/zalo-personal`

Module-by-module inventory of the **209 functions**, **7 classes**, and **5 constants** exported from [`packages/zalo-personal/src/index.ts`](../packages/zalo-personal/src/index.ts), plus ecosystem packages and live-verification notes.

---

## 1. Core runtime, transport, storage & multi-account modules

| Module | Root exports | Role |
|---|---|---|
| `accounts.ts` | `ZaloAccountClient`, `ZaloAccountPool` (+ `AccountSnapshot`, `AccountClientOptions`, `AccountPoolOptions`, `PoolStats`) | Isolated multi-account orchestration, deterministic SHA-256 Rendezvous proxy pinning, `maxAccountsPerProxy`, `setProxy` / `updateProxy` hot-swap, debounced `onSnapshotChange`, periodic `keepAlive`, shared `ApiVersion` TTL & WASM byte cache |
| `snapshot-store.ts` | `createEncryptedFileStore`, `generateSnapshotKey` (+ `EncryptedFileStoreOptions`, `SnapshotStore`) | Built-in zero-dep AES-256-GCM atomic file store (`ZPS1` header, `id` bound via AAD, `0o600` + `fsync`, per-id serialization queue, path-traversal and Windows reserved-name guards); also available via `@nextstudio/zalo-personal/snapshot-store` |
| `runtime.ts` | `detectRuntime`, `checkPlatformSupport`, `nativeTargetFor`, `NATIVE_TARGETS` (+ `RuntimeInfo`, `PlatformSupport`, `NativeTarget`) | Cross-runtime diagnostics (Node.js 20.19+, Bun, Deno), glibc vs musl detection, 9 prebuilt BoringSSL native target mappings, and non-throwing BoringSSL probe; also available via `@nextstudio/zalo-personal/runtime` |
| `browser-transport.ts` | `createBrowserTransport`, `validateProxyUrl`, `redactProxyUrl` | Per-account native Rust + BoringSSL transport via `wreq-js` (lazy-loaded with clean `unsupported_platform` fallback diagnostics, TLS JA3/JA4, HTTP/2 SETTINGS, standalone BoringSSL WS TLS with zero leaked HTML navigation headers, HTTP/HTTPS/SOCKS4/SOCKS4a/SOCKS5/SOCKS5h proxy tunneling, bounded FD pool) |
| `profile.ts` | `DEFAULT_CHROME_PROFILE`, `createBrowserProfile`, `randomBrowserProfile`, `createAccountIdentity`, `buildRequestHeaders`, `buildSocketHeaders`, `wsTlsOptionsFor`, `encodeFormData`, `defaultDeviceName` | Desktop browser profiles (Chrome, Edge, Firefox, Safari across Windows/macOS/Linux), family-accurate header ordering, Client Hints, `Sec-Fetch-*`, and browser-matched multipart boundaries |
| `http.ts` | `ZALO_HOSTS`, `ZaloHttp`, `nodeTransport` | Redirect-safe HTTP client (RFC 9110 `307`/`308` preservation, CORS cross-origin `Origin: null`, strict `https:`/`wss:` allowlist for `zalo.me`, `zaloapp.com`, `zadn.vn`, `zdn.vn`, `dlfl.vn`, `dlfl.me`, `dlmd.me`, `z-cdn.me`, max 8 redirects, 12 MiB cap) |
| `cookies.ts` | `CookieJar` (+ `StoredCookie`) | RFC 6265 cookie jar scoped to `zalo.me` and `zaloapp.com` (`Secure`, `hostOnly`, `Path`, expiry pruning, `onChange` hook) |
| `qr-login.ts` | `loginWithQr` | Multi-round QR authentication (handles second scan `status: 4`, `qr_expired`, `qr_declined`, `aborted`, and `checksession` SSO hop through `jr.zaloapp.com`) |
| `session.ts` | `detectApiVersion`, `openSession`, `logout` | Live Zalo Web API version discovery, AES + `signkey` session bootstrap, multi-host service map, and clean SSO logout |
| `listener.ts` | `ZaloListener` | Binary WebSocket listener with AES-GCM/deflate decoding, `readyTimeoutMs` (20 s), `staleTimeoutMs` zombie watchdog (code `4000`), `closeGraceMs` blackhole protection, Deno early-frame buffering, history pagination, and `transfer_after_login` one-time key capture |
| `reconnect.ts` | `ReconnectingListener`, `computeBackoffDelay` | Jittered exponential backoff, endpoint rotation, session refresh, `stableAfterMs` flap guard, `onCallbackError` isolation, and permanent `expired` halt on auth or `proxy_auth` errors |
| `errors.ts` | `ZaloWebError`, `classifyTransportError`, `isAuthError`, `isProxyError`, `isRateLimitedError`, `isRetryableError` | Secret-free structured errors (never includes URLs, query strings, cookies, `deviceId`, or proxy passwords; `blocked_host` reports `scheme://host` only; includes `unsupported_platform`, `unsupported_runtime`, `bad_key`, `snapshot_unreadable`) |

---

## 2. Protocol API surface

### Messaging, media & message actions
- **`send.ts`**: `sendText` (quotes, group `@` mentions, rich styles, urgency, `ttlMs`), `uploadPhoto`, `sendPhoto` (album layout support), `uploadFile`, `sendFile`, `uploadThumb`, `sendGif`
- **`send-rich.ts`**: `sendLink`, `readLinkPreview`, `isSafeUrl`, `sendVoice`, `sendVideo`, `sendContactCard`, `sendBankCard`, `forwardText`, `reportAbuse`, `sendSticker`
- **`message-actions.ts`**: `REACTIONS`, `react` (51 Zalo Web reactions + `null` to clear), `recallMessage`, `deleteMessage`, `markDelivered`, `markSeen`, `sendTyping`
- **`messages.ts`**: `readDirectMessage`, `readGroupMessage`, `messageRef`
- **`content.ts`**: `parseMessageContent`, `parseMessage`, `ZALO_EMOTICONS`, `formatZaloEmoticons`, `reactionEmoji`, `stickerImageUrl` (discriminated union parser resilient against nested JSON `params` and real-world `chat.undo` object `customMsg`)
- **`media.ts`**: `ZALO_MEDIA_HOSTS`, `isZaloJxlUrl`, `normalizeMediaUrl`, `sniffImageType`, `downloadMedia` (automatic Zalo Mobile `/jxl/` → `/jpg/` rewrite and magic-byte validation)
- **`events.ts`** *(types exported from root)*: `ZaloReaction`, `ZaloReceipt`, `ZaloTyping`, `ZaloGroupEvent`, `ZaloFriendEvent`

### History & phone sync
- **`group-history.ts`**: `readGroupHistory` (backed by `group_cloud_message` `/api/cm/getrecentv2`), `readGroupCloudHistory`
- **`phone-sync.ts`**: `syncFromPhone` (streams encrypted history batches from the phone with real mobile protobuf type mapping and `onProgress` reporting; resolves `node:zlib` `zstdDecompress` lazily for Node 20 compatibility)
- **`sync-crypto.ts`**: `loadSyncCrypto`, `loadSyncCryptoBytes`, `instantiateSyncCrypto` (isolated WebAssembly sandbox with minimal imports and zero JS execution)

### Contacts, profiles & outreach
- **`friends.ts`**: `listFriends`, `listCloseFriends`, `listOnlineFriends`, `listIncomingFriends`, `listSentRequests`, `readFriendship`, `acceptFriendRequest`, `rejectFriendRequest`, `cancelFriendRequest`, `removeFriend`, `blockUser`, `unblockUser`, `setFeedBlocked`, `listAliases`, `setAlias`, `removeAlias`, `listSharedGroups`, `readFriendContexts`
- **`profiles.ts`**: `readProfiles`, `readMiniProfiles`, `readAvatars`, `readFullAvatar`, `readLastOnline`, `readQrCodes`, `readBusiness`, `encryptGlobalIds`, `decryptGlobalIds`
- **`outreach.ts`**: `findUserByPhone`, `findUserByUsername`, `findUsersByPhone`, `sendFriendRequest`, `createGroup`, `addGroupMembers`, `inviteToGroups`, `readGroupByLink`, `joinGroupByLink`, `acceptGroupInvite`, plus opt-in `createPace` and `unlimitedPace`

### Groups & boards
- **`groups.ts`**: `listGroupIds`, `readGroups`, `readGroupMembers`, `readGroupContexts`, `renameGroup`, `changeGroupAvatar`, `updateGroupSettings`, `upgradeToCommunity`, `changeGroupOwner`, `setGroupDeputies`, `removeGroupMembers`, `setGroupBlocked`, `listGroupBlocked`, `listPendingMembers`, `reviewPendingMembers`, `readGroupLink`, `enableGroupLink`, `disableGroupLink`, `listGroupInvites`, `deleteGroupInvites`, `leaveGroup`, `disperseGroup`
- **`boards.ts`**: `createNote`, `editNote`, `createPoll`, `readPoll`, `votePoll`, `closePoll`, `sharePoll`, `listBoard`, `listDirectBoard`, `createReminder`, `editReminder`, `removeReminder`, `readReminder`, `listReminders`, `readReminderResponses`

### Conversations, account & business tools
- **`conversations.ts`**: `listPinned`, `setPinned`, `listMuted`, `setMuted`, `listArchived`, `setArchived`, `listHidden`, `setHidden`, `setHiddenPin`, `resetHiddenPin`, `listUnreadMarks`, `addUnreadMark`, `removeUnreadMark`, `setAutoDelete`, `deleteConversation`
- **`account.ts`**: `readOwnProfile`, `updateOwnProfile`, `updateBio`, `setLanguage`, `changeAvatar`, `listAvatars`, `reuseAvatar`, `deleteAvatars`, `readSettings`, `updateSetting`, `setOnline`, `setInBackground`, `keepAlive`, `listDevices`
- **`labels.ts`**: `readLabels`, `writeLabels`
- **`quick-messages.ts`**: `listQuickMessages`, `addQuickMessage`, `updateQuickMessage`, `removeQuickMessages`
- **`auto-reply.ts`**: `listAutoReplies`, `createAutoReply`, `updateAutoReply`, `deleteAutoReply`
- **`catalog.ts`**: `listCatalogs`, `createCatalog`, `renameCatalog`, `setCatalogEnabled`, `deleteCatalog`, `listProducts`, `createProduct`, `updateProduct`, `deleteProducts`, `uploadProductPhoto`
- **`bank.ts`**: `listBanks`, `listBankAccounts`, `createBankAccount`, `updateBankAccount`, `deleteBankAccount`, `holderName`
- **`stickers.ts`**: `searchStickers`, `suggestStickers`, `listStickerKeywords`, `readSticker`, `readStickerIndex`, `readStickerCategory`, `listCategoryStickers`, `readTenorStickers`, `searchGifs`, `listTrendingGifs`, `listGifCategories`, `listGifDictionary`

---

## 3. Ecosystem packages

| Package | Binary / Entry | Interface |
|---|---|---|
| [`@nextstudio/zalo-personal-cli`](../packages/zalo-personal-cli/README.md) | `zalo-personal` | `help`, `--version`, `keygen`, `doctor`, `login`, `send`, `friends`, `groups`, `listen --ndjson`, `sync`, `logout` |
| [`@nextstudio/zalo-personal-mcp`](../packages/zalo-personal-mcp/README.md) | `zalo-personal-mcp` | MCP 2025-03-26 / 2024-11-05 stdio JSON-RPC server; 10 tools (`zalo_status`, `zalo_list_friends`, `zalo_list_groups`, `zalo_read_profiles`, `zalo_read_group_history`, `zalo_read_recent_messages`, `zalo_find_user_by_phone`, `zalo_send_text`, `zalo_react`, `zalo_recall_message`), `zalo://status` resource, `--read-only` mode |
| [`@nextstudio/zalo-personal-bridge`](../packages/zalo-personal-bridge/README.md) | `zalo-personal-bridge` | HTTP REST (`/healthz`, `/openapi.json`, `/v1/accounts`, `/v1/accounts/:id/connect`, `/v1/accounts/:id/friends`, `/v1/accounts/:id/groups`, `/v1/messages/text`, `/v1/accounts/:id/messages/text`, `/v1/messages/react`, `/v1/messages/recall`), SSE (`/v1/events`), and HMAC-SHA256 signed webhooks (`X-Zalo-Signature` / `X-Zalo-Signature-256`) |

---

## 4. Live verification notes

Verified directly against a spare Zalo account (`chrome_149` on Windows via `wreq-js`, Zalo Web API version `700`):

| Area | Live result | Verified protocol details |
|---|---|---|
| QR login (`loginWithQr`) | Pass | Phone displays `Chrome - Windows`; handles second scan (`status: 4`), expiry (`qr_expired`), and `jr.zaloapp.com` SSO hop |
| Session reopen & logout | Pass | Reopening from saved cookies keeps `secretKey` and live socket intact; `logout` filters non-Zalo partner URLs in `listSetSidUrls` |
| WebSocket listener | Pass | Ran 30 min continuously with `0` bad frames and zero leaked HTML navigation headers |
| Read-only calls | 10 / 10 | Friends, aliases, groups, labels, quick messages, auto-replies, settings, pinned, muted, archived |
| One-to-one messages & events | 16 / 16 | Text, photo upload/send, file upload/send (`*.dlfl.vn`), quote, reaction, sticker search/send, recall, incoming photo/sticker/location/voice/undo/typing |
| Group operations & history | Pass | Members resolved from `memVerList`; `readGroupHistory` migrated to `group_cloud_message` (`/api/cm/getrecentv2`) |
| Delivery & seen receipts (`502`, `522`) | Pass | Receipt parsing handles live Zalo's `seen: 1` / `seenUids` nested inside `delivereds[]` as well as `seens` / `groupSeens` |
| Phone-sync WASM (`loadSyncCrypto`) | Pass | Downloaded and instantiated live WebAssembly from `chat.zalo.me` |
| Phone history sync (`syncFromPhone`) | Pass | Live verified across 208 threads / 74,913 real messages; fixed numeric `isLast: 1`, mobile protobuf message types (`0/1/3/4/6/10/12/15/18/19/20/22/23/24/33`), auxiliary `m.attach[0]` text preservation, and `/jxl/` → `/jpg/` CDN rewrite |
| Outreach, settings writes, bank calls | Simulator only | Intentionally skipped on real accounts to avoid unsolicited contact or account mutations |
