// API key check. Calls the queria.io check Worker (queria-api-keys) by service binding (KEYS), and
// rejects invalid keys, unregistered Origins and limit overruns before reading data.
// The same file is kept in geocoder, places, company-resolver, profile and maps
//
// The key is taken from the `key` query or `Authorization: Bearer`. Calls without a key are counted as trials
// per IP. When KEYS is absent (pnpm dev, tests) no check is done

export type KeyCheck = {
  api: string;
  key: string | null;
  origin: string | null;
  /** `Referer`. For calls without Origin (img, iframe), the check takes the caller's site from here */
  referer: string | null;
  ip: string | null;
};

export type KeyCheckResult =
  | { ok: true; tier: "trial" | "free" | "pro" }
  | {
      ok: false;
      status: 401 | 403 | 429;
      code: "invalid_key" | "origin_not_allowed" | "key_suspended" | "rate_limited";
      message: string;
    };

/** RPC of queria-api-keys */
export interface KeyService {
  check(input: KeyCheck): Promise<KeyCheckResult>;
}

/**
 * Look at the `key` query first, then `Authorization: Bearer`.
 * An Authorization that is not Bearer is passed as is and becomes an invalid key (401) at the check. It does not fall back to a keyless trial
 */
export const keyOf = (request: Request): string | null => {
  const query = new URL(request.url).searchParams.get("key");
  if (query) return query;
  const auth = request.headers.get("authorization");
  if (!auth) return null;
  return /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? auth;
};

export const checkKey = async (
  keys: KeyService | undefined,
  api: string,
  request: Request,
): Promise<KeyCheckResult> => {
  if (!keys) return { ok: true, tier: "trial" };
  // Wait here so a check failure reaches the caller's catch as the same Promise
  const result = await keys.check({
    api,
    key: keyOf(request),
    origin: request.headers.get("origin"),
    referer: request.headers.get("referer"),
    ip: request.headers.get("cf-connecting-ip"),
  });
  return result;
};

/** Queries removed from the response cache key. Avoids keeping the same answer separately per key */
export const withoutKey = (url: URL): URL => {
  const copy = new URL(url);
  copy.searchParams.delete("key");
  return copy;
};
