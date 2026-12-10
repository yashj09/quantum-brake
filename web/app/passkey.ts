// All ceremonies stay on the app's own hostname, including on shared hosting domains.
type PrfExtension = { prf: { eval: { first: Uint8Array<ArrayBuffer> } } }

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length))
const unavailable = 'This device or browser does not support passkey unlock for this vault. Use your password.'

export function passkeyAvailable() {
  return typeof PublicKeyCredential !== 'undefined' && Boolean(navigator.credentials)
}

export async function createPasskey(salt: Uint8Array<ArrayBuffer>, rpId: string) {
  if (!passkeyAvailable() || !await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()) {
    throw new Error(unavailable)
  }
  const extensions: AuthenticationExtensionsClientInputs & PrfExtension = { prf: { eval: { first: salt } } }
  let credential: Credential | null
  try {
    credential = await navigator.credentials.create({ publicKey: {
      rp: { id: rpId, name: 'Quantum Brake' },
      user: { id: random(32), name: 'vault', displayName: 'Quantum Brake vault' },
      challenge: random(32),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: {
        authenticatorAttachment: 'platform', residentKey: 'required', requireResidentKey: true, userVerification: 'required',
      },
      attestation: 'none', extensions, timeout: 60_000,
    } })
  } catch {
    throw new Error('Passkey setup did not complete. Your vault still uses its password.')
  }
  if (!(credential instanceof PublicKeyCredential)) throw new Error(unavailable)
  return new Uint8Array(credential.rawId)
}

export async function assertPasskey(id: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, rpId: string) {
  if (!passkeyAvailable() || location.hostname !== rpId) throw new Error(unavailable)
  const extensions: AuthenticationExtensionsClientInputs & PrfExtension = { prf: { eval: { first: salt } } }
  let credential: Credential | null
  try {
    credential = await navigator.credentials.get({ publicKey: {
      rpId, challenge: random(32), allowCredentials: [{ type: 'public-key', id, transports: ['internal'] }],
      userVerification: 'required', extensions, timeout: 60_000,
    } })
  } catch {
    throw new Error('Passkey verification did not complete. Try again or use your password.')
  }
  if (!(credential instanceof PublicKeyCredential)) throw new Error(unavailable)
  const results = credential.getClientExtensionResults() as AuthenticationExtensionsClientOutputs & {
    prf?: { results?: { first?: ArrayBuffer } }
  }
  const first = results.prf?.results?.first
  if (!first || first.byteLength !== 32) throw new Error(unavailable)
  return first
}
