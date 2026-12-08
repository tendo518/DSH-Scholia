/**
 * Short stable hashes, for cache directories and build versions.
 *
 * Identities that must survive a restart — annotation store file names — use a
 * cryptographic digest instead; these only need to be cheap and stable within a
 * process lifetime.
 */

/**
 * Hash text into a short identifier.
 * @param text - the identity text.
 * @returns eight hexadecimal characters.
 */
export function shortHash(text: string) {
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
