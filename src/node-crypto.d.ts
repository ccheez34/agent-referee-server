// The one built-in the server takes from Node's names: a hash that answers at once (crypto.subtle only answers later).
// The Workers runtime has it (nodejs_compat); its type package doesn't describe it.
declare module "node:crypto" {
  export function createHash(algorithm: "sha256"): { update(data: Uint8Array): { digest(): Uint8Array } };
}
