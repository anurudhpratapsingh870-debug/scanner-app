export interface Point {
  x: number; // normalized 0..1 or pixel coordinates depending on context
  y: number;
}

export type QuadPoints = [Point, Point, Point, Point]; // [TL, TR, BR, BL]

export type FilterPreset =
  | 'original'
  | 'auto_enhance'
  | 'document'
  | 'bw'
  | 'grayscale'
  | 'color'
  | 'magic_color'
  | 'photo'
  | 'high_contrast'
  | 'natural'
  | 'clean_background'
  | 'whiteboard'
  | 'chalkboard'
  | 'thermal_receipt'
  | 'stamp_signature';

export type DeblurPreset = 'standard' | 'hd_deblur' | 'ultra_ink' | 'custom';

export interface ImageAdjustments {
  brightness: number; // -100 to 100
  contrast: number; // -100 to 100
  saturation: number; // -100 to 100
  sharpness: number; // 0 to 100
  threshold: number; // 0 to 255 (used in bw/clean modes)
  deblurStrength?: number; // 0 to 100 (master 3-stage de-blur & ink restoration strength)
  deblurPreset?: DeblurPreset;
  illuminationStrength?: number; // 0 to 100 (Stage 1: 35x35 Illumination Division)
  deconvolutionStrength?: number; // 0 to 100 (Stage 2: Dual-Scale Wiener Deconvolution)
  shockFilterStrength?: number; // 0 to 100 (Stage 3: Morphological Shock-Filter Ink Restoration)
  deskewAngle?: number; // -15 to +15 degrees fine text-line straightening
  glareReduction?: number; // 0 to 100 specular reflection & lamp hotspot suppression
  fingerRemoval?: number; // 0 to 100 border-connected finger/thumb detection & paper inpainting
  moireRemoval?: number; // 0 to 100 chromatic & periodic screen-grid descreening
  bleedThroughSuppression?: number; // 0 to 100 reverse-side ink show-through suppression
  creaseFlattening?: number; // 0 to 100 anisotropic linear fold-crease shadow flattening
}

export const DEFAULT_ADJUSTMENTS: ImageAdjustments = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  sharpness: 15,
  threshold: 145,
  deblurStrength: 25,
  deblurPreset: 'standard',
  illuminationStrength: 25,
  deconvolutionStrength: 25,
  shockFilterStrength: 25,
  deskewAngle: 0,
  glareReduction: 0,
  fingerRemoval: 0,
  moireRemoval: 0,
  bleedThroughSuppression: 0,
  creaseFlattening: 0,
};

export interface PageAnnotation {
  id: string;
  type: 'text' | 'highlight' | 'signature' | 'note';
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  width: number; // normalized 0..1
  height: number; // normalized 0..1
  text?: string;
  color?: string;
  imageDataUrl?: string; // for signatures or stamped images
  fontSize?: number;
}

export type SpineSide = 'left' | 'right' | 'both';

export interface ScanPage {
  id: string;
  pageNumber: number;
  originalDataUrl: string; // preserved non-destructively
  processedDataUrl: string;
  width: number;
  height: number;
  quad: QuadPoints; // normalized 0..1 corners on original image
  edgeCurves?: QuadPoints; // normalized 0..1 curved mid-edge points [TM, RM, BM, LM]
  spineStretch?: number; // 0 to 100 (3D vertical curvature & book-spine foreshortening compensation)
  spineSide?: SpineSide; // which margin has cylindrical book-spine foreshortening
  rotation: 0 | 90 | 180 | 270;
  filter: FilterPreset;
  adjustments: ImageAdjustments;
  ocrText: string;
  annotations: PageAnnotation[];
  bookmarked?: boolean;
  createdAt: number;
}

export type DocumentType =
  | 'Invoice'
  | 'Receipt'
  | 'Contract'
  | 'Notes'
  | 'Form'
  | 'ID Document'
  | 'Business Card'
  | 'Certificate'
  | 'General';

export type TagColorKey =
  | 'crimson'
  | 'amber'
  | 'emerald'
  | 'cobalt'
  | 'violet'
  | 'teal'
  | 'rose'
  | 'slate';

export interface ColorTagDefinition {
  id: string;
  label: string;
  color: TagColorKey;
}

export const TAG_COLOR_PALETTE: Record<
  TagColorKey,
  { label: string; dotHex: string; textLight: string; textDark: string; activeBg: string; border: string }
> = {
  crimson: {
    label: 'Crimson',
    dotHex: '#DC2626',
    textLight: '#991B1B',
    textDark: '#FCA5A5',
    activeBg: 'rgba(220, 38, 38, 0.12)',
    border: 'rgba(220, 38, 38, 0.42)',
  },
  amber: {
    label: 'Amber',
    dotHex: '#D97706',
    textLight: '#92400E',
    textDark: '#FCD34D',
    activeBg: 'rgba(217, 119, 6, 0.12)',
    border: 'rgba(217, 119, 6, 0.42)',
  },
  emerald: {
    label: 'Emerald',
    dotHex: '#059669',
    textLight: '#065F46',
    textDark: '#6EE7B7',
    activeBg: 'rgba(5, 150, 105, 0.12)',
    border: 'rgba(5, 150, 105, 0.42)',
  },
  cobalt: {
    label: 'Cobalt',
    dotHex: '#2563EB',
    textLight: '#1E40AF',
    textDark: '#93C5FD',
    activeBg: 'rgba(37, 99, 235, 0.12)',
    border: 'rgba(37, 99, 235, 0.42)',
  },
  violet: {
    label: 'Violet',
    dotHex: '#7C3AED',
    textLight: '#5B21B6',
    textDark: '#C4B5FD',
    activeBg: 'rgba(124, 58, 237, 0.12)',
    border: 'rgba(124, 58, 237, 0.42)',
  },
  teal: {
    label: 'Teal',
    dotHex: '#0D9488',
    textLight: '#115E59',
    textDark: '#5EEAD4',
    activeBg: 'rgba(13, 148, 136, 0.12)',
    border: 'rgba(13, 148, 136, 0.42)',
  },
  rose: {
    label: 'Rose',
    dotHex: '#E11D48',
    textLight: '#9F1239',
    textDark: '#FDA4AF',
    activeBg: 'rgba(225, 29, 72, 0.12)',
    border: 'rgba(225, 29, 72, 0.42)',
  },
  slate: {
    label: 'Slate',
    dotHex: '#475569',
    textLight: '#334155',
    textDark: '#CBD5E1',
    activeBg: 'rgba(71, 85, 105, 0.14)',
    border: 'rgba(71, 85, 105, 0.42)',
  },
};

export const DEFAULT_COLOR_TAGS: ColorTagDefinition[] = [
  { id: 'urgent', label: 'Urgent', color: 'crimson' },
  { id: 'tax-deductible', label: 'Tax Deductible', color: 'emerald' },
  { id: 'reimbursable', label: 'Reimbursable', color: 'amber' },
  { id: 'signed', label: 'Signed', color: 'cobalt' },
  { id: 'needs-review', label: 'Needs Review', color: 'violet' },
];

export type SmartFilterId = 'recent_7d' | 'large_500kb' | 'untagged' | 'has_tables';

export interface ExtractedEntities {
  emails: string[];
  phones: string[];
  dates: string[];
  amounts: string[];
  urls: string[];
}

export interface ReceiptLineItem {
  description: string;
  quantity?: string;
  amount: string;
}

export interface ReceiptData {
  merchant: string;
  date: string;
  subtotal?: string;
  tax?: string;
  total: string;
  currency?: string;
  lineItems: ReceiptLineItem[];
}

export interface TableData {
  title?: string;
  headers: string[];
  rows: string[][];
}

export interface OcrBoundingBox {
  x: number; // normalized 0..1 left
  y: number; // normalized 0..1 top
  width: number; // normalized 0..1 width
  height: number; // normalized 0..1 height
}

export type OcrBlockCategory =
  | 'heading'
  | 'key_value'
  | 'table'
  | 'amount'
  | 'contact'
  | 'paragraph';

export interface OcrLayoutBlock {
  id: string;
  text: string;
  category: OcrBlockCategory;
  confidence: number; // 0..1
  bbox: OcrBoundingBox;
  key?: string;
  value?: string;
  lineNumber: number;
}

export interface OcrQualityMetrics {
  overallConfidence: number; // 0..100 integer
  wordCount: number;
  charCount: number;
  lineCount: number;
  blockCount: number;
  structuredFieldsCount: number;
  languageLabel: string;
  readabilityGrade: 'Archival HD' | 'High Clarity' | 'Standard' | 'Needs Scan Review';
}

export interface FormFieldItem {
  label: string;
  value: string;
  filled: boolean;
}

export interface DocumentIntelligence {
  language: string;
  summary?: string;
  keyPoints?: string[];
  suggestedFilename?: string;
  entities: ExtractedEntities;
  receipt?: ReceiptData | null;
  tables: TableData[];
  formFields?: FormFieldItem[];
  blocks?: OcrLayoutBlock[];
  ocrConfidence?: number;
  lastAnalyzedAt?: number;
  analyzedBy?: 'local' | 'cloud-ai';
}

export interface DocumentRecord {
  id: string;
  title: string;
  docType: DocumentType;
  folder: string;
  tags: string[];
  pages: ScanPage[];
  favorite: boolean;
  archived: boolean;
  trashed: boolean;
  trashedAt?: number;
  inVault: boolean;
  sizeBytes: number;
  createdAt: number;
  updatedAt: number;
  intelligence: DocumentIntelligence;
  thumbnailDataUrl?: string;
  watermark?: WatermarkConfig;
  metadata?: {
    author?: string;
    subject?: string;
    keywords?: string;
  };
}

export interface WatermarkConfig {
  enabled: boolean;
  text: string;
  opacity: number; // 0.05..0.6
  rotation: number; // -60..60
  fontSize: number;
  color: string;
}

export type PdfQualityPreset = 'low' | 'balanced' | 'high' | 'original' | 'custom';
export type PdfPageSize = 'auto' | 'A4' | 'A3' | 'Letter' | 'Legal' | 'Custom';

export interface PdfExportOptions {
  quality: PdfQualityPreset;
  customQuality?: number; // 0.2..1.0
  targetMaxBytes?: number; // Optional portal upload cap (e.g. 512_000, 1_048_576, 2_097_152)
  smartMonochrome?: boolean; // Auto-encode B&W/text scans as lossless 1-bit monochrome PNG (default true)
  pageSize: PdfPageSize;
  customWidthPt?: number;
  customHeightPt?: number;
  searchableOcrLayer: boolean;
  includePageNumbers: boolean;
  headerText?: string;
  footerText?: string;
  watermark?: WatermarkConfig;
  flattenAnnotations: boolean;
  author?: string;
  subject?: string;
  title?: string;
}

export interface SignatureAsset {
  id: string;
  name: string;
  dataUrl: string;
  createdAt: number;
}

export type SubscriptionTier = 'free' | 'premium';

export interface UsageMetrics {
  cloudOcrCallsThisMonth: number;
  aiAssistantQueriesThisMonth: number;
  pdfsExportedThisMonth: number;
}

export interface UserSettings {
  theme: 'light' | 'dark';
  defaultFilter: FilterPreset;
  autoCaptureEnabled: boolean;
  autoEnhanceOnImport: boolean;
  cloudAiConsent: boolean;
  offlineOnlyMode: boolean;
  subscriptionTier: SubscriptionTier;
  vaultConfigured: boolean;
  vaultSalt?: string;
  vaultVerifier?: string;
  customTags?: ColorTagDefinition[];
  usage: UsageMetrics;
}

export interface EncryptedPayload {
  version: 1;
  algorithm: 'AES-GCM';
  salt: string;
  iv: string;
  ciphertext: string;
}

export interface VaultEntry {
  id: string;
  titleHint: string; // non-sensitive generic label or masked name
  pageCount: number;
  createdAt: number;
  updatedAt: number;
  encrypted: EncryptedPayload;
}

export type AppTab = 'home' | 'documents' | 'tools' | 'ai' | 'profile';

export interface CaptureQualityMetrics {
  sharpnessScore: number; // 0..100
  isBlurry: boolean;
  meanBrightness: number; // 0..255
  isLowLight: boolean;
  glareRatio: number; // 0..1
  hasGlare: boolean;
  verdict: 'ready' | 'hold_steady' | 'low_light' | 'blurry' | 'glare';
  message: string;
}

export interface DiffLine {
  type: 'equal' | 'added' | 'removed';
  text: string;
  lineA?: number;
  lineB?: number;
}
