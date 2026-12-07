export type QrPayloadType = 'url' | 'wifi' | 'upi' | 'email' | 'phone' | 'vcard' | 'text';

export interface ParsedQrPayload {
  raw: string;
  type: QrPayloadType;
  title: string;
  details: string;
  safeActionUrl?: string;
}

/**
 * Safely parses QR / Barcode payloads and blocks unsafe URI schemes (javascript:, data:, file:).
 */
export function parseQrPayload(rawInput: string): ParsedQrPayload {
  const raw = rawInput.trim();
  if (!raw) {
    return { raw: '', type: 'text', title: 'Empty QR Code', details: '' };
  }

  // Wi-Fi QR format: WIFI:T:WPA;S:NetworkName;P:Password;;
  if (/^WIFI:/i.test(raw)) {
    const ssid = raw.match(/S:([^;]+)/)?.[1] ?? 'Unknown Network';
    const security = raw.match(/T:([^;]+)/)?.[1] ?? 'Open';
    const pass = raw.match(/P:([^;]+)/)?.[1];
    return {
      raw,
      type: 'wifi',
      title: `Wi-Fi Network: ${ssid}`,
      details: pass ? `Security: ${security} · Password captured` : `Security: ${security}`,
    };
  }

  // UPI Payment QR
  if (/^upi:\/\/pay\?/i.test(raw)) {
    const params = new URLSearchParams(raw.slice(raw.indexOf('?') + 1));
    const pa = params.get('pa') ?? 'Merchant';
    const pn = params.get('pn') ?? pa;
    const am = params.get('am');
    return {
      raw,
      type: 'upi',
      title: `UPI Payment: ${pn}`,
      details: am ? `VPA: ${pa} · Amount: ${am}` : `VPA: ${pa}`,
    };
  }

  // vCard Contact
  if (/^BEGIN:VCARD/i.test(raw)) {
    const fn = raw.match(/FN:([^\r\n]+)/i)?.[1] ?? 'Contact Card';
    const org = raw.match(/ORG:([^\r\n]+)/i)?.[1];
    return {
      raw,
      type: 'vcard',
      title: `Contact: ${fn}`,
      details: org ? `Organization: ${org}` : 'vCard contact details detected',
    };
  }

  // Email
  if (/^mailto:/i.test(raw)) {
    const addr = raw.replace(/^mailto:/i, '').split('?')[0];
    return {
      raw,
      type: 'email',
      title: `Email: ${addr}`,
      details: 'Tap copy or compose mail',
      safeActionUrl: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) ? `mailto:${addr}` : undefined,
    };
  }

  // Phone
  if (/^tel:/i.test(raw)) {
    const num = raw.replace(/^tel:/i, '').replace(/[^0-9+\-\s()]/g, '');
    return {
      raw,
      type: 'phone',
      title: `Phone: ${num}`,
      details: 'Phone number detected',
      safeActionUrl: num ? `tel:${num}` : undefined,
    };
  }

  // Safe HTTP/HTTPS URLs only (strictly reject javascript:, data:, vbscript:, file:)
  try {
    const parsedUrl = new URL(raw);
    if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') {
      return {
        raw,
        type: 'url',
        title: parsedUrl.hostname,
        details: parsedUrl.href,
        safeActionUrl: parsedUrl.href,
      };
    }
    return {
      raw,
      type: 'text',
      title: 'Blocked Unsafe URI Scheme',
      details: `Protocol ${parsedUrl.protocol} is displayed as plain text for safety.`,
    };
  } catch {
    // Plain text / barcode serial / tracking code
    return {
      raw,
      type: 'text',
      title: 'Scanned Text / Barcode',
      details: raw,
    };
  }
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement): Promise<Array<{ rawValue?: string; format?: string }>>;
}

/**
 * Uses native hardware-accelerated BarcodeDetector when supported by Chromium / Android WebView.
 */
export async function detectBarcodesInElement(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): Promise<Array<{ format: string; parsed: ParsedQrPayload }>> {
  const Ctor = (globalThis as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike })
    .BarcodeDetector;
  if (!Ctor) return [];
  try {
    const detector = new Ctor({
      formats: ['qr_code', 'ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'pdf417', 'data_matrix'],
    });
    const hits = await detector.detect(source);
    return hits
      .filter((h) => Boolean(h.rawValue))
      .map((h) => ({
        format: h.format || 'qr_code',
        parsed: parseQrPayload(h.rawValue || ''),
      }));
  } catch {
    return [];
  }
}
