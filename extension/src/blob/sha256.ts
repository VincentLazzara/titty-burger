/** Lowercase hex SHA-256 of the bytes, with SubtleCrypto. */
export async function sha256Hex(data: Blob | ArrayBuffer | Uint8Array): Promise<string> {
  // A view is digested in place: a copy of a large file (a video) would hold it twice.
  const buffer =
    data instanceof Blob
      ? await data.arrayBuffer()
      : (data as Uint8Array<ArrayBuffer> | ArrayBuffer);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}
