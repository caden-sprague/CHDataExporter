/** Kept in sync with package.json#version; used for the User-Agent and cache invalidation. */
export const VERSION = '0.1.0';

/** Bump when hash/cache semantics change; old scan caches are discarded on mismatch. */
export const CACHE_VERSION = 2;

/** The only manifest layout this build reads/writes. */
export const MANIFEST_VERSION = 1;
