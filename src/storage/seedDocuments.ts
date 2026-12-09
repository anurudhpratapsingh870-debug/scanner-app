import {
  DEFAULT_ADJUSTMENTS,
  type DocumentRecord,
  type ScanPage,
} from '../types/document';
import {
  classifyDocument,
  extractEntities,
  extractLocalFormFields,
  extractLocalReceiptData,
  extractLocalTables,
} from '../ocr/localIntelligence';
import { IDENTITY_QUAD } from '../vision/perspective';

interface PaperSpec {
  width: number;
  height: number;
  paperTint: string;
  accentColor: string;
  headerTitle: string;
  headerSub: string;
  badgeText?: string;
  lines: string[];
  table?: { headers: string[]; rows: string[][] };
  footer?: string;
  simulateShadow?: boolean;
}

/**
 * Renders a realistic, crisp scanned paper document onto an HTML5 Canvas
 * so seed documents and sample live captures have genuine pixel data
 * that responds accurately to filters, perspective warping, and PDF export.
 */
export function renderRealisticDocumentCanvas(spec: PaperSpec): {
  dataUrl: string;
  width: number;
  height: number;
} {
  if (typeof document === 'undefined') {
    return { dataUrl: '', width: spec.width, height: spec.height };
  }

  const canvas = document.createElement('canvas');
  canvas.width = spec.width;
  canvas.height = spec.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl: '', width: spec.width, height: spec.height };

  // Paper base
  ctx.fillStyle = spec.paperTint;
  ctx.fillRect(0, 0, spec.width, spec.height);

  // Subtle paper fiber illumination gradient
  if (spec.simulateShadow) {
    const grad = ctx.createLinearGradient(0, 0, spec.width, spec.height);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.08)');
    grad.addColorStop(0.45, 'rgba(255, 255, 255, 0)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0.14)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, spec.width, spec.height);
  }

  const pad = 64;

  // Top accent bar
  ctx.fillStyle = spec.accentColor;
  ctx.fillRect(pad, 52, spec.width - pad * 2, 5);

  // Header
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 30px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(spec.headerTitle, pad, 102);

  ctx.fillStyle = '#475569';
  ctx.font = '500 16px "DM Sans", system-ui, sans-serif';
  ctx.fillText(spec.headerSub, pad, 130);

  if (spec.badgeText) {
    ctx.fillStyle = spec.accentColor;
    ctx.font = '700 14px "JetBrains Mono", monospace';
    const w = ctx.measureText(spec.badgeText).width;
    ctx.fillText(spec.badgeText, spec.width - pad - w, 102);
  }

  // Divider
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pad, 154);
  ctx.lineTo(spec.width - pad, 154);
  ctx.stroke();

  // Body lines
  let y = 194;
  for (const line of spec.lines) {
    if (line === '---') {
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad, y - 8);
      ctx.lineTo(spec.width - pad, y - 8);
      ctx.stroke();
      y += 16;
      continue;
    }
    const isHeading = line.startsWith('## ');
    const isBold = line.startsWith('**');
    const clean = line.replace(/^## /, '').replace(/\*\*/g, '');

    if (isHeading) {
      ctx.fillStyle = '#0F172A';
      ctx.font = '700 20px "Plus Jakarta Sans", system-ui, sans-serif';
      y += 8;
      ctx.fillText(clean, pad, y);
      y += 30;
    } else if (isBold) {
      ctx.fillStyle = '#0F172A';
      ctx.font = '700 17px "DM Sans", system-ui, sans-serif';
      ctx.fillText(clean, pad, y);
      y += 28;
    } else {
      ctx.fillStyle = '#1E293B';
      ctx.font = '400 16px "DM Sans", system-ui, sans-serif';
      ctx.fillText(clean, pad, y);
      y += 26;
    }
  }

  // Optional structured table
  if (spec.table) {
    y += 14;
    const tableW = spec.width - pad * 2;
    const colCount = spec.table.headers.length;
    const colW = tableW / colCount;

    // Header row
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(pad, y - 22, tableW, 34);
    ctx.strokeStyle = '#CBD5E1';
    ctx.strokeRect(pad, y - 22, tableW, 34);

    ctx.fillStyle = '#0F172A';
    ctx.font = '700 14px "DM Sans", system-ui, sans-serif';
    spec.table.headers.forEach((h, i) => {
      ctx.fillText(h, pad + i * colW + 10, y);
    });

    y += 34;
    ctx.font = '400 14px "JetBrains Mono", monospace';
    for (const row of spec.table.rows) {
      ctx.strokeStyle = '#E2E8F0';
      ctx.strokeRect(pad, y - 22, tableW, 32);
      ctx.fillStyle = '#1E293B';
      row.forEach((cell, i) => {
        ctx.fillText(cell, pad + i * colW + 10, y - 1);
      });
      y += 32;
    }
  }

  // Footer
  if (spec.footer) {
    ctx.strokeStyle = '#CBD5E1';
    ctx.beginPath();
    ctx.moveTo(pad, spec.height - 74);
    ctx.lineTo(spec.width - pad, spec.height - 74);
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = '400 13px "JetBrains Mono", monospace';
    ctx.fillText(spec.footer, pad, spec.height - 46);
  }

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.92),
    width: spec.width,
    height: spec.height,
  };
}

export type DeskStudioSampleVariant = 'invoice' | 'receipt' | 'form' | 'contract' | 'notes';

export function getDeskCameraSampleOcrText(variant: DeskStudioSampleVariant): string {
  switch (variant) {
    case 'invoice':
      return `NORTHSTAR SYSTEMS LLC
Invoice #NS-2026-418
Issued: December 4, 2026
Terms: NET 30
Bill To: Meridian Operations Group
Billing Email: ap@meridianops.example
Phone: +1 (415) 555-0192

Summary of Professional Services
Document workflow architecture, optical QA calibration, and PDF compliance audit.

Service Item | Hours | Rate | Amount
CV Pipeline Review | 16 | $150.00 | $2,400.00
PDF Accessibility QA | 10 | $140.00 | $1,400.00

Subtotal: $3,800.00
Sales Tax (8.5%): $323.00
Balance Due: $4,123.00
Remit Payment via ACH · Reference NS-2026-418 · Due January 3, 2027`;
    case 'receipt':
      return `KINETIC ROASTERS & PAPER
742 Market St, San Francisco · Receipt #8841
Date: December 6, 2026
Cashier: M. Lin
Card Ending: 4821 (Contactless)

Single Origin Pour Over $6.50
Archival Grid Notebook A5 $18.00
Fine Liner Ink Set (0.3mm) $14.50

Subtotal: $39.00
Sales Tax (8.625%): $3.36
Total: $42.36
Thank you for your purchase! support@kineticroasters.example`;
    case 'form':
      return `EQUIPMENT RELEASE APPLICATION FORM
Engineering Lab Operations · Form LAB-2026-09
Please print clearly or complete digitally before checkout.

Applicant Name: Elena Rostova
Department: Computer Vision Research
Work Email: elena.rostova@northlab.example
Phone: +1 (650) 555-0148
Checkout Date: 2026-12-06
Expected Return Date: 2026-12-20
Asset Serial Number: 
Supervisor Approval Signature: 

[x] Calibration certificate verified
[ ] Insurance rider attached
Return signed form to Lab Desk B-204 · labops@northlab.example`;
    case 'contract':
      return `MASTER SERVICE & NDA AGREEMENT
Agreement ID: MSA-2026-904
Effective Date: December 6, 2026
Client: Horizon Robotics Corp
Legal Contact: counsel@horizonrobotics.example

1. Deliverables & Acceptance
Provider shall deliver embedded OpenCV perspective warp modules and on-device OCR indexing.

2. Fee Schedule
Total Contract Value: $16,400.00
Payment Schedule: Net 15 upon delivery

3. Confidentiality
Both parties agree to protect all proprietary source code under AES-256-GCM encryption standards.`;
    case 'notes':
      return `OPTICAL ENGINEERING LAB NOTES — SESSION 14
Topic: Sub-Pixel Corner Refinement & Adaptive OCR Binarization
Date: December 5, 2026
Lead Researcher: Dr. S. Lindqvist (slindqvist@opticslab.example)

1. Sobel gradient magnitude highlights high-contrast paper boundaries against dark desk surfaces.
2. Exponential Moving Average (EMA) corner smoothing eliminates viewfinder jitter during handheld capture.
3. Bradley integral-image thresholding normalizes uneven lighting in O(1) operations per pixel.`;
  }
}

/**
 * Generates a slightly tilted photograph of a paper document on a dark desk
 * for testing real perspective boundary detection & homography correction in the Camera Studio!
 */
export function renderDeskCameraSampleCanvas(variant: DeskStudioSampleVariant): string {
  if (typeof document === 'undefined') return '';
  const w = 960;
  const h = 1240;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Dark slate walnut desk surface so document edges contrast sharply for Sobel detection
  const deskGrad = ctx.createLinearGradient(0, 0, w, h);
  deskGrad.addColorStop(0, '#1E242E');
  deskGrad.addColorStop(1, '#12161E');
  ctx.fillStyle = deskGrad;
  ctx.fillRect(0, 0, w, h);

  // Subtle desk grain lines
  ctx.strokeStyle = 'rgba(255,255,255,0.025)';
  for (let i = 0; i < h; i += 18) {
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(w, i + 6);
    ctx.stroke();
  }

  const pageSpec: PaperSpec =
    variant === 'invoice'
      ? {
          width: 780,
          height: 1020,
          paperTint: '#FAF9F5',
          accentColor: '#1D4ED8',
          headerTitle: 'NORTHSTAR SYSTEMS LLC',
          headerSub: 'Invoice #NS-2026-418 · Issued December 4, 2026',
          badgeText: 'NET 30',
          lines: [
            'Bill To: Meridian Operations Group',
            'Billing Email: ap@meridianops.example',
            'Phone: +1 (415) 555-0192',
            '---',
            '## Summary of Professional Services',
            'Document workflow architecture, optical QA calibration, and PDF compliance audit.',
            'Subtotal: $3,800.00',
            'Sales Tax (8.5%): $323.00',
            '**Balance Due: $4,123.00**',
          ],
          table: {
            headers: ['Service Item', 'Hours', 'Rate', 'Amount'],
            rows: [
              ['CV Pipeline Review', '16', '$150.00', '$2,400.00'],
              ['PDF Accessibility QA', '10', '$140.00', '$1,400.00'],
            ],
          },
          footer: 'Remit Payment via ACH · Reference NS-2026-418 · Due January 3, 2027',
          simulateShadow: true,
        }
      : variant === 'receipt'
      ? {
          width: 720,
          height: 980,
          paperTint: '#F8F7F2',
          accentColor: '#0F766E',
          headerTitle: 'KINETIC ROASTERS & PAPER',
          headerSub: '742 Market St, San Francisco · Receipt #8841',
          badgeText: 'PAID',
          lines: [
            'Date: December 6, 2026 · Cashier: M. Lin',
            'Card Ending: 4821 (Contactless)',
            '---',
            'Single Origin Pour Over              $6.50',
            'Archival Grid Notebook A5           $18.00',
            'Fine Liner Ink Set (0.3mm)          $14.50',
            '---',
            'Subtotal: $39.00',
            'Sales Tax (8.625%): $3.36',
            '**Total: $42.36**',
            '---',
            'Thank you for your purchase! support@kineticroasters.example',
          ],
          footer: 'POS #04 · Keep receipt for 30-day exchange',
          simulateShadow: true,
        }
      : variant === 'contract'
      ? {
          width: 780,
          height: 1020,
          paperTint: '#FAF9F6',
          accentColor: '#991B1B',
          headerTitle: 'MASTER SERVICE & NDA AGREEMENT',
          headerSub: 'Agreement ID: MSA-2026-904 · Effective December 6, 2026',
          badgeText: 'LEGAL',
          lines: [
            'Client: Horizon Robotics Corp',
            'Legal Contact: counsel@horizonrobotics.example',
            '---',
            '## 1. Deliverables & Acceptance',
            'Provider shall deliver embedded OpenCV perspective warp modules',
            'and on-device OCR indexing.',
            '## 2. Fee Schedule',
            '**Total Contract Value: $16,400.00 (Net 15 upon delivery)**',
            '## 3. Confidentiality',
            'Both parties agree to protect all proprietary source code under',
            'AES-256-GCM encryption standards.',
          ],
          footer: 'Signed & Executed · Horizon Robotics Legal Dept',
          simulateShadow: true,
        }
      : variant === 'notes'
      ? {
          width: 780,
          height: 1020,
          paperTint: '#FCFBF7',
          accentColor: '#4338CA',
          headerTitle: 'OPTICAL ENGINEERING LAB NOTES',
          headerSub: 'Session 14 · Sub-Pixel Corner Refinement & Adaptive OCR',
          badgeText: 'NOTES',
          lines: [
            'Date: December 5, 2026 · Lead: Dr. S. Lindqvist',
            'Contact: slindqvist@opticslab.example',
            '---',
            '## Key Findings',
            '1. Sobel gradient magnitude highlights high-contrast paper',
            '   boundaries against dark desk surfaces.',
            '2. Exponential Moving Average (EMA) corner smoothing eliminates',
            '   viewfinder jitter during handheld capture.',
            '3. Bradley integral-image thresholding normalizes uneven',
            '   lighting in O(1) operations per pixel.',
          ],
          footer: 'Optics Lab Archive · Notebook 14',
          simulateShadow: true,
        }
      : {
          width: 780,
          height: 1020,
          paperTint: '#FBFBF8',
          accentColor: '#334155',
          headerTitle: 'EQUIPMENT RELEASE APPLICATION FORM',
          headerSub: 'Engineering Lab Operations · Form LAB-2026-09',
          badgeText: 'FORM',
          lines: [
            'Please print clearly or complete digitally before checkout.',
            '---',
            'Applicant Name: Elena Rostova',
            'Department: Computer Vision Research',
            'Work Email: elena.rostova@northlab.example',
            'Phone: +1 (650) 555-0148',
            'Checkout Date: 2026-12-06',
            'Expected Return Date: 2026-12-20',
            'Asset Serial Number: ',
            'Supervisor Approval Signature: ',
            '---',
            '[x] Calibration certificate verified',
            '[ ] Insurance rider attached',
          ],
          footer: 'Return signed form to Lab Desk B-204 · labops@northlab.example',
          simulateShadow: true,
        };

  const docImg = renderRealisticDocumentCanvas(pageSpec);
  const tmpCanvas = document.createElement('canvas');
  tmpCanvas.width = pageSpec.width;
  tmpCanvas.height = pageSpec.height;
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-0.045);
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 14;

  // Draw crisp paper sheet with tilted borders so edge detector finds exact rotated rectangle
  const pw = w * 0.78;
  const ph = h * 0.78;
  ctx.fillStyle = pageSpec.paperTint;
  ctx.fillRect(-pw / 2, -ph / 2, pw, ph);
  ctx.shadowColor = 'transparent';

  // Render document content directly inside rotated coordinate space
  const sx = pw / pageSpec.width;
  const sy = ph / pageSpec.height;
  ctx.scale(sx, sy);
  ctx.translate(-pageSpec.width / 2, -pageSpec.height / 2);

  // Accent bar
  const pad = 64;
  ctx.fillStyle = pageSpec.accentColor;
  ctx.fillRect(pad, 52, pageSpec.width - pad * 2, 5);

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 30px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(pageSpec.headerTitle, pad, 102);

  ctx.fillStyle = '#475569';
  ctx.font = '500 16px "DM Sans", system-ui, sans-serif';
  ctx.fillText(pageSpec.headerSub, pad, 130);

  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pad, 154);
  ctx.lineTo(pageSpec.width - pad, 154);
  ctx.stroke();

  let y = 196;
  for (const line of pageSpec.lines) {
    if (line === '---') {
      ctx.strokeStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.moveTo(pad, y - 8);
      ctx.lineTo(pageSpec.width - pad, y - 8);
      ctx.stroke();
      y += 16;
      continue;
    }
    const clean = line.replace(/^## /, '').replace(/\*\*/g, '');
    ctx.fillStyle = line.startsWith('##') || line.startsWith('**') ? '#0F172A' : '#1E293B';
    ctx.font =
      line.startsWith('##')
        ? '700 20px "Plus Jakarta Sans", sans-serif'
        : line.startsWith('**')
        ? '700 17px "DM Sans", sans-serif'
        : '400 16px "DM Sans", sans-serif';
    ctx.fillText(clean, pad, y);
    y += 28;
  }

  if (pageSpec.footer) {
    ctx.fillStyle = '#64748B';
    ctx.font = '400 13px "JetBrains Mono", monospace';
    ctx.fillText(pageSpec.footer, pad, pageSpec.height - 46);
  }

  ctx.restore();
  void docImg;
  void tmpCanvas;
  return canvas.toDataURL('image/jpeg', 0.92);
}

function estimateBytes(dataUrl: string): number {
  const b64 = dataUrl.split(',')[1] ?? '';
  return Math.max(12_000, Math.round((b64.length * 3) / 4));
}

function buildSeedDocument(
  id: string,
  title: string,
  folder: string,
  tags: string[],
  favorite: boolean,
  createdOffsetHours: number,
  pagesSpec: { spec: PaperSpec; ocrText: string }[]
): DocumentRecord {
  const now = Date.now() - createdOffsetHours * 3600_000;
  const pages: ScanPage[] = pagesSpec.map((p, idx) => {
    const rendered = renderRealisticDocumentCanvas(p.spec);
    return {
      id: `${id}-p${idx + 1}`,
      pageNumber: idx + 1,
      originalDataUrl: rendered.dataUrl,
      processedDataUrl: rendered.dataUrl,
      width: rendered.width,
      height: rendered.height,
      quad: IDENTITY_QUAD,
      rotation: 0,
      filter: 'document',
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      ocrText: p.ocrText,
      annotations: [],
      createdAt: now,
    };
  });

  const combinedText = pages.map((p) => p.ocrText).join('\n\n');
  const classified = classifyDocument(combinedText);
  const entities = extractEntities(combinedText);
  const tables = extractLocalTables(combinedText);
  const receipt =
    classified.type === 'Receipt' || classified.type === 'Invoice'
      ? extractLocalReceiptData(combinedText)
      : null;
  const formFields = extractLocalFormFields(combinedText);

  const sizeBytes = pages.reduce((acc, p) => acc + estimateBytes(p.processedDataUrl), 0);

  return {
    id,
    title,
    docType: classified.type,
    folder,
    tags,
    pages,
    favorite,
    archived: false,
    trashed: false,
    inVault: false,
    sizeBytes,
    createdAt: now,
    updatedAt: now,
    intelligence: {
      language: 'English',
      entities,
      receipt,
      tables,
      formFields,
      ocrConfidence: 98,
      suggestedFilename: title,
      analyzedBy: 'local',
      lastAnalyzedAt: now,
    },
    metadata: {
      author: 'NOVA SCAN',
      subject: classified.type,
      keywords: tags.join(', '),
    },
  };
}

export function createInitialSeedDocuments(): DocumentRecord[] {
  const invoiceOcrP1 = `VANGUARD STUDIO ARCHITECTURE
Invoice #VS-2026-089
Issued: December 2, 2026
Due Date: January 1, 2027
Bill To: Atlas Mobility Labs
Email: accounts@atlasmobility.example
Phone: +1 (415) 555-0184

Item | Quantity | Unit Price | Line Total
Optical Calibration Module | 2 | $1,250.00 | $2,500.00
Document Archive Audit | 1 | $1,100.00 | $1,100.00
Quarterly Compliance Retainer | 1 | $850.00 | $850.00

Subtotal: $4,450.00
Sales Tax (8.25%): $367.13
Balance Due: $4,817.13`;

  const invoiceOcrP2 = `REMITTANCE & WIRE INSTRUCTIONS
Invoice #VS-2026-089 — Page 2
Beneficiary: Vanguard Studio Architecture LLC
Bank: Pacific Commercial Bank
Routing: 121000358
Reference Code: VS-2026-089
Questions: billing@vanguardstudio.example
Net 30 terms apply from invoice date.`;

  const receiptOcr = `VERVE COFFEE & STUDIO SUPPLIES
Receipt #4419
Date: December 5, 2026
Cashier: R. Patel · POS #02
Card Ending: 9014

Espresso Cortado $5.25
Archival Acid-Free Paper Ream $24.00
Drafting Scale Ruler 30cm $19.50
Archival Ink Refill Pack $12.75

Subtotal: $61.50
Sales Tax: $5.30
Total: $66.80
Thank you for your purchase!
support@vervestudio.example`;

  const contractOcrV1 = `CONSULTING SERVICES AGREEMENT
Effective Date: December 1, 2026
Between: Northbridge Design Group ("Client") and K. Takahashi ("Consultant")
Contact: legal@northbridge.example

1. Scope of Work
Consultant shall deliver mobile document processing architecture and optical QA benchmarks over a 12-week term.

2. Compensation
Client agrees to pay $14,500.00 upon milestone acceptance, payable Net 30.

3. Confidentiality & Governing Law
All proprietary algorithms and test datasets remain strictly confidential under the laws of the State of California.`;

  const contractOcrV2 = `CONSULTING SERVICES AGREEMENT (AMENDED)
Effective Date: December 5, 2026
Between: Northbridge Design Group ("Client") and K. Takahashi ("Consultant")
Contact: legal@northbridge.example

1. Scope of Work
Consultant shall deliver mobile document processing architecture, optical QA benchmarks, and PDF/A export validation over a 16-week term.

2. Compensation
Client agrees to pay $18,200.00 upon milestone acceptance, payable Net 15.

3. Confidentiality & Governing Law
All proprietary algorithms, encrypted vault keys, and test datasets remain strictly confidential under the laws of the State of California.`;

  const notesOcr = `UNIVERSITY LECTURE NOTES — COMPUTER VISION 402
Topic: Projective Geometry & Document Rectification
Date: November 28, 2026
Instructor: Prof. H. Morales (hmorales@university.example)

Key Takeaways:
- A planar homography H maps 4 non-collinear document corners to an upright rectangle with 8 degrees of freedom.
- Direct Linear Transform solves A*h = 0 via Gaussian elimination or SVD.
- Adaptive Bradley thresholding uses an integral image for O(1) local window means regardless of kernel radius.
- Illumination division removes uneven desk shadows before binarization.`;

  return [
    buildSeedDocument(
      'doc-invoice-2026-089',
      'Invoice_2026_089.pdf',
      'Finance',
      ['tax-deductible', 'urgent', 'invoice', 'Q4'],
      true,
      3,
      [
        {
          ocrText: invoiceOcrP1,
          spec: {
            width: 820,
            height: 1080,
            paperTint: '#FFFFFF',
            accentColor: '#1D4ED8',
            headerTitle: 'VANGUARD STUDIO ARCHITECTURE',
            headerSub: 'Invoice #VS-2026-089 · Issued December 2, 2026',
            badgeText: 'INVOICE',
            lines: [
              'Bill To: Atlas Mobility Labs',
              'Email: accounts@atlasmobility.example · +1 (415) 555-0184',
              'Due Date: January 1, 2027 (Net 30)',
              '---',
              '## Statement of Charges',
              'Subtotal: $4,450.00',
              'Sales Tax (8.25%): $367.13',
              '**Balance Due: $4,817.13**',
            ],
            table: {
              headers: ['Item', 'Qty', 'Unit Price', 'Line Total'],
              rows: [
                ['Optical Calibration', '2', '$1,250.00', '$2,500.00'],
                ['Archive Audit', '1', '$1,100.00', '$1,100.00'],
                ['Compliance Retainer', '1', '$850.00', '$850.00'],
              ],
            },
            footer: 'Page 1 of 2 · Vanguard Studio Architecture LLC',
          },
        },
        {
          ocrText: invoiceOcrP2,
          spec: {
            width: 820,
            height: 1080,
            paperTint: '#FFFFFF',
            accentColor: '#1D4ED8',
            headerTitle: 'REMITTANCE INSTRUCTIONS',
            headerSub: 'Invoice #VS-2026-089 · Payment Details',
            badgeText: 'PAGE 2',
            lines: [
              '## Domestic ACH & Wire Transfer',
              'Beneficiary: Vanguard Studio Architecture LLC',
              'Institution: Pacific Commercial Bank',
              'Routing Number: 121000358',
              'Reference Code: VS-2026-089',
              '---',
              'Please email remittance confirmation to billing@vanguardstudio.example.',
              'Standard Net 30 payment terms apply from invoice issue date.',
            ],
            footer: 'Page 2 of 2 · Thank you for your business',
          },
        },
      ]
    ),
    buildSeedDocument(
      'doc-receipt-dec-2026',
      'Receipt_December_2026.pdf',
      'Expenses',
      ['reimbursable', 'tax-deductible', 'receipt', 'supplies'],
      false,
      14,
      [
        {
          ocrText: receiptOcr,
          spec: {
            width: 720,
            height: 980,
            paperTint: '#FCFBF8',
            accentColor: '#0F766E',
            headerTitle: 'VERVE COFFEE & STUDIO SUPPLIES',
            headerSub: 'Receipt #4419 · December 5, 2026',
            badgeText: 'RECEIPT',
            lines: [
              'Cashier: R. Patel · POS #02 · Card Ending 9014',
              '---',
              'Espresso Cortado                          $5.25',
              'Archival Acid-Free Paper Ream            $24.00',
              'Drafting Scale Ruler 30cm                $19.50',
              'Archival Ink Refill Pack                 $12.75',
              '---',
              'Subtotal: $61.50',
              'Sales Tax: $5.30',
              '**Total: $66.80**',
              '---',
              'Thank you for your purchase! support@vervestudio.example',
            ],
            footer: 'Retain copy for expense reimbursement',
            simulateShadow: true,
          },
        },
      ]
    ),
    buildSeedDocument(
      'doc-contract-v1',
      'Contract_Northbridge_v1.pdf',
      'Legal',
      ['needs-review', 'contract', 'v1', 'draft'],
      false,
      48,
      [
        {
          ocrText: contractOcrV1,
          spec: {
            width: 820,
            height: 1080,
            paperTint: '#FFFFFF',
            accentColor: '#334155',
            headerTitle: 'CONSULTING SERVICES AGREEMENT',
            headerSub: 'Version 1.0 · Effective December 1, 2026',
            badgeText: 'CONTRACT',
            lines: [
              'Between: Northbridge Design Group ("Client") and K. Takahashi ("Consultant")',
              'Legal Contact: legal@northbridge.example',
              '---',
              '## 1. Scope of Work',
              'Consultant shall deliver mobile document processing architecture and',
              'optical QA benchmarks over a 12-week engagement term.',
              '## 2. Compensation',
              '**Client agrees to pay $14,500.00 upon milestone acceptance (Net 30).**',
              '## 3. Confidentiality & Governing Law',
              'All proprietary algorithms and test datasets remain strictly confidential',
              'under the laws of the State of California.',
            ],
            footer: 'Draft v1.0 · Northbridge Design Group',
          },
        },
      ]
    ),
    buildSeedDocument(
      'doc-contract-v2',
      'Contract_Northbridge_v2.pdf',
      'Legal',
      ['signed', 'contract', 'v2', 'final'],
      true,
      6,
      [
        {
          ocrText: contractOcrV2,
          spec: {
            width: 820,
            height: 1080,
            paperTint: '#FFFFFF',
            accentColor: '#1D4ED8',
            headerTitle: 'CONSULTING SERVICES AGREEMENT',
            headerSub: 'Version 2.0 (Amended) · Effective December 5, 2026',
            badgeText: 'AMENDED',
            lines: [
              'Between: Northbridge Design Group ("Client") and K. Takahashi ("Consultant")',
              'Legal Contact: legal@northbridge.example',
              '---',
              '## 1. Scope of Work',
              'Consultant shall deliver mobile document processing architecture,',
              'optical QA benchmarks, and PDF/A export validation over a 16-week term.',
              '## 2. Compensation',
              '**Client agrees to pay $18,200.00 upon milestone acceptance (Net 15).**',
              '## 3. Confidentiality & Governing Law',
              'All proprietary algorithms, encrypted vault keys, and test datasets',
              'remain strictly confidential under the laws of the State of California.',
            ],
            footer: 'Final Amended v2.0 · Northbridge Design Group',
          },
        },
      ]
    ),
    buildSeedDocument(
      'doc-notes-university',
      'Notes_University_CV402.pdf',
      'Study',
      ['notes', 'vision', 'university'],
      false,
      28,
      [
        {
          ocrText: notesOcr,
          spec: {
            width: 820,
            height: 1080,
            paperTint: '#FDFDFB',
            accentColor: '#4338CA',
            headerTitle: 'COMPUTER VISION 402 — LECTURE NOTES',
            headerSub: 'Projective Geometry & Document Rectification · Nov 28, 2026',
            badgeText: 'NOTES',
            lines: [
              'Instructor: Prof. H. Morales · hmorales@university.example',
              '---',
              '## Key Takeaways',
              '1. A planar homography H maps 4 non-collinear document corners to an',
              '   upright rectangle with 8 degrees of freedom.',
              '2. Direct Linear Transform solves A*h = 0 via Gaussian elimination.',
              '3. Adaptive Bradley thresholding uses an integral image for O(1)',
              '   local window means regardless of kernel radius.',
              '4. Illumination division removes uneven desk shadows before OCR.',
            ],
            footer: 'Computer Science Dept · Lecture 11',
          },
        },
      ]
    ),
  ];
}
