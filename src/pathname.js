// Naming rules of the product files store on tabler.io. They mirror
// `packages/storage/product-files.ts` in tabler-websites; the site validates the
// pathname again, these checks only fail early with a readable message.

export const PREFIX = 'products';
export const CONTENT_TYPE = 'application/zip';
export const EXTENSION = '.zip';
/** 1 GB, the limit of the store. */
export const MAX_SIZE = 1024 * 1024 * 1024;

const PRODUCT_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Two or three numeric parts: packages ship both as `3.0` and as `1.6.1`.
const VERSION_REGEX = /^\d+\.\d+(\.\d+)?(-[0-9A-Za-z.]+)?$/;
const VERSIONED_FILE_NAME_REGEX = /^.+?[-_ ]v?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.]+)?)\.zip$/i;

export function isProductId(product) {
  return PRODUCT_REGEX.test(product);
}

export function isVersion(version) {
  return VERSION_REGEX.test(version);
}

/** `1.6.1` out of `tabler-1.6.1.zip` or `tabler-icons-v3.40.0.zip`; null when the name has no version. */
export function versionFromFileName(fileName) {
  return VERSIONED_FILE_NAME_REGEX.exec(fileName.trim())?.[1] ?? null;
}

/** Turns a file name into one that is safe inside a pathname. */
export function sanitizeFileName(name) {
  const base = name
    .trim()
    .replace(/\.zip$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 96);

  return `${base || 'file'}${EXTENSION}`;
}

/** `products/<product>/<version>/<file name>`. Throws when a part is not acceptable. */
export function buildPathname({ product, version, fileName }) {
  if (!isProductId(product)) {
    throw new Error(`Invalid product "${product}": expected a package id such as "ui" or "icons".`);
  }

  if (!isVersion(version)) {
    throw new Error(`Invalid version "${version}": expected something like 1.2 or 1.2.3.`);
  }

  return `${PREFIX}/${product}/${version}/${sanitizeFileName(fileName)}`;
}
