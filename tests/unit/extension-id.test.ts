import { describe, expect, it } from "vitest";
import {
	EXTENSION_ID,
	extensionIdFromKey,
	MANIFEST_KEY,
} from "../../tools/extension-id";

describe("extensionIdFromKey", () => {
	it("совпадает с ID, посчитанным openssl для ключа манифеста", () => {
		// openssl rsa -in key.pem -pubout -outform DER | shasum -a 256 | head -c 32 | tr 0-9a-f a-p
		expect(extensionIdFromKey(MANIFEST_KEY)).toBe(EXTENSION_ID);
	});

	it("даёт 32 буквы a–p для любого ключа", () => {
		expect(extensionIdFromKey("AAAA")).toMatch(/^[a-p]{32}$/);
	});
});
