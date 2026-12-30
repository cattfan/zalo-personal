// Thư viện giao thức Zalo Web viết bằng TypeScript. Không phụ thuộc DB, không ghi log bí mật.
// Hỗ trợ giả lập TLS/HTTP2/WebSocket trình duyệt (Chromium/Edge/Firefox/Safari qua wreq-js), proxy cố định từng tài khoản,
// tự nối lại đường nghe (ReconnectingListener) và cô lập đa tài khoản trên một máy chủ (ZaloAccountPool).
// Chạy trên Node.js 20.19+, Bun và Deno: lõi BoringSSL nạp lúc cần (wreq.ts), zstd tra lúc chạy (zstd.ts); checkPlatformSupport() cho biết máy này thiếu gì.
export * from './account.ts';
export * from './accounts.ts';
export * from './auto-reply.ts';
export * from './bank.ts';
export * from './boards.ts';
export * from './browser-transport.ts';
export * from './catalog.ts';
export * from './content.ts';
export * from './conversations.ts';
export { CookieJar, type StoredCookie } from './cookies.ts';
export { newDeviceId } from './crypto.ts';
export { classifyTransportError, isAuthError, isProxyError, isRateLimitedError, isRetryableError, isUnsupportedError, ZaloWebError, type TransportCause } from './errors.ts';
export type { ZaloFriendEvent, ZaloGroupEvent, ZaloReaction, ZaloReceipt, ZaloTyping } from './events.ts';
export * from './friends.ts';
export * from './group-history.ts';
export * from './groups.ts';
export { ZALO_HOSTS, ZaloHttp, nodeTransport, type CallOptions, type TextResponse, type ZaloTransport } from './http.ts';
export { isRecord, type Json } from './json.ts';
export * from './labels.ts';
export { ZaloListener, type CloseKind, type ListenerEvents, type ListenerOptions } from './listener.ts';
export * from './media.ts';
export * from './message-actions.ts';
export { messageRef, readDirectMessage, readGroupMessage, type DirectMessage, type GroupMessage, type Mention, type MessageRef, type QuotableMessage, type QuotedMessage } from './messages.ts';
export * from './outreach.ts';
export { syncFromPhone, type PhoneConversation, type PhoneStatus, type PhoneSyncOptions, type PhoneSyncProgress, type PhoneSyncResult } from './phone-sync.ts';
export * from './profile.ts';
export { readAvatars, readBusiness, readFullAvatar, readLastOnline, readMiniProfiles, readProfiles, readQrCodes, decryptGlobalIds, encryptGlobalIds, type BusinessInfo, type ZaloProfile } from './profiles.ts';
export { loginWithQr, type QrAccount, type QrCode, type QrLoginEvents } from './qr-login.ts';
export * from './quick-messages.ts';
export * from './reconnect.ts';
export { checkPlatformSupport, detectRuntime, NATIVE_TARGETS, nativeTargetFor, type NativeTarget, type PlatformSupport, type RuntimeCapabilities, type RuntimeInfo, type RuntimeName } from './runtime.ts';
export * from './send-rich.ts';
export {
  sendFile, sendGif, sendPhoto, sendText, uploadFile, uploadPhoto, uploadThumb,
  type GifFile, type PhotoOptions, type SendOptions, type SendTarget, type Sent, type TextOptions, type TextStyle, type UploadedFile, type UploadedPhoto, type UploadInput,
} from './send.ts';
export { detectApiVersion, logout, openSession, type ApiVersion, type OpenSessionOptions, type ZaloSession } from './session.ts';
export { createEncryptedFileStore, generateSnapshotKey, type EncryptedFileStoreOptions, type SnapshotStore } from './snapshot-store.ts';
export * from './stickers.ts';
export { instantiateSyncCrypto, loadSyncCrypto, loadSyncCryptoBytes, type SyncCrypto, type SyncNote } from './sync-crypto.ts';
export type { Thread } from './thread.ts';
