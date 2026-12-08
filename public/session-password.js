function encodeBase64(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function requireWebCrypto() {
  const webCrypto = globalThis.crypto;
  if (!globalThis.isSecureContext || !webCrypto || !webCrypto.subtle) {
    throw new Error(
      "Password verification requires HTTPS. On a phone, open the deployed HTTPS URL; localhost works only when the app is running on that same phone."
    );
  }
  return webCrypto;
}

export function createSessionPasswordSalt() {
  const salt = requireWebCrypto().getRandomValues(new Uint8Array(16));
  return encodeBase64(salt);
}

export async function deriveSessionPasswordProof(password, encodedSalt) {
  const webCrypto = requireWebCrypto();
  const salt = Uint8Array.from(atob(encodedSalt), (character) =>
    character.charCodeAt(0)
  );
  const key = await webCrypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const proof = await webCrypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: 150000,
      hash: "SHA-256"
    },
    key,
    256
  );
  return encodeBase64(new Uint8Array(proof));
}
