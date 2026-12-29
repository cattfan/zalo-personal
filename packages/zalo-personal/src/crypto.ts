import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { unzipSync } from 'node:zlib';
import { ZaloWebError } from './errors.ts';
import { isRecord, parseJson, type Json } from './json.ts';

// IV toàn số 0, MD5: do Zalo quy định, không phải lựa chọn của Riviu. Bí mật của Riviu dùng packages/security.
const ZERO_IV = Buffer.alloc(16);
/** Khoá cố định trong mã của Zalo Web, chỉ để tạo mã phiên zcid. */
const ZCID_KEY = '3FC4F0D2AB50057BCE0D90D9187A22B1';
/** Trần sau giải nén của một khung: một khung nhỏ không được nở thành hàng trăm MB. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

const md5 = (s: string | Uint8Array): string => createHash('md5').update(s).digest('hex');
export const md5Of = (bytes: Uint8Array): string => md5(bytes);

function cbc(key: Buffer): 'aes-128-cbc' | 'aes-192-cbc' | 'aes-256-cbc' {
  if (key.length === 16) return 'aes-128-cbc';
  if (key.length === 24) return 'aes-192-cbc';
  if (key.length === 32) return 'aes-256-cbc';
  throw new ZaloWebError('bad_key');
}

function encrypt(key: Buffer, text: string): Buffer {
  const c = createCipheriv(cbc(key), key, ZERO_IV);
  return Buffer.concat([c.update(text, 'utf8'), c.final()]);
}

function decrypt(key: Buffer, data: string): string {
  try {
    const d = createDecipheriv(cbc(key), key, ZERO_IV);
    return Buffer.concat([d.update(Buffer.from(decodeURIComponent(data), 'base64')), d.final()]).toString('utf8');
  } catch (e) {
    if (e instanceof ZaloWebError) throw e;
    throw new ZaloWebError('bad_response');
  }
}

/** Mã hoá, giải mã bằng khoá của phiên (base64). */
export const encryptWithSession = (secretKey: string, text: string): string => encrypt(Buffer.from(secretKey, 'base64'), text).toString('base64');
export const decryptWithSession = (secretKey: string, data: string): string => decrypt(Buffer.from(secretKey, 'base64'), data);
/** Giải mã phản hồi đăng nhập: khoá là chuỗi ký tự, không phải base64. */
export const decryptWithLoginKey = (key: string, data: string): string => decrypt(Buffer.from(key, 'utf8'), data);

/** Chữ ký tham số: md5("zsecure" + loại + giá trị, xếp theo tên). */
export function signKey(type: string, params: Record<string, string | number>): string {
  return md5(`zsecure${type}${Object.keys(params).sort().map((k) => String(params[k])).join('')}`);
}

/** Mã thiết bị như Zalo Web tạo ra; giữ nguyên suốt đời phiên. */
export const newDeviceId = (userAgent: string): string => `${randomUUID()}-${md5(userAgent)}`;

export interface LoginParams { params: { zcid: string; zcid_ext: string; enc_ver: string; params: string }; key: string }

/** Tham số của lần gọi getLoginInfo và khoá để giải mã phản hồi của nó. */
export function encryptLoginParams(input: { apiType: number; deviceId: string; now: number; zcidExt?: string }, data: Json): LoginParams {
  const zcid = encrypt(Buffer.from(ZCID_KEY, 'utf8'), `${input.apiType},${input.deviceId},${input.now}`).toString('hex').toUpperCase();
  const zcidExt = input.zcidExt ?? randomBytes(6).toString('hex');
  const at = (s: string, odd: 0 | 1): string[] => [...s].filter((_, i) => i % 2 === odd);
  const key = at(md5(zcidExt).toUpperCase(), 0).slice(0, 8).join('') + at(zcid, 0).slice(0, 12).join('') + at(zcid, 1).reverse().slice(0, 12).join('');
  const params = encrypt(Buffer.from(key, 'utf8'), JSON.stringify(data)).toString('base64');
  return { params: { zcid, zcid_ext: zcidExt, enc_ver: 'v2', params }, key };
}

function inflate(bytes: Uint8Array): Buffer {
  try {
    return unzipSync(bytes, { maxOutputLength: MAX_FRAME_BYTES });
  } catch (e) {
    throw new ZaloWebError((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? 'frame_too_large' : 'bad_frame');
  }
}

/** Khung sự kiện: 0 JSON trần; 1 nén; 2 AES-GCM rồi nén; 3 AES-GCM. Hai loại sau: iv 16 byte, aad 16 byte, dữ liệu, thẻ 16 byte. */
export function decodeEvent(frame: Json, cipherKey: string | undefined): Json {
  const { data, encrypt: kind } = frame;
  if (typeof data !== 'string' || typeof kind !== 'number') throw new ZaloWebError('bad_frame');
  const parse = (text: string): Json => {
    let v: unknown;
    try { v = parseJson(text); } catch { throw new ZaloWebError('bad_frame'); }
    if (!isRecord(v)) throw new ZaloWebError('bad_frame');
    return v;
  };
  if (kind === 0) return parse(data);
  if (kind === 1) return parse(inflate(Buffer.from(data, 'base64')).toString('utf8'));
  if (kind !== 2 && kind !== 3) throw new ZaloWebError('bad_frame');
  if (cipherKey === undefined) throw new ZaloWebError('no_cipher_key');
  let plain: Buffer;
  try {
    const raw = Buffer.from(decodeURIComponent(data), 'base64');
    const key = Buffer.from(cipherKey, 'base64');
    if (raw.length < 48) throw new Error('short');
    const d = createDecipheriv(key.length === 16 ? 'aes-128-gcm' : 'aes-256-gcm', key, raw.subarray(0, 16), { authTagLength: 16 });
    d.setAAD(raw.subarray(16, 32));
    d.setAuthTag(raw.subarray(-16));
    plain = Buffer.concat([d.update(raw.subarray(32, -16)), d.final()]);
  } catch {
    throw new ZaloWebError('bad_frame');
  }
  if (kind === 3 && plain.length > MAX_FRAME_BYTES) throw new ZaloWebError('frame_too_large');
  return parse((kind === 2 ? inflate(plain) : plain).toString('utf8'));
}
