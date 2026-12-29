// Thẻ ngân hàng: Zalo hiện thành thẻ có mã QR để khách chuyển khoản.
import { ZaloWebError } from './errors.ts';
import { flagOf, numberOf, recordsOf, textOf, type Json } from './json.ts';
import type { SendTarget } from './send.ts';
import { callService, getService, type ZaloSession } from './session.ts';

/** bin là mã ngân hàng theo Napas, ví dụ 970436 là Vietcombank. */
export interface Bank { bin: number; name: string; shortName: string; logoUrl: string }
export async function listBanks(s: ZaloSession): Promise<Bank[]> {
  return recordsOf((await getService(s, 'zimsg', '/api/transfer/conf', {})).banks).flatMap((b) => {
    const bin = numberOf(b.bin);
    return bin === undefined ? [] : [{ bin, name: textOf(b.name) ?? '', shortName: textOf(b.short_name) ?? '', logoUrl: textOf(b.logo) ?? '' }];
  });
}

export interface BankAccountInput { bin: number; number: string; holder: string }
export interface BankAccount extends BankAccountInput { id: number; isDefault: boolean }
function readAccount(a: Json): BankAccount | undefined {
  const [id, bin, number] = [numberOf(a.account_id), numberOf(a.bin), textOf(a.bank_number)];
  return id === undefined || bin === undefined || number === undefined ? undefined : { id, bin, number, holder: textOf(a.holder_name) ?? '', isDefault: flagOf(a.is_default) || flagOf(a.default) };
}

/** Tên chủ thẻ như in trên thẻ: chữ hoa, không dấu. Zalo Web bỏ tên ngắn hơn 5 ký tự. */
export function holderName(name: string): string | undefined {
  const plain = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  return plain.length >= 5 ? plain : undefined;
}

const accountParams = (a: BankAccountInput): Json => ({ bin: a.bin, bank_number: a.number, holder_name: holderName(a.holder), language: 'vi' });
function saved(r: Json): BankAccount {
  const a = readAccount(r);
  if (a === undefined) throw new ZaloWebError('bad_response');
  return a;
}

export async function listBankAccounts(s: ZaloSession, page = 0, limit = 20): Promise<{ accounts: BankAccount[]; more: boolean }> {
  const r = await getService(s, 'zimsg', '/api/transfer/list', { page, limit });
  return { accounts: recordsOf(r.myBanks).map(readAccount).filter((a) => a !== undefined), more: flagOf(r.hasMore) };
}
export const createBankAccount = async (s: ZaloSession, input: BankAccountInput): Promise<BankAccount> => saved(await callService(s, 'zimsg', '/api/transfer/create', accountParams(input)));
export const updateBankAccount = async (s: ZaloSession, id: number, input: BankAccountInput): Promise<BankAccount> => saved(await callService(s, 'zimsg', '/api/transfer/update', { account_id: id, ...accountParams(input) }));
export async function deleteBankAccount(s: ZaloSession, account: Pick<BankAccount, 'id' | 'isDefault'>): Promise<void> {
  await callService(s, 'zimsg', '/api/transfer/delete', { account_id: account.id, is_default: account.isDefault, language: 'vi' });
}

/** Gửi thẻ ngân hàng. Zalo không trả mã tin: chỉ biết đã gửi khi tin vọng mang clientId tới. */
export async function sendBankCard(s: ZaloSession, to: SendTarget, card: { bin: number; number: string; holder?: string }, timeoutMs = 15_000): Promise<void> {
  await callService(s, 'zimsg', '/api/transfer/card', {
    binBank: card.bin, numAccBank: card.number, nameAccBank: card.holder?.toUpperCase() || '---', cliMsgId: String(to.clientId), tsMsg: Date.now(), destUid: to.toId, destType: to.group === true ? 1 : 0,
  }, { timeoutMs });
}
