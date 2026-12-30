#!/usr/bin/env node
/**
 * Cross-runtime smoke test for @nextstudio/zalo-personal.
 * Designed to run identically on Node.js (>=20.19), Bun, and Deno with zero external dependencies.
 */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const distIndexPath = path.join(repoRoot, 'packages', 'zalo-personal', 'dist', 'src', 'index.js');
const distHttpPath = path.join(repoRoot, 'packages', 'zalo-personal', 'dist', 'src', 'http.js');

function identifyHostRuntime() {
  if (typeof globalThis.Deno !== 'undefined') {
    return `Deno ${globalThis.Deno.version?.deno ?? 'unknown'}`;
  }
  if (typeof globalThis.Bun !== 'undefined') {
    return `Bun ${globalThis.Bun.version ?? 'unknown'}`;
  }
  return `Node.js ${process.versions?.node ?? process.version}`;
}

async function main() {
  const hostRuntime = identifyHostRuntime();
  console.log(`[runtime-smoke] Running on ${hostRuntime} (${process.platform}/${process.arch})`);

  if (!existsSync(distIndexPath)) {
    throw new Error(
      `Built SDK not found at ${distIndexPath}. Run "pnpm build" before executing runtime smoke checks.`,
    );
  }

  const mod = await import(pathToFileURL(distIndexPath).href);

  // 1. Verify core exported API surface
  const requiredFunctions = [
    'ZaloAccountClient',
    'ZaloAccountPool',
    'ZaloHttp',
    'CookieJar',
    'ZaloListener',
    'ReconnectingListener',
    'ZaloWebError',
    'createBrowserProfile',
    'randomBrowserProfile',
    'createBrowserTransport',
    'newDeviceId',
    'loginWithQr',
    'openSession',
    'logout',
    'sendText',
    'readDirectMessage',
    'readGroupMessage',
    'parseMessage',
    'parseMessageContent',
    'formatZaloEmoticons',
    'reactionEmoji',
    'normalizeMediaUrl',
    'sniffImageType',
    'downloadMedia',
    'createPace',
    'classifyTransportError',
    'isAuthError',
    'isProxyError',
    'isRateLimitedError',
    'isRetryableError',
  ];

  for (const name of requiredFunctions) {
    assert.equal(typeof mod[name], 'function', `Expected export "${name}" to be a function/class`);
  }
  console.log(`  [ok] Core exports verified (${requiredFunctions.length} symbols)`);

  // 2. Runtime & platform helpers (when exported by core SDK)
  if (typeof mod.detectRuntime === 'function') {
    const detected = mod.detectRuntime();
    assert.ok(detected !== undefined && detected !== null, 'detectRuntime() returned empty value');
    const summary = typeof detected === 'string' ? detected : JSON.stringify(detected);
    console.log(`  [ok] detectRuntime(): ${summary}`);
  } else {
    console.log('  [skip] detectRuntime() not exported in this build');
  }

  if (typeof mod.checkPlatformSupport === 'function') {
    const support = mod.checkPlatformSupport();
    assert.ok(support !== undefined && support !== null, 'checkPlatformSupport() returned empty value');
    if (typeof support === 'boolean') {
      assert.equal(support, true, 'checkPlatformSupport() reported unsupported platform');
    } else if (typeof support === 'object' && 'supported' in support) {
      assert.equal(typeof support.supported, 'boolean', 'checkPlatformSupport().supported must be boolean');
    }
    console.log(`  [ok] checkPlatformSupport(): ${typeof support === 'object' ? JSON.stringify(support) : String(support)}`);
  } else {
    console.log('  [skip] checkPlatformSupport() not exported in this build');
  }

  // 3. Browser profile generation & determinism
  const chrome = mod.createBrowserProfile({ browser: 'chrome', os: 'windows' });
  assert.equal(chrome.family, 'chrome');
  assert.equal(chrome.os, 'windows');
  assert.ok(chrome.userAgent.length > 20, 'chrome profile userAgent looks empty');
  assert.ok(typeof chrome.secChUa === 'string' && chrome.secChUa.length > 0, 'chrome profile missing secChUa');

  const firefox = mod.createBrowserProfile({ browser: 'firefox', os: 'linux' });
  assert.equal(firefox.family, 'firefox');
  assert.equal(firefox.os, 'linux');
  assert.equal(firefox.secChUa, undefined, 'firefox profile must not include Chromium Client Hints');

  const safari = mod.createBrowserProfile({ browser: 'safari', os: 'macos' });
  assert.equal(safari.family, 'safari');
  assert.equal(safari.os, 'macos');
  assert.equal(safari.secChUa, undefined, 'safari profile must not include Chromium Client Hints');

  const seededA = mod.randomBrowserProfile({ seed: 'runtime-smoke-account' });
  const seededB = mod.randomBrowserProfile({ seed: 'runtime-smoke-account' });
  assert.equal(seededA.id, seededB.id, 'seeded randomBrowserProfile must be deterministic');
  assert.equal(seededA.os, seededB.os, 'seeded randomBrowserProfile OS must be deterministic');

  const deviceId = mod.newDeviceId(chrome.userAgent);
  assert.ok(typeof deviceId === 'string' && deviceId.length > 10, 'newDeviceId returned invalid value');
  console.log(`  [ok] Browser profiles & deviceId (${chrome.id}, ${firefox.id}, ${safari.id})`);

  // 4. CookieJar domain scoping
  const jar = new mod.CookieJar();
  jar.accept('chat.zalo.me', 'zpw_sek=smoke_cookie_val; Domain=.zalo.me; Path=/; Secure');
  jar.accept('evil.example', 'stolen=1; Domain=evil.example; Path=/; Secure');

  assert.equal(
    jar.header(new URL('https://chat.zalo.me/api/test')),
    'zpw_sek=smoke_cookie_val',
    'CookieJar failed to return Zalo cookie for chat.zalo.me',
  );
  assert.equal(
    jar.header(new URL('https://evil.example/api/test')),
    '',
    'CookieJar leaked cookie to non-Zalo host',
  );
  assert.equal(jar.toJSON().length, 1, 'CookieJar accepted non-Zalo cookie');
  jar.clear();
  assert.equal(jar.toJSON().length, 0, 'CookieJar.clear() did not clear cookies');
  console.log('  [ok] CookieJar domain scoping and lifecycle');

  // 5. ZaloWebError & classification predicates
  const authErr = new mod.ZaloWebError('not_logged_in');
  assert.equal(authErr.name, 'ZaloWebError');
  assert.equal(mod.isAuthError(authErr), true);
  assert.equal(mod.isAuthError(new mod.ZaloWebError('zalo_error', { zaloCode: 102 })), true);
  assert.equal(mod.isProxyError(new mod.ZaloWebError('proxy_auth', { httpStatus: 407 })), true);
  assert.equal(mod.isRateLimitedError(new mod.ZaloWebError('rate_limited')), true);
  assert.equal(mod.isRetryableError(new mod.ZaloWebError('timeout')), true);
  assert.equal(mod.isRetryableError(authErr), false);
  console.log('  [ok] ZaloWebError and error predicates');

  // 6. Host allowlist (zaloUrl + ZaloHttp)
  let zaloUrl = mod.zaloUrl;
  if (typeof zaloUrl !== 'function' && existsSync(distHttpPath)) {
    const httpMod = await import(pathToFileURL(distHttpPath).href);
    zaloUrl = httpMod.zaloUrl;
  }
  assert.equal(typeof zaloUrl, 'function', 'Expected zaloUrl allowlist helper to be available');

  assert.equal(zaloUrl('https://chat.zalo.me/api/login').hostname, 'chat.zalo.me');
  assert.equal(zaloUrl('wss://ws.chat.zalo.me/').protocol, 'wss:');
  assert.equal(zaloUrl('https://f1-zpg-r.zdn.vn/asset').hostname, 'f1-zpg-r.zdn.vn');

  const blockedCases = [
    'https://evil.example/steal?token=TOP_SECRET_TOKEN',
    'http://chat.zalo.me/insecure',
    'https://chat.zalo.me:8443/custom-port',
    'https://user:TOP_SECRET_PASS@chat.zalo.me/userinfo',
    'https://chat.zalo.me.evil.example/suffix-bypass',
  ];
  for (const rawUrl of blockedCases) {
    assert.throws(
      () => zaloUrl(rawUrl),
      (err) =>
        err instanceof mod.ZaloWebError &&
        err.code === 'blocked_host' &&
        !err.message.includes('TOP_SECRET_TOKEN') &&
        !err.message.includes('TOP_SECRET_PASS'),
      `Expected zaloUrl to reject and redact: ${rawUrl}`,
    );
  }

  const forbiddenTransport = {
    async fetch() {
      throw new Error('Transport must never be called for a blocked host');
    },
    openSocket() {
      throw new Error('Socket must never be opened for a blocked host');
    },
  };
  const http = new mod.ZaloHttp(new mod.CookieJar(), chrome, forbiddenTransport);
  await assert.rejects(
    () => http.text('https://evil.example/probe?cookie=SECRET_VALUE'),
    (err) =>
      err instanceof mod.ZaloWebError &&
      err.code === 'blocked_host' &&
      !err.message.includes('SECRET_VALUE'),
    'ZaloHttp failed to block disallowed host before calling transport',
  );
  await http.close();
  console.log('  [ok] zaloUrl & ZaloHttp host allowlist + secret redaction');

  // 7. Encrypted snapshot file store in temp dir (when exported by core SDK)
  if (typeof mod.createEncryptedFileStore === 'function') {
    let tmpDir;
    try {
      tmpDir = await mkdtemp(path.join(os.tmpdir(), 'zalo-personal-smoke-'));
      const key =
        typeof mod.generateSnapshotKey === 'function'
          ? mod.generateSnapshotKey()
          : randomBytes(32).toString('base64');

      let store;
      try {
        store = mod.createEncryptedFileStore({ dir: tmpDir, key });
      } catch {
        store = mod.createEncryptedFileStore(tmpDir, key);
      }

      const saveFn = store.save ?? store.saveSnapshot;
      const loadFn = store.load ?? store.loadSnapshot;
      assert.equal(typeof saveFn, 'function', 'Encrypted store missing save/saveSnapshot method');
      assert.equal(typeof loadFn, 'function', 'Encrypted store missing load/loadSnapshot method');

      const sentinelCookie = 'SMOKE_PLAINTEXT_SENTINEL_9f3c2a';
      const snapshot = {
        version: 1,
        id: 'smoke-acct',
        profile: chrome,
        deviceId,
        cookies: [
          {
            name: 'zpw_sek',
            value: sentinelCookie,
            domain: 'zalo.me',
            hostOnly: false,
            path: '/',
            secure: true,
            expiresAt: null,
          },
        ],
      };

      await saveFn.call(store, snapshot);

      const files = await readdir(tmpDir);
      assert.ok(files.length >= 1, 'Encrypted store did not write any snapshot file to temp dir');
      for (const file of files) {
        const rawBytes = await readFile(path.join(tmpDir, file));
        assert.equal(
          rawBytes.includes(Buffer.from(sentinelCookie, 'utf8')),
          false,
          `Snapshot file "${file}" stored plaintext cookie without encryption`,
        );
      }

      const restored = await loadFn.call(store, 'smoke-acct');
      assert.ok(restored !== undefined && restored !== null, 'Encrypted store failed to load saved snapshot');
      assert.equal(restored.id, 'smoke-acct');
      assert.equal(restored.deviceId, deviceId);
      assert.equal(restored.cookies?.[0]?.value, sentinelCookie);

      const deleteFn = store.delete ?? store.remove ?? store.deleteSnapshot;
      if (typeof deleteFn === 'function') {
        await deleteFn.call(store, 'smoke-acct');
        const afterDelete = await loadFn.call(store, 'smoke-acct');
        assert.equal(afterDelete, undefined, 'Encrypted store still returned deleted snapshot');
      }

      console.log('  [ok] createEncryptedFileStore AES-256-GCM round-trip verified in temp dir');
    } catch (err) {
      if (err && typeof err === 'object' && (err.name === 'NotCapable' || err.name === 'PermissionDenied')) {
        throw new Error(
          `Write permission required for temp-dir snapshot store smoke test. On Deno, pass --allow-write. (${err.message})`,
        );
      }
      throw err;
    } finally {
      if (tmpDir !== undefined) {
        await rm(tmpDir, { recursive: true, force: true });
      }
    }
  } else {
    console.log('  [skip] createEncryptedFileStore() not exported in this build');
  }

  console.log(`[runtime-smoke] PASS on ${hostRuntime}`);
}

await main();
