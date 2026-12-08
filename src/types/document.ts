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
  | 'clean_background';

export type DeblurPreset = 'standard' | 'hd_deblur' | 'ultra_ink';

export interface ImageAdjustments {
  brightness: number; // -100 to 100
  contrast: number; // -100 to 100
  saturation: number; // -100 to 100
  sharpness: number; // 0 to 100
  threshold: number; // 0 to 255 (used in bw/clean modes)
  deblurStrength?: number; // 0 to 100 (3-stage de-blur & ink restoration strength)
  deblurPreset?: DeblurPreset;
}

export const DEFAULT_ADJUSTMENTS: ImageAdjustments = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  sharpness: 15,
  threshold: 145,
  deblurStrength: 25,
  deblurPreset: 'standard',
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

export interface ScanPage {
  id: string;
  pageNumber: number;
  originalDataUrl: string; // preserved non-destructively
  processedDataUrl: string;
  width: number;
  height: number;
  quad: QuadPoints; // normalized 0..1 corners on original image
  edgeCurves?: QuadPoints; // normalized 0..1 curved mid-edge points [TM, RM, BM, LM]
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
