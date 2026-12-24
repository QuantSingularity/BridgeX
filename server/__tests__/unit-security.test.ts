import {
  generateAccounts,
  generateTransactions,
} from "../src/adapters/sandbox";
import { decrypt, encrypt } from "../src/utils/crypto";
import { escapeHtml } from "../src/utils/html";
import { assertSafeWebhookUrl, isPublicAddress } from "../src/utils/network";

describe("authenticated encryption", () => {
  test("rejects tampered ciphertext", () => {
    const [version, iv, tag, data] = encrypt("token").split(":");
    const flipped = (data[0] === "0" ? "1" : "0") + data.slice(1);
    expect(() => decrypt([version, iv, tag, flipped].join(":"))).toThrow();
  });
});

describe("webhook target validation", () => {
  test.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "::1",
    "fd00::1",
    "::ffff:127.0.0.1",
  ])("blocks %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  test.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])(
    "allows %s",
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  test.each([
    "http://example.com/hook",
    "https://127.0.0.1/hook",
    "https://[::1]/hook",
    "https://2130706433/hook",
    "https://user:pass@8.8.8.8/hook",
    "not a url",
  ])("rejects %s", async (url) => {
    await expect(assertSafeWebhookUrl(url)).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("HTML escaping", () => {
  test("neutralises markup", () => {
    expect(escapeHtml(`<img src="x">`)).toBe("&lt;img src=&quot;x&quot;&gt;");
  });
});

describe("sandbox history", () => {
  const accounts = generateAccounts("chase", "app-1");
  const today = new Date("2026-03-10T12:00:00Z");
  const tomorrow = new Date("2026-03-11T12:00:00Z");

  test("a transaction keeps its date and amount across days", () => {
    const later = new Map(
      generateTransactions(accounts, 90, tomorrow).map((t) => [t.id, t]),
    );
    const earlier = generateTransactions(accounts, 89, today);
    expect(earlier.length).toBeGreaterThan(0);
    for (const txn of earlier) {
      expect(later.get(txn.id)).toMatchObject({
        date: txn.date,
        amount: txn.amount,
        merchantName: txn.merchantName,
      });
    }
  });

  test("merchants always map to the same category", () => {
    const categories = new Map<string, string>();
    for (const txn of generateTransactions(accounts, 365, today)) {
      const category = txn.category.join("/");
      const merchant = txn.merchantName!;
      expect(categories.get(merchant) ?? category).toBe(category);
      categories.set(merchant, category);
    }
  });

  test("recent activity includes debits", () => {
    const recent = generateTransactions(accounts, 14, today);
    expect(recent.some((t) => t.type === "debit")).toBe(true);
  });
});
