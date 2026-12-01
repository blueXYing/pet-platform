/** Cover address pair as carried by the catalog snapshot and the §3.7 order card amendment. */
export type ServiceCoverLike = { coverUrl: string | null; coverUrlExpiresAt?: string | null }

/** Never synthesize a public object URL or keep using an expired signature. */
export function usableCoverUrl(cover: ServiceCoverLike | null, now = Date.now()): string | null {
  if (!cover || !cover.coverUrl || !/^https:\/\/[^/\s?#]+(?:\/|$)/.test(cover.coverUrl)) return null
  const expiry = Date.parse(cover.coverUrlExpiresAt || '')
  return Number.isFinite(expiry) && expiry > now ? cover.coverUrl : null
}
