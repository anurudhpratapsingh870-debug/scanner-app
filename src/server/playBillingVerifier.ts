import crypto from 'crypto';

export interface PlayServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface PlayVerificationInput {
  packageName: string;
  productId: string;
  purchaseToken: string;
}

export interface PlayVerificationResult {
  httpStatus: number;
  verified: boolean;
  status: string;
  tier?: 'PRO_MONTHLY' | 'PRO_ANNUAL' | 'FREE';
  expiryTime?: string;
  autoRenewing?: boolean;
  orderId?: string;
  error?: string;
}

const ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

let cachedAccessToken: { token: string; expiresAtMs: number; clientEmail: string } | null = null;

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function parseServiceAccountJson(raw: string): PlayServiceAccount {
  const trimmed = raw.trim();
  const decoded = trimmed.startsWith('{')
    ? trimmed
    : Buffer.from(trimmed, 'base64').toString('utf8');
  const parsed = JSON.parse(decoded) as Partial<PlayServiceAccount>;
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON must contain client_email and private_key.');
  }
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key.replace(/\\n/g, '\n'),
    token_uri: parsed.token_uri || DEFAULT_TOKEN_URI,
  };
}

export function createServiceAccountJwt(
  account: PlayServiceAccount,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: account.client_email,
      scope: ANDROID_PUBLISHER_SCOPE,
      aud: account.token_uri || DEFAULT_TOKEN_URI,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    })
  );
  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(account.private_key));
  return `${signingInput}.${signature}`;
}

export function mapPlaySubscriptionResponse(
  productId: string,
  payload: {
    subscriptionState?: string;
    latestOrderId?: string;
    lineItems?: Array<{
      productId?: string;
      expiryTime?: string;
      autoRenewingPlan?: { autoRenewEnabled?: boolean };
    }>;
  }
): PlayVerificationResult {
  const state = payload.subscriptionState || 'SUBSCRIPTION_STATE_UNSPECIFIED';
  const active =
    state === 'SUBSCRIPTION_STATE_ACTIVE' ||
    state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD';

  const matchedLine =
    payload.lineItems?.find((li) => li.productId === productId) ?? payload.lineItems?.[0];

  const tier = !active
    ? 'FREE'
    : productId.includes('annual')
      ? 'PRO_ANNUAL'
      : 'PRO_MONTHLY';

  return {
    httpStatus: 200,
    verified: active,
    status: state,
    tier,
    expiryTime: matchedLine?.expiryTime,
    autoRenewing: matchedLine?.autoRenewingPlan?.autoRenewEnabled ?? false,
    orderId: payload.latestOrderId,
  };
}

async function fetchGoogleAccessToken(account: PlayServiceAccount): Promise<string> {
  const now = Date.now();
  if (
    cachedAccessToken &&
    cachedAccessToken.clientEmail === account.client_email &&
    cachedAccessToken.expiresAtMs - 60_000 > now
  ) {
    return cachedAccessToken.token;
  }

  const assertion = createServiceAccountJwt(account);
  const tokenRes = await fetch(account.token_uri || DEFAULT_TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!tokenRes.ok) {
    const body = await tokenRes.text();
    throw new Error(`Google OAuth2 token exchange failed (${tokenRes.status}): ${body.slice(0, 200)}`);
  }

  const data = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Google OAuth2 response did not contain an access_token.');
  }

  cachedAccessToken = {
    token: data.access_token,
    expiresAtMs: now + (data.expires_in ?? 3600) * 1000,
    clientEmail: account.client_email,
  };
  return data.access_token;
}

/**
 * Verifies a Google Play Billing subscription purchase token against
 * Google Play Developer API v3 (purchases.subscriptionsv2.get).
 */
export async function verifyGooglePlaySubscription(
  input: PlayVerificationInput,
  env: NodeJS.ProcessEnv = process.env
): Promise<PlayVerificationResult> {
  const packageName = input.packageName.trim();
  const productId = input.productId.trim();
  const purchaseToken = input.purchaseToken.trim();

  if (!packageName || !productId || !purchaseToken) {
    return {
      httpStatus: 400,
      verified: false,
      status: 'invalid_request',
      error: 'packageName, productId, and purchaseToken are required for Play Billing verification.',
    };
  }

  const allowedPackages = (env.ANDROID_PACKAGE_NAME || 'com.novascan.app')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!allowedPackages.includes(packageName) && !allowedPackages.includes(packageName.replace(/\.debug$/, ''))) {
    return {
      httpStatus: 403,
      verified: false,
      status: 'unauthorized_package',
      error: `Package ${packageName} is not authorized on this NOVA SCAN backend.`,
    };
  }

  const allowedSkus = (env.ALLOWED_PLAY_SKUS || 'novascan_pro_monthly,novascan_pro_annual')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!allowedSkus.includes(productId)) {
    return {
      httpStatus: 400,
      verified: false,
      status: 'unknown_product_id',
      error: `Product ${productId} is not a recognized NOVA SCAN subscription SKU.`,
    };
  }

  const rawServiceAccount = env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim();
  if (!rawServiceAccount) {
    return {
      httpStatus: 501,
      verified: false,
      status: 'play_publisher_credentials_not_configured',
      error:
        'Google Play Developer API service account credentials (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) are not configured on this server.',
    };
  }

  try {
    const account = parseServiceAccountJson(rawServiceAccount);
    const accessToken = await fetchGoogleAccessToken(account);
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
      packageName
    )}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;

    const playRes = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });

    if (playRes.status === 404 || playRes.status === 400 || playRes.status === 410) {
      return {
        httpStatus: 200,
        verified: false,
        status: 'PURCHASE_TOKEN_INVALID_OR_EXPIRED',
        tier: 'FREE',
      };
    }

    if (!playRes.ok) {
      const errText = await playRes.text();
      return {
        httpStatus: 502,
        verified: false,
        status: 'play_api_error',
        error: `Google Play Developer API returned HTTP ${playRes.status}: ${errText.slice(0, 180)}`,
      };
    }

    const payload = (await playRes.json()) as Parameters<typeof mapPlaySubscriptionResponse>[1];
    return mapPlaySubscriptionResponse(productId, payload);
  } catch (err) {
    return {
      httpStatus: 500,
      verified: false,
      status: 'verification_exception',
      error: err instanceof Error ? err.message : 'Failed to verify purchase token with Google Play.',
    };
  }
}
