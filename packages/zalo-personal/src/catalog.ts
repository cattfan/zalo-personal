// Danh mục sản phẩm của tài khoản kinh doanh (zBusiness).
import { ZaloWebError } from './errors.ts';
import { defined, flagOf, idOf, numberOf, recordOf, recordsOf, textOf, textsOf, type Json } from './json.ts';
import { checkFile, formFile } from './send.ts';
import { callService, type ZaloSession } from './session.ts';

const command = (s: ZaloSession, path: string, data: Json): Promise<Json> => callService(s, 'catalog', `/api/prodcatalog/${path}`, data);

export interface ProductPhoto { photoId: string; url: string; hdUrl: string; thumbUrl: string }

/** Ảnh cho sản phẩm và tin nhanh. Zalo cất nó ở "Cloud của tôi". */
export async function uploadProductPhoto(s: ZaloSession, bytes: Uint8Array): Promise<ProductPhoto> {
  checkFile(s, 'photo.jpg', bytes);
  if (s.cloudId === undefined) throw new ZaloWebError('no_service');
  const now = Date.now();
  const r = await callService(s, 'file', '/api/product/upload/photo', {
    totalChunk: 1, fileName: `Base64_Img_Picker_${now}.jpg`, clientId: now, totalSize: bytes.byteLength, imei: s.deviceId, chunkId: 1, toid: s.cloudId, featureId: 1,
  }, { method: 'POST', body: formFile('chunkContent', bytes, 'undefined'), inQuery: true, timeoutMs: 60_000 });
  const photoId = idOf(r.photoId);
  const url = textOf(r.normalUrl) ?? textOf(r.hdUrl);
  if (photoId === undefined || url === undefined) throw new ZaloWebError('bad_response');
  return { photoId, url, hdUrl: textOf(r.hdUrl) ?? url, thumbUrl: textOf(r.thumbUrl) ?? url };
}

/** Bật, tắt danh mục trên trang cá nhân. */
export async function setCatalogEnabled(s: ZaloSession, enabled: boolean): Promise<void> { await command(s, 'catalog/register', { enable: enabled ? 1 : 0 }); }

export interface Catalog { id: string; name: string; isDefault: boolean; totalProducts: number }
function readCatalog(c: Json): Catalog | undefined {
  const id = idOf(c.id);
  return id === undefined ? undefined : { id, name: textOf(c.name) ?? '', isDefault: flagOf(c.isDefault), totalProducts: numberOf(c.totalProduct) ?? 0 };
}

export interface Product { id: string; catalogId: string; name: string; price: string; description: string; photoUrls: string[]; createdAt?: number }
function readProduct(p: Json): Product | undefined {
  const [id, catalogId] = [idOf(p.product_id), idOf(p.catalog_id)];
  if (id === undefined || catalogId === undefined) return undefined;
  const price = textOf(p.price) ?? idOf(p.price) ?? '';
  return defined({ id, catalogId, name: textOf(p.product_name) ?? '', price, description: textOf(p.description) ?? '', photoUrls: textsOf(p.product_photos), createdAt: numberOf(p.create_time) });
}

function saved<T>(read: (r: Json) => T | undefined, r: Json): T {
  const item = read(recordOf(r.item));
  if (item === undefined) throw new ZaloWebError('bad_response');
  return item;
}

export async function listCatalogs(s: ZaloSession, page = 0, limit = 20): Promise<{ catalogs: Catalog[]; more: boolean }> {
  const r = await command(s, 'catalog/list', { version_list_catalog: 0, limit, last_product_id: -1, page });
  return { catalogs: recordsOf(r.items).map(readCatalog).filter((c) => c !== undefined), more: flagOf(r.has_more) };
}
export const createCatalog = async (s: ZaloSession, name: string): Promise<Catalog> => saved(readCatalog, await command(s, 'catalog/create', { catalog_name: name, catalog_photo: '' }));
export const renameCatalog = async (s: ZaloSession, id: string, name: string): Promise<Catalog> => saved(readCatalog, await command(s, 'catalog/update', { catalog_id: id, catalog_name: name, catalog_photo: '' }));
export async function deleteCatalog(s: ZaloSession, id: string): Promise<void> { await command(s, 'catalog/delete', { catalog_id: id }); }

export async function listProducts(s: ZaloSession, catalogId: string, page = 0, limit = 100): Promise<{ products: Product[]; more: boolean }> {
  const r = await command(s, 'product/list', { catalog_id: catalogId, limit, version_catalog: 0, last_product_id: -1, page });
  return { products: recordsOf(r.items).map(readProduct).filter((p) => p !== undefined), more: flagOf(r.has_more) };
}

/** photoUrls: tối đa 5, lấy từ uploadProductPhoto. */
export type ProductInput = Pick<Product, 'catalogId' | 'name' | 'price' | 'description' | 'photoUrls'>;
const MAX_PHOTOS = 5;
function productParams(p: ProductInput, createdAt: number): Json {
  if (p.photoUrls.length > MAX_PHOTOS) throw new ZaloWebError('bad_input');
  return { product_name: p.name, price: p.price, description: p.description, product_photos: p.photoUrls, catalog_id: p.catalogId, currency_unit: '₫', create_time: createdAt };
}
export const createProduct = async (s: ZaloSession, input: ProductInput): Promise<Product> => saved(readProduct, await command(s, 'product/create', productParams(input, Date.now())));
/** Thay cả sản phẩm: ảnh nào không có trong photoUrls là bị gỡ. */
export const updateProduct = async (s: ZaloSession, id: string, input: ProductInput & { createdAt?: number }): Promise<Product> =>
  saved(readProduct, await command(s, 'product/update', { product_id: id, ...productParams(input, input.createdAt ?? Date.now()) }));
export async function deleteProducts(s: ZaloSession, catalogId: string, ids: readonly string[]): Promise<void> { await command(s, 'product/mdelete', { product_ids: ids, catalog_id: catalogId }); }
