/**
 * Outbound request guards that stop webhooks from reaching internal services
 * (server-side request forgery).
 */
import dns from "dns";
import http from "http";
import https from "https";
import net from "net";
import { config } from "../config";
import { HttpError } from "../errors";

const blocked = new net.BlockList();

const BLOCKED_IPV4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];
const BLOCKED_IPV6: [string, number][] = [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
];
BLOCKED_IPV4.forEach(([ip, bits]) => blocked.addSubnet(ip, bits, "ipv4"));
BLOCKED_IPV6.forEach(([ip, bits]) => blocked.addSubnet(ip, bits, "ipv6"));

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 0) return false;
  return !blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

export async function assertSafeWebhookUrl(raw: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "A valid https URL is required");
  }

  const allowPrivate = config.webhook.allowPrivateTargets;
  const protocolOk =
    url.protocol === "https:" || (allowPrivate && url.protocol === "http:");
  if (!protocolOk || url.username || url.password) {
    throw new HttpError(400, "A valid https URL is required");
  }
  if (allowPrivate) return;

  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host)
    ? [host]
    : (
        await dns.promises.lookup(host, { all: true }).catch(() => {
          throw new HttpError(400, "Webhook host could not be resolved");
        })
      ).map((entry) => entry.address);

  if (!addresses.every(isPublicAddress)) {
    throw new HttpError(400, "Webhook URL must resolve to a public address");
  }
}

/**
 * Re-checks the address at connection time, so a DNS record that changes after
 * validation cannot redirect a delivery to an internal host.
 */
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const unsafe =
      !config.webhook.allowPrivateTargets &&
      !addresses.every((entry) => isPublicAddress(entry.address));
    if (unsafe) {
      return callback(new Error("Webhook host is not public"), "", 4);
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

export const webhookHttpAgent = new http.Agent({ lookup: guardedLookup });
export const webhookHttpsAgent = new https.Agent({ lookup: guardedLookup });
