import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { SlidingWindowRateLimiter } from './src/server/rateLimiter.ts';
import { AiResponseCache } from './src/server/aiCache.ts';
import { verifyGooglePlaySubscription } from './src/server/playBillingVerifier.ts';
import { renderPrivacyPolicyHtml, renderTermsOfServiceHtml } from './src/server/legalPages.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const MODEL = 'gemini-3.1-flash-lite';
const FALLBACK_MODELS = [MODEL, 'gemini-3.5-flash-lite'];
const APP_VERSION = '1.0.0';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const MAX_IMAGE_BASE64_BYTES = 15 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const aiRateLimitPerMin = Math.max(5, Number(process.env.AI_RATE_LIMIT_PER_MIN || 60));
const aiLimiter = new SlidingWindowRateLimiter(aiRateLimitPerMin, 60_000);
const billingLimiter = new SlidingWindowRateLimiter(20, 60_000);
const aiCache = new AiResponseCache(250, 15 * 60_000);

function getClientIp(req: express.Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function executeWithModelFallback<T>(
  runner: (modelName: string) => Promise<T>
): Promise<{ result: T; modelUsed: string }> {
  let lastError: unknown;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < FALLBACK_MODELS.length; i++) {
      const candidateModel = FALLBACK_MODELS[i];
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race<T>([
          runner(candidateModel),
          new Promise<T>((_, reject) => {
            timer = setTimeout(() => reject(new Error('503_MODEL_TIMEOUT')), 4500);
          }),
        ]);
        if (timer) clearTimeout(timer);
        return { result, modelUsed: candidateModel };
      } catch (err) {
        if (timer) clearTimeout(timer);
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        const rateOrBusy =
          msg.includes('429') ||
          msg.includes('503') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('404') ||
          msg.includes('ECONNRESET');
        if (!rateOrBusy) {
          throw err;
        }
        const backoff = 220 + Math.floor(Math.random() * 180);
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
  }
  throw lastError;
}

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } {
  if (typeof dataUrl !== 'string') {
    throw new Error('Invalid base64 image data URL');
  }
  const match = dataUrl.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    throw new Error('Invalid base64 image data URL');
  }
  const mimeType = match[1].toLowerCase();
  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    throw new Error(`Unsupported image format (${mimeType}). Use JPEG, PNG, or WebP.`);
  }
  const cleanData = match[2].replace(/\s+/g, '');
  const estimatedBytes = Math.floor((cleanData.length * 3) / 4);
  if (estimatedBytes > MAX_IMAGE_BASE64_BYTES) {
    throw new Error('Image payload exceeds the 15 MB per-page limit.');
  }
  return { mimeType, data: cleanData };
}

function formatErrorStatus(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('GEMINI_API_KEY')) {
    return {
      status: 503,
      message: 'Cloud AI is currently unavailable on this server.',
    };
  }
  if (msg.includes('Invalid base64') || msg.includes('Unsupported image format')) {
    return { status: 400, message: msg };
  }
  if (msg.includes('15 MB')) {
    return { status: 413, message: msg };
  }
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
    return { status: 403, message: 'Cloud AI authentication failed. Verify server credentials.' };
  }
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'Cloud AI capacity is temporarily busy. Please try again in a moment.',
    };
  }
  return {
    status: 500,
    message: IS_PRODUCTION ? 'Cloud AI processing failed. Please try again.' : msg || 'Cloud AI processing failed.',
  };
}

function collectAndroidFiles(dir: string, baseDir: string): { path: string; sizeBytes: number }[] {
  if (!fs.existsSync(dir)) return [];
  const results: { path: string; sizeBytes: number }[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectAndroidFiles(full, baseDir));
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      results.push({
        path: path.relative(baseDir, full).replace(/\\/g, '/'),
        sizeBytes: stat.size,
      });
    }
  }
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

function createRateLimitMiddleware(limiter: SlidingWindowRateLimiter, bucket: string): express.RequestHandler {
  return (req, res, next) => {
    const key = `${bucket}:${getClientIp(req)}`;
    const result = limiter.check(key);
    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({
        error: `Too many requests. Please wait ${result.retryAfterSeconds}s and retry.`,
      });
      return;
    }
    next();
  };
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '20mb' }));

  // Baseline production security headers (iframe-compatible)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // CORS for Android Retrofit clients (no Origin header) + allowlisted web origins
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (allowedOrigins.length > 0 && origin) {
      if (allowedOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
      }
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Public Google Play Console Privacy Policy & Terms of Service pages
  const supportEmail = process.env.SUPPORT_EMAIL || 'support@novascan.app';
  app.get('/privacy', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderPrivacyPolicyHtml(supportEmail));
  });

  app.get('/terms', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderTermsOfServiceHtml(supportEmail));
  });

  app.get('/api/health', (_req, res) => {
    const androidDir = path.resolve(__dirname, 'android');
    const sourceExplorerEnabled = !IS_PRODUCTION || process.env.ENABLE_SOURCE_EXPLORER === 'true';
    const androidFiles = sourceExplorerEnabled ? collectAndroidFiles(androidDir, androidDir) : [];
    res.json({
      ok: true,
      service: 'nova-scan-backend',
      version: APP_VERSION,
      model: MODEL,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
      playBillingConfigured: Boolean(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim()),
      aiCache: aiCache.stats(),
      androidProjectFiles: androidFiles.length,
      endpoints: [
        'GET /api/health',
        'GET /privacy',
        'GET /terms',
        'POST /api/ai/ocr',
        'POST /api/ai/summarize',
        'POST /api/ai/translate',
        'POST /api/ai/extract-table',
        'POST /api/ai/qa',
        'POST /api/billing/verify',
      ],
    });
  });

  // Native Android Source Explorer (dev / preview inspection only; disabled in customer production)
  const sourceExplorerEnabled = !IS_PRODUCTION || process.env.ENABLE_SOURCE_EXPLORER === 'true';
  if (sourceExplorerEnabled) {
    app.get('/api/android/files', (_req, res) => {
      const androidDir = path.resolve(__dirname, 'android');
      const files = collectAndroidFiles(androidDir, androidDir);
      res.json({ root: 'android', count: files.length, files });
    });

    app.get('/api/android/file', (req, res) => {
      const rel = String(req.query.path || '').trim();
      if (!rel || rel.includes('..') || path.isAbsolute(rel)) {
        res.status(400).json({ error: 'Invalid relative file path' });
        return;
      }
      const androidDir = path.resolve(__dirname, 'android');
      const target = path.resolve(androidDir, rel);
      if (!target.startsWith(androidDir + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
        res.status(404).json({ error: 'Android source file not found' });
        return;
      }
      res.json({
        path: rel,
        content: fs.readFileSync(target, 'utf8'),
      });
    });
  }

  // Real Google Play Developer API v3 Server-Side Subscription Verification
  app.post('/api/billing/verify', createRateLimitMiddleware(billingLimiter, 'billing'), async (req, res) => {
    const body = (req.body ?? {}) as {
      packageName?: unknown;
      productId?: unknown;
      purchaseToken?: unknown;
    };

    const result = await verifyGooglePlaySubscription({
      packageName: typeof body.packageName === 'string' ? body.packageName : '',
      productId: typeof body.productId === 'string' ? body.productId : '',
      purchaseToken: typeof body.purchaseToken === 'string' ? body.purchaseToken : '',
    });

    res.status(result.httpStatus).json({
      verified: result.verified,
      status: result.status,
      tier: result.tier,
      expiryTime: result.expiryTime,
      autoRenewing: result.autoRenewing,
      orderId: result.orderId,
      error: result.error,
    });
  });

  // Rate-limit all Cloud AI routes per client IP
  app.use('/api/ai', createRateLimitMiddleware(aiLimiter, 'ai'));

  // Multimodal OCR + Classification + Key Extraction
  app.post('/api/ai/ocr', async (req, res) => {
    try {
      const { imageDataUrl } = (req.body ?? {}) as { imageDataUrl?: unknown };
      if (typeof imageDataUrl !== 'string' || !imageDataUrl.trim()) {
        res.status(400).json({ error: 'imageDataUrl is required' });
        return;
      }

      const img = parseDataUrl(imageDataUrl);
      const cacheKey = AiResponseCache.hashKey('ocr', `${img.mimeType}:${img.data}`);
      const cached = aiCache.get<Record<string, unknown>>(cacheKey);
      if (cached) {
        res.setHeader('X-AI-Cache', 'HIT');
        res.json(cached);
        return;
      }

      const ai = getAiClient();
      const { result: response, modelUsed } = await executeWithModelFallback((modelName) =>
        ai.models.generateContent({
          model: modelName,
          contents: {
            parts: [
              { inlineData: { mimeType: img.mimeType, data: img.data } },
              {
                text:
                  'Perform high-accuracy OCR on this scanned document image. Preserve reading order, lines, and paragraphs. ' +
                  'Also classify the document type, suggest a clean filename ending in .pdf (e.g. Invoice_2026_001.pdf), ' +
                  'summarize in 1-2 sentences, extract key points, extract receipt/invoice data if applicable, extract any tables, and detect any form fields.',
              },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                extractedText: { type: Type.STRING },
                language: { type: Type.STRING },
                ocrConfidence: {
                  type: Type.NUMBER,
                  description: 'Overall OCR confidence score from 0 to 100',
                },
                docType: {
                  type: Type.STRING,
                  description:
                    'One of: Invoice, Receipt, Contract, Notes, Form, ID Document, Business Card, Certificate, General',
                },
                suggestedFilename: { type: Type.STRING },
                summary: { type: Type.STRING },
                keyPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                receipt: {
                  type: Type.OBJECT,
                  nullable: true,
                  properties: {
                    merchant: { type: Type.STRING },
                    date: { type: Type.STRING },
                    subtotal: { type: Type.STRING },
                    tax: { type: Type.STRING },
                    total: { type: Type.STRING },
                    lineItems: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          description: { type: Type.STRING },
                          amount: { type: Type.STRING },
                        },
                      },
                    },
                  },
                },
                tables: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      headers: { type: Type.ARRAY, items: { type: Type.STRING } },
                      rows: {
                        type: Type.ARRAY,
                        items: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                    },
                  },
                },
                formFields: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      label: { type: Type.STRING },
                      value: { type: Type.STRING },
                      filled: { type: Type.BOOLEAN },
                    },
                  },
                },
              },
            },
          },
        })
      );

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
      aiCache.set(cacheKey, parsed);
      res.setHeader('X-AI-Cache', 'MISS');
      res.setHeader('X-AI-Model', modelUsed);
      res.json(parsed);
    } catch (err) {
      const { status, message } = formatErrorStatus(err);
      res.status(status).json({ error: message });
    }
  });

  // Document Summarization
  app.post('/api/ai/summarize', async (req, res) => {
    try {
      const { text, title } = (req.body ?? {}) as { text?: unknown; title?: unknown };
      if (typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Document text is required for summarization.' });
        return;
      }
      const safeTitle = typeof title === 'string' ? title.slice(0, 200) : 'Untitled';
      const clippedText = text.slice(0, 30_000);
      const cacheKey = AiResponseCache.hashKey('summarize', { safeTitle, clippedText });
      const cached = aiCache.get<Record<string, unknown>>(cacheKey);
      if (cached) {
        res.setHeader('X-AI-Cache', 'HIT');
        res.json(cached);
        return;
      }

      const ai = getAiClient();
      const { result: response, modelUsed } = await executeWithModelFallback((modelName) =>
        ai.models.generateContent({
          model: modelName,
          contents: `Document Title: ${safeTitle}\n\nDocument Content:\n${clippedText}`,
          config: {
            systemInstruction:
              'Summarize the document accurately based strictly on the provided text. Provide a concise executive summary, 3-5 key points, and concrete action items if present.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: { type: Type.STRING },
                keyPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                actionItems: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
            },
          },
        })
      );
      const parsed = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
      aiCache.set(cacheKey, parsed);
      res.setHeader('X-AI-Cache', 'MISS');
      res.setHeader('X-AI-Model', modelUsed);
      res.json(parsed);
    } catch (err) {
      const { status, message } = formatErrorStatus(err);
      res.status(status).json({ error: message });
    }
  });

  // Document Translation
  app.post('/api/ai/translate', async (req, res) => {
    try {
      const { text, targetLanguage } = (req.body ?? {}) as { text?: unknown; targetLanguage?: unknown };
      if (typeof text !== 'string' || !text.trim() || typeof targetLanguage !== 'string' || !targetLanguage.trim()) {
        res.status(400).json({ error: 'text and targetLanguage are required.' });
        return;
      }
      const safeLang = targetLanguage.trim().slice(0, 64);
      const clippedText = text.slice(0, 30_000);
      const cacheKey = AiResponseCache.hashKey('translate', { safeLang, clippedText });
      const cached = aiCache.get<Record<string, unknown>>(cacheKey);
      if (cached) {
        res.setHeader('X-AI-Cache', 'HIT');
        res.json(cached);
        return;
      }

      const ai = getAiClient();
      const { result: response, modelUsed } = await executeWithModelFallback((modelName) =>
        ai.models.generateContent({
          model: modelName,
          contents: `Translate the following document text into ${safeLang}, preserving formatting, numbers, dates, and paragraph breaks:\n\n${clippedText}`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                detectedSourceLanguage: { type: Type.STRING },
                translatedText: { type: Type.STRING },
              },
            },
          },
        })
      );
      const parsed = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
      aiCache.set(cacheKey, parsed);
      res.setHeader('X-AI-Cache', 'MISS');
      res.setHeader('X-AI-Model', modelUsed);
      res.json(parsed);
    } catch (err) {
      const { status, message } = formatErrorStatus(err);
      res.status(status).json({ error: message });
    }
  });

  // Table Extraction
  app.post('/api/ai/extract-table', async (req, res) => {
    try {
      const { text, imageDataUrl } = (req.body ?? {}) as { text?: unknown; imageDataUrl?: unknown };
      const safeText = typeof text === 'string' ? text.slice(0, 20_000) : '';
      const safeImage = typeof imageDataUrl === 'string' ? imageDataUrl : '';
      if (!safeText.trim() && !safeImage.trim()) {
        res.status(400).json({ error: 'Provide either document text or imageDataUrl to extract tables.' });
        return;
      }

      const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
      let imgHashInput = '';
      if (safeImage.trim()) {
        const img = parseDataUrl(safeImage);
        imgHashInput = `${img.mimeType}:${img.data}`;
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
      }
      const cacheKey = AiResponseCache.hashKey('extract-table', { safeText, imgHashInput });
      const cached = aiCache.get<Record<string, unknown>>(cacheKey);
      if (cached) {
        res.setHeader('X-AI-Cache', 'HIT');
        res.json(cached);
        return;
      }

      const ai = getAiClient();
      parts.push({
        text: `Extract all tabular data (line items, schedules, grids) from this document into clean spreadsheet-ready headers and rows.\n\nExtracted text context:\n${safeText}`,
      });

      const { result: response, modelUsed } = await executeWithModelFallback((modelName) =>
        ai.models.generateContent({
          model: modelName,
          contents: { parts },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                tables: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      headers: { type: Type.ARRAY, items: { type: Type.STRING } },
                      rows: {
                        type: Type.ARRAY,
                        items: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                    },
                  },
                },
              },
            },
          },
        })
      );
      const parsed = JSON.parse((response.text ?? '{"tables":[]}').trim()) as Record<string, unknown>;
      aiCache.set(cacheKey, parsed);
      res.setHeader('X-AI-Cache', 'MISS');
      res.setHeader('X-AI-Model', modelUsed);
      res.json(parsed);
    } catch (err) {
      const { status, message } = formatErrorStatus(err);
      res.status(status).json({ error: message });
    }
  });

  // Document Q&A
  app.post('/api/ai/qa', async (req, res) => {
    try {
      const { question, documentTitle, documentText, history } = (req.body ?? {}) as {
        question?: unknown;
        documentTitle?: unknown;
        documentText?: unknown;
        history?: Array<{ role?: string; text?: string }>;
      };

      if (typeof question !== 'string' || !question.trim() || typeof documentText !== 'string' || !documentText.trim()) {
        res.status(400).json({ error: 'question and documentText are required.' });
        return;
      }

      const safeTitle = typeof documentTitle === 'string' ? documentTitle.slice(0, 200) : 'Scanned Document';
      const safeQuestion = question.trim().slice(0, 2000);
      const clippedDoc = documentText.slice(0, 30_000);
      const historyBlock = (Array.isArray(history) ? history : [])
        .slice(-6)
        .filter((m) => m && typeof m.text === 'string')
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.text).slice(0, 1000)}`)
        .join('\n');

      const cacheKey = AiResponseCache.hashKey('qa', { safeTitle, safeQuestion, clippedDoc, historyBlock });
      const cached = aiCache.get<Record<string, unknown>>(cacheKey);
      if (cached) {
        res.setHeader('X-AI-Cache', 'HIT');
        res.json(cached);
        return;
      }

      const ai = getAiClient();
      const { result: response, modelUsed } = await executeWithModelFallback((modelName) =>
        ai.models.generateContent({
          model: modelName,
          contents: `Document: ${safeTitle}\n\n---\n${clippedDoc}\n---\n\nConversation so far:\n${historyBlock || '(none)'}\n\nUser Question: ${safeQuestion}`,
          config: {
            systemInstruction:
              'Answer strictly using facts present in the provided scanned document. If information is missing from the document, clearly state that it is not found in the document. Also return up to 3 short verbatim quote snippets from the document supporting your answer.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                answer: { type: Type.STRING },
                citations: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
            },
          },
        })
      );
      const parsed = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
      aiCache.set(cacheKey, parsed);
      res.setHeader('X-AI-Cache', 'MISS');
      res.setHeader('X-AI-Model', modelUsed);
      res.json(parsed);
    } catch (err) {
      const { status, message } = formatErrorStatus(err);
      res.status(status).json({ error: message });
    }
  });

  if (IS_PRODUCTION) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '7d' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NOVA SCAN server v${APP_VERSION} running on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start NOVA SCAN server:', err);
  process.exit(1);
});
