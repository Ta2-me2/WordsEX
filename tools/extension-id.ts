import { createHash } from "node:crypto";

/**
 * Публичный ключ для `manifest.key`. Закрепляет ID расширения: без него
 * распакованная в другую папку версия получает новый ID и пустые хранилища.
 * Закрытый ключ — `~/.words-ex/key.pem`, в репозиторий не кладём.
 */
export const MANIFEST_KEY =
	"MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAw9wYiomoVzn91+WtykKmG4W0Y7KOdpUSujxR/GUGtGkgQp4uQZ1+hzP1SER/pYpHg1IGKFIRqigVaFStIvBwxVLdDF6ICa1o12bpKE+kU6qPEDzgd15xOUUg/kZZQNlHVj3LjPFUql7dLmuAbktyVZYsR6CuuJ/xQvyqcJmMGiU4mPrbYlz3UIYIMLgD+VmcbuwYKbNezmv/K7K/5mAZowR5Nw4HMYdoyP7hcI+djkt2s7UvOWVYfL6xuFhJpbfSgFrhfo9z0gLV96bE1CmiMPEx6KYija9bbeelMEzCCS6IwsHdPWtgiZG2n5INjk81IrjIsPkePxlTU+uA4E8DawIDAQAB";

/** ID, который Chrome выдаёт расширению с `MANIFEST_KEY`. Посчитан через openssl. */
export const EXTENSION_ID = "lmnfdianmjjpnibeccgjmfamhmhgeedj";

/** ID расширения так же, как его считает Chrome: SHA-256 от DER-ключа, 32 hex-символа в алфавите a–p. */
export function extensionIdFromKey(base64Key: string): string {
	const hex = createHash("sha256")
		.update(Buffer.from(base64Key, "base64"))
		.digest("hex");
	return [...hex.slice(0, 32)]
		.map((c) => String.fromCharCode(97 + Number.parseInt(c, 16)))
		.join("");
}
