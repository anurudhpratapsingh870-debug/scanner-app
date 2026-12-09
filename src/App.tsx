import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import {
  Camera,
  FolderOpen,
  Home,
  ShieldCheck,
  Sparkles,
  User,
  Wrench,
} from 'lucide-react';
import {
  DEFAULT_ADJUSTMENTS,
  type AppTab,
  type DocumentRecord,
  type ScanPage,
  type SignatureAsset,
  type UserSettings,
  type VaultEntry,
} from './types/document';
import {
  capImageDataUrlToArchivalDpi,
  deleteDocumentPermanently,
  deleteSignature,
  deleteVaultEntry,
  formatBytes,
  hydrateDocumentPages,
  loadAllDocuments,
  loadSettings,
  loadSignatures,
  loadVaultEntries,
  saveDocument,
  saveSettings,
  saveSignature,
  saveVaultEntry,
  StorageQuotaError,
} from './storage/documentDb';
import {
  classifyDocument,
  computeOcrQualityMetrics,
  extractEntities,
  extractLocalFormFields,
  extractLocalReceiptData,
  extractLocalTables,
  extractStructuredOcrBlocks,
  suggestSmartFilename,
} from './ocr/localIntelligence';
import { detectAutoOrientation, processPageNonDestructive } from './vision/imageProcessor';
import { detectDocumentQuadFromRgba, FULL_FRAME_QUAD } from './vision/perspective';
import {
  computeVaultVerifier,
  createVaultVerifier,
  decryptVaultPayload,
  encryptVaultPayload,
} from './security/vaultCrypto';
import { getBatchPageLimit } from './entitlements/entitlementManager';
import {
  buildDocumentFromPdfFile,
  PdfLargeDocumentPromptError,
  PdfPasswordRequiredError,
} from './pdf/pdfImporter';
import { DEFAULT_COLOR_TAGS } from './types/document';

import { HomeView } from './components/HomeView';
import { PdfImportOptionsModal } from './components/PdfImportOptionsModal';

const DocumentsLibraryView = lazy(() =>
  import('./components/DocumentsLibraryView').then((m) => ({ default: m.DocumentsLibraryView }))
);
const PdfToolsView = lazy(() =>
  import('./components/PdfToolsView').then((m) => ({ default: m.PdfToolsView }))
);
const AiAssistantView = lazy(() =>
  import('./components/AiAssistantView').then((m) => ({ default: m.AiAssistantView }))
);
const ProfileView = lazy(() =>
  import('./components/ProfileView').then((m) => ({ default: m.ProfileView }))
);
const CameraScannerModal = lazy(() =>
  import('./components/CameraScannerModal').then((m) => ({ default: m.CameraScannerModal }))
);
const DocumentEditorView = lazy(() =>
  import('./components/DocumentEditorView').then((m) => ({ default: m.DocumentEditorView }))
);

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [activeToolHint, setActiveToolHint] = useState<string | undefined>(undefined);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [vaultEntries, setVaultEntries] = useState<VaultEntry[]>([]);
  const [unlockedVaultDocs, setUnlockedVaultDocs] = useState<DocumentRecord[] | null>(null);
  const vaultPassphraseRef = useRef<string | null>(null);

  const [signatures, setSignatures] = useState<SignatureAsset[]>([]);
  const [settings, setSettings] = useState<UserSettings>(() => loadSettings());
  const [loading, setLoading] = useState(true);

  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerInitialMode, setScannerInitialMode] = useState('Document');
  const [scannerAppendDocId, setScannerAppendDocId] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [pdfPrompt, setPdfPrompt] = useState<{
    file: File;
    mode: 'password' | 'page_range';
    totalPages?: number;
    errorMessage?: string | null;
    password?: string;
  } | null>(null);

  // Explicit Cloud AI Consent Modal state
  const [consentPromptOpen, setConsentPromptOpen] = useState(false);
  const consentResolverRef = useRef<((agreed: boolean) => void) | null>(null);

  // Sync light/dark theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveSettings(settings);
  }, [settings]);

  // Initial IndexedDB hydration
  useEffect(() => {
    let active = true;
    void Promise.all([loadAllDocuments(), loadVaultEntries(), loadSignatures()]).then(
      ([docs, vault, sigs]) => {
        if (!active) return;
        setDocuments(docs);
        setVaultEntries(vault);
        setSignatures(sigs);
        setLoading(false);
      }
    );
    return () => {
      active = false;
    };
  }, []);

  const updateSettings = (patch: Partial<UserSettings>) => {
    setSettings((prev) => ({
      ...prev,
      ...patch,
      usage: patch.usage ? { ...prev.usage, ...patch.usage } : prev.usage,
    }));
  };

  const incrementUsage = (
    field: 'cloudOcrCallsThisMonth' | 'aiAssistantQueriesThisMonth' | 'pdfsExportedThisMonth'
  ) => {
    setSettings((prev) => ({
      ...prev,
      usage: {
        ...prev.usage,
        [field]: prev.usage[field] + 1,
      },
    }));
  };

  const requestCloudConsent = (): Promise<boolean> => {
    setConsentPromptOpen(true);
    return new Promise((resolve) => {
      consentResolverRef.current = resolve;
    });
  };

  const resolveConsent = (agreed: boolean) => {
    setConsentPromptOpen(false);
    if (agreed) {
      updateSettings({ cloudAiConsent: true });
    }
    consentResolverRef.current?.(agreed);
    consentResolverRef.current = null;
  };

  const persistDocSafely = (doc: DocumentRecord) => {
    void saveDocument(doc).catch((err: unknown) => {
      if (err instanceof StorageQuotaError) {
        setStorageWarning(err.message);
      }
    });
  };

  const handleUpdateDocument = (updated: DocumentRecord) => {
    setDocuments((prev) => {
      const exists = prev.some((d) => d.id === updated.id);
      const next = exists ? prev.map((d) => (d.id === updated.id ? updated : d)) : [updated, ...prev];
      return next.sort((a, b) => b.updatedAt - a.updatedAt);
    });
    persistDocSafely(updated);
  };

  const handleEmptyTrash = async () => {
    const trashedIds = documents.filter((d) => d.trashed).map((d) => d.id);
    if (trashedIds.length === 0) return;
    setDocuments((prev) => prev.filter((d) => !d.trashed));
    await Promise.all(trashedIds.map((id) => deleteDocumentPermanently(id)));
    setStorageWarning(null);
  };

  const handleOpenDocument = (docId: string) => {
    const target = documents.find((d) => d.id === docId);
    if (!target) return;
    setEditingDocId(docId);
    void hydrateDocumentPages(target).then((hydrated) => {
      if (hydrated !== target) {
        setDocuments((prev) => prev.map((d) => (d.id === hydrated.id ? hydrated : d)));
      }
    });
  };

  const handleDuplicateDocument = (docId: string) => {
    const orig = documents.find((d) => d.id === docId);
    if (!orig) return;
    void hydrateDocumentPages(orig).then((fullOrig) => {
      const now = Date.now();
      const copy: DocumentRecord = {
        ...fullOrig,
        id: `doc-${now}`,
        title: fullOrig.title.replace(/(\.pdf)?$/i, '_Copy$1'),
        createdAt: now,
        updatedAt: now,
        pages: fullOrig.pages.map((p, i) => ({ ...p, id: `page-${now}-${i}` })),
      };
      handleUpdateDocument(copy);
    });
  };

  const handleDeletePermanently = (docId: string) => {
    setDocuments((prev) => prev.filter((d) => d.id !== docId));
    if (editingDocId === docId) setEditingDocId(null);
    void deleteDocumentPermanently(docId);
  };

  const handleBulkUpdate = (ids: string[], patch: Partial<DocumentRecord>) => {
    const idSet = new Set(ids);
    setDocuments((prev) =>
      prev.map((d) => {
        if (!idSet.has(d.id)) return d;
        const updated = { ...d, ...patch, updatedAt: Date.now() };
        void saveDocument(updated);
        return updated;
      })
    );
  };

  const handleBulkUpdateTags = (ids: string[], addTagIds: string[], removeTagIds: string[]) => {
    const idSet = new Set(ids);
    const customDefs = settings.customTags ?? DEFAULT_COLOR_TAGS;
    const removeTokens = new Set<string>();
    for (const rid of removeTagIds) {
      removeTokens.add(rid.toLowerCase());
      const def = customDefs.find((t) => t.id === rid);
      if (def) removeTokens.add(def.label.toLowerCase());
    }

    setDocuments((prev) =>
      prev.map((d) => {
        if (!idSet.has(d.id)) return d;
        const filtered = d.tags.filter((t) => !removeTokens.has(t.toLowerCase()));
        const existingLower = new Set(filtered.map((t) => t.toLowerCase()));
        const nextTags = [...filtered];
        for (const aid of addTagIds) {
          if (!existingLower.has(aid.toLowerCase())) {
            nextTags.push(aid);
            existingLower.add(aid.toLowerCase());
          }
        }
        const updated = { ...d, tags: nextTags, updatedAt: Date.now() };
        void saveDocument(updated);
        return updated;
      })
    );
  };

  const handleRestoreLibrary = (restored: {
    documents: DocumentRecord[];
    settings: UserSettings;
    signatures: SignatureAsset[];
    vaultEntries: VaultEntry[];
  }) => {
    setDocuments(restored.documents);
    setSettings(restored.settings);
    setSignatures(restored.signatures);
    setVaultEntries(restored.vaultEntries);
    setUnlockedVaultDocs(null);
    vaultPassphraseRef.current = null;
    setEditingDocId(null);
  };

  const createDocumentFromPages = (pages: ScanPage[], modeHint: string): DocumentRecord => {
    const now = Date.now();
    const combinedText = pages.map((p) => p.ocrText).join('\n');
    const docType =
      modeHint === 'Receipt'
        ? 'Receipt'
        : modeHint === 'Form'
        ? 'Form'
        : modeHint === 'Business Card'
        ? 'Business Card'
        : modeHint === 'ID Card'
        ? 'ID Document'
        : combinedText
        ? classifyDocument(combinedText).type
        : 'General';

    const title = suggestSmartFilename(combinedText, docType, new Date(now));
    const sizeBytes = pages.reduce(
      (sum, p) => sum + Math.max(12_000, Math.round(((p.processedDataUrl.split(',')[1]?.length ?? 0) * 3) / 4)),
      0
    );

    const blocks = extractStructuredOcrBlocks(combinedText);
    const metrics = computeOcrQualityMetrics(combinedText, blocks);

    return {
      id: `doc-${now}`,
      title,
      docType,
      folder: docType === 'Receipt' ? 'Expenses' : docType === 'Invoice' ? 'Finance' : 'General',
      tags: [modeHint.toLowerCase()],
      pages: pages.map((p, i) => ({ ...p, pageNumber: i + 1 })),
      favorite: false,
      archived: false,
      trashed: false,
      inVault: false,
      sizeBytes,
      createdAt: now,
      updatedAt: now,
      intelligence: {
        language: 'English',
        entities: extractEntities(combinedText),
        receipt: extractLocalReceiptData(combinedText),
        tables: extractLocalTables(combinedText),
        formFields: extractLocalFormFields(combinedText),
        blocks,
        ocrConfidence: metrics.overallConfidence || 98,
        suggestedFilename: title,
        analyzedBy: 'local',
        lastAnalyzedAt: now,
      },
      metadata: {
        author: 'NOVA SCAN',
        subject: docType,
      },
    };
  };

  const handleCompleteCapture = (capturedPages: ScanPage[], mode: string) => {
    setScannerOpen(false);
    if (capturedPages.length === 0) {
      setScannerAppendDocId(null);
      return;
    }

    if (scannerAppendDocId) {
      const target = documents.find((d) => d.id === scannerAppendDocId);
      setScannerAppendDocId(null);
      if (target) {
        const mergedPages = [...target.pages, ...capturedPages].map((p, i) => ({
          ...p,
          pageNumber: i + 1,
        }));
        handleUpdateDocument({
          ...target,
          pages: mergedPages,
          updatedAt: Date.now(),
        });
        return;
      }
    }

    const newDoc = createDocumentFromPages(capturedPages, mode);
    handleUpdateDocument(newDoc);
    setEditingDocId(newDoc.id);
  };

  const handleImportFiles = async (files: FileList) => {
    const pages: ScanPage[] = [];
    let lastImportedPdfDoc: DocumentRecord | null = null;

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const isPdf =
          file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

        if (isPdf) {
          setImportProgress(`Importing PDF "${file.name}"…`);
          try {
            const pdfDoc = await buildDocumentFromPdfFile(file, {
              defaultFilter: 'original',
              promptOverPageLimit: true,
              onProgress: (current, total) => {
                setImportProgress(`Importing ${file.name} — page ${current} of ${total}…`);
              },
            });
            handleUpdateDocument(pdfDoc);
            lastImportedPdfDoc = pdfDoc;
          } catch (err) {
            if (err instanceof PdfPasswordRequiredError) {
              setPdfPrompt({
                file,
                mode: 'password',
                errorMessage: err.reason === 'incorrect_password' ? err.message : null,
              });
            } else if (err instanceof PdfLargeDocumentPromptError) {
              setPdfPrompt({
                file,
                mode: 'page_range',
                totalPages: err.totalPages,
              });
            } else {
              setImportProgress(
                err instanceof Error ? `PDF import failed: ${err.message}` : `Could not import ${file.name}`
              );
              window.setTimeout(() => setImportProgress(null), 3500);
            }
          }
          continue;
        }

        if (!file.type.startsWith('image/')) continue;
        setImportProgress(`Importing image ${file.name}…`);
        const rawDataUrl = await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = reject;
          r.readAsDataURL(file);
        });

        // Cap 12MP-48MP phone imports to 300-DPI archival ceiling (2600px) to prevent RAM/disk bloat
        const capped = await capImageDataUrlToArchivalDpi(rawDataUrl);
        const dataUrl = capped.dataUrl;

        const img = new Image();
        await new Promise<void>((res, rej) => {
          img.onload = () => res();
          img.onerror = rej;
          img.src = dataUrl;
        });

        const aw = 180;
        const ah = Math.max(90, Math.round((img.height / img.width) * aw));
        const c = document.createElement('canvas');
        c.width = aw;
        c.height = ah;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        let quad = FULL_FRAME_QUAD;
        let edgeCurves = undefined;
        let autoRotation: 0 | 90 | 180 | 270 = 0;
        if (ctx) {
          ctx.drawImage(img, 0, 0, aw, ah);
          const rgba = ctx.getImageData(0, 0, aw, ah).data;
          const det = detectDocumentQuadFromRgba(rgba, aw, ah);
          if (det.confidence > 0.48) {
            quad = det.quad;
            edgeCurves = det.edgeCurves;
          }
          const orient = detectAutoOrientation(rgba, aw, ah);
          if (orient.rotationDelta !== 0 && orient.confidence >= 0.65) {
            autoRotation = orient.rotationDelta;
          }
          c.width = 0;
          c.height = 0;
        }

        const filter = settings.autoEnhanceOnImport ? settings.defaultFilter : 'original';
        const processed = await processPageNonDestructive(dataUrl, {
          quad,
          edgeCurves,
          rotation: autoRotation,
          filter,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
        });

        pages.push({
          id: `page-${Date.now()}-${i}`,
          pageNumber: i + 1,
          originalDataUrl: dataUrl,
          processedDataUrl: processed.dataUrl,
          width: processed.width,
          height: processed.height,
          quad,
          edgeCurves,
          rotation: autoRotation,
          filter,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          ocrText: '',
          annotations: [],
          createdAt: Date.now(),
        });
      }

      if (pages.length > 0) {
        const newDoc = createDocumentFromPages(pages, 'Document');
        handleUpdateDocument(newDoc);
        setEditingDocId(newDoc.id);
      } else if (lastImportedPdfDoc) {
        setEditingDocId(lastImportedPdfDoc.id);
      }
    } finally {
      setImportProgress(null);
    }
  };

  // Vault cryptographic flows
  const handleSetupVaultPin = async (pin: string) => {
    const { salt, verifier } = await createVaultVerifier(pin);
    updateSettings({ vaultConfigured: true, vaultSalt: salt, vaultVerifier: verifier });
    vaultPassphraseRef.current = pin;
    setUnlockedVaultDocs([]);
  };

  const handleUnlockVault = async (pin: string): Promise<boolean> => {
    if (!settings.vaultSalt || !settings.vaultVerifier) return false;
    const check = await computeVaultVerifier(pin, settings.vaultSalt);
    if (check !== settings.vaultVerifier) return false;

    const decrypted: DocumentRecord[] = [];
    for (const entry of vaultEntries) {
      try {
        const json = await decryptVaultPayload(entry.encrypted, pin);
        decrypted.push(JSON.parse(json) as DocumentRecord);
      } catch {
        // Skip entries that cannot decrypt
      }
    }
    vaultPassphraseRef.current = pin;
    setUnlockedVaultDocs(decrypted);
    return true;
  };

  const handleLockVault = () => {
    vaultPassphraseRef.current = null;
    setUnlockedVaultDocs(null);
  };

  const handleMoveToVault = async (docId: string): Promise<boolean> => {
    const pass = vaultPassphraseRef.current;
    if (!pass) return false;
    const rawDoc = documents.find((d) => d.id === docId);
    if (!rawDoc) return false;
    const doc = await hydrateDocumentPages(rawDoc);

    const encrypted = await encryptVaultPayload(JSON.stringify(doc), pass);
    const entry: VaultEntry = {
      id: doc.id,
      titleHint: 'Encrypted Document',
      pageCount: doc.pages.length,
      createdAt: doc.createdAt,
      updatedAt: Date.now(),
      encrypted,
    };

    await saveVaultEntry(entry);
    await deleteDocumentPermanently(doc.id);

    setVaultEntries((prev) => [entry, ...prev.filter((e) => e.id !== entry.id)]);
    setUnlockedVaultDocs((prev) => (prev ? [doc, ...prev.filter((d) => d.id !== doc.id)] : [doc]));
    setDocuments((prev) => prev.filter((d) => d.id !== doc.id));
    return true;
  };

  const handleRestoreFromVault = async (entryId: string) => {
    const doc = unlockedVaultDocs?.find((d) => d.id === entryId);
    if (!doc) return;
    await saveDocument({ ...doc, inVault: false, updatedAt: Date.now() });
    await deleteVaultEntry(entryId);
    setDocuments((prev) => [{ ...doc, inVault: false, updatedAt: Date.now() }, ...prev]);
    setVaultEntries((prev) => prev.filter((e) => e.id !== entryId));
    setUnlockedVaultDocs((prev) => (prev ? prev.filter((d) => d.id !== entryId) : null));
  };

  const handleSaveSignature = (sig: SignatureAsset) => {
    setSignatures((prev) => [sig, ...prev]);
    void saveSignature(sig);
  };

  const handleDeleteSignature = (id: string) => {
    setSignatures((prev) => prev.filter((s) => s.id !== id));
    void deleteSignature(id);
  };

  const editingDoc = editingDocId ? documents.find((d) => d.id === editingDocId) ?? null : null;

  const navItems: {
    id: AppTab;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'home', label: 'Home', shortLabel: 'Home', icon: Home },
    { id: 'documents', label: 'Documents', shortLabel: 'Docs', icon: FolderOpen },
    { id: 'tools', label: 'Tools', shortLabel: 'Tools', icon: Wrench },
    { id: 'ai', label: 'AI Assistant', shortLabel: 'AI', icon: Sparkles },
    { id: 'profile', label: 'Profile', shortLabel: 'Profile', icon: User },
  ];

  const pageTitles: Record<AppTab, string> = {
    home: 'Workspace',
    documents: 'Documents & Vault',
    tools: 'PDF Tools Studio',
    ai: 'Document Intelligence',
    profile: 'Settings & Plan',
  };

  const totalBytes = documents.reduce((s, d) => s + d.sizeBytes, 0);

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F4F6] dark:bg-[#0D0B0B] text-[#111114] dark:text-[#F5F2F0]">
      {/* Main Android Material 3 App Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Android Top App Bar (Hidden when full-bleed Editor has its own header) */}
        {!editingDoc && (
          <header className="sticky top-0 z-30 h-16 px-4 sm:px-6 border-b border-black/[0.05] dark:border-white/[0.07] bg-white/90 dark:bg-[#141111]/90 backdrop-blur-md flex items-center justify-between gap-4">
            <div className="w-full max-w-6xl mx-auto flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setEditingDocId(null);
                    setActiveTab('home');
                  }}
                  className="font-display text-lg font-bold tracking-normal text-[#111114] dark:text-white whitespace-nowrap cursor-pointer"
                >
                  NOVA SCAN
                </button>
                <span className="hidden sm:inline text-xs text-zinc-400" aria-hidden="true">·</span>
                <span className="hidden sm:inline text-xs font-medium text-zinc-500 dark:text-zinc-400 truncate">
                  {pageTitles[activeTab]}
                </span>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className="hidden md:inline text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                  {documents.filter((d) => !d.trashed).length} docs · {formatBytes(totalBytes)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setScannerAppendDocId(null);
                    setScannerInitialMode('Document');
                    setScannerOpen(true);
                  }}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#0B0B0D] hover:bg-[#232329] dark:bg-[#E0531E] dark:hover:bg-[#C83E14] text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  Scan
                </button>
              </div>
            </div>
          </header>
        )}

        <main
          className={
            editingDoc
              ? 'flex-1 w-full min-h-0'
              : 'flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 pt-5 pb-32'
          }
        >
          {loading ? (
            <div className="py-16 text-center text-sm text-zinc-500">Loading NOVA SCAN library…</div>
          ) : (
            <Suspense
              fallback={
                <div className="py-20 text-center text-sm text-zinc-500 dark:text-zinc-400">
                  Loading studio module…
                </div>
              }
            >
              {editingDoc ? (
                <DocumentEditorView
                  doc={editingDoc}
                  settings={settings}
                  signatures={signatures}
                  onBack={() => setEditingDocId(null)}
                  onUpdateDocument={handleUpdateDocument}
                  onAddScanPage={(docId) => {
                    setScannerAppendDocId(docId);
                    setScannerInitialMode('Document');
                    setScannerOpen(true);
                  }}
                  onIncrementUsage={(field) => incrementUsage(field)}
                  onRequestCloudConsent={requestCloudConsent}
                />
              ) : activeTab === 'home' ? (
                <HomeView
                  documents={documents}
                  vaultCount={vaultEntries.length}
                  settings={settings}
                  onOpenScanner={(mode) => {
                    setScannerAppendDocId(null);
                    setScannerInitialMode(mode || 'Document');
                    setScannerOpen(true);
                  }}
                  onImportFiles={(files) => void handleImportFiles(files)}
                  onOpenDocument={handleOpenDocument}
                  onToggleFavorite={(id) => {
                    const target = documents.find((d) => d.id === id);
                    if (target) handleUpdateDocument({ ...target, favorite: !target.favorite });
                  }}
                  onNavigateTab={(tab, toolId) => {
                    setActiveToolHint(toolId);
                    setActiveTab(tab);
                  }}
                />
              ) : activeTab === 'documents' ? (
                <DocumentsLibraryView
                  documents={documents}
                  vaultEntries={vaultEntries}
                  unlockedVaultDocs={unlockedVaultDocs}
                  settings={settings}
                  onOpenDocument={handleOpenDocument}
                  onUpdateDocument={handleUpdateDocument}
                  onDuplicateDocument={handleDuplicateDocument}
                  onDeletePermanently={handleDeletePermanently}
                  onBulkUpdate={handleBulkUpdate}
                  onBulkUpdateTags={handleBulkUpdateTags}
                  onUpdateSettings={updateSettings}
                  onImportFiles={(files) => void handleImportFiles(files)}
                  onSetupVaultPin={handleSetupVaultPin}
                  onUnlockVault={handleUnlockVault}
                  onLockVault={handleLockVault}
                  onMoveToVault={handleMoveToVault}
                  onRestoreFromVault={handleRestoreFromVault}
                />
              ) : activeTab === 'tools' ? (
                <PdfToolsView
                  documents={documents}
                  signatures={signatures}
                  settings={settings}
                  initialTool={activeToolHint}
                  onSaveSignature={handleSaveSignature}
                  onDeleteSignature={handleDeleteSignature}
                  onImportImagesAsDoc={(files) => void handleImportFiles(files)}
                  onCreateDocumentFromPages={(pages, titleHint, openInEditor) => {
                    const modeHint = titleHint.toLowerCase().includes('receipt')
                      ? 'Receipt'
                      : 'Document';
                    const baseDoc = createDocumentFromPages(pages, modeHint);
                    const uniqueDoc: DocumentRecord = {
                      ...baseDoc,
                      id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                      title: `${titleHint}_${new Date().toISOString().slice(0, 10)}`,
                    };
                    handleUpdateDocument(uniqueDoc);
                    if (openInEditor) {
                      setEditingDocId(uniqueDoc.id);
                    }
                  }}
                />
              ) : activeTab === 'ai' ? (
                <AiAssistantView
                  documents={documents}
                  settings={settings}
                  onUpdateDocument={handleUpdateDocument}
                  onIncrementUsage={(field) => incrementUsage(field)}
                  onRequestCloudConsent={requestCloudConsent}
                />
              ) : (
                <ProfileView
                  settings={settings}
                  documents={documents}
                  vaultCount={vaultEntries.length}
                  onUpdateSettings={updateSettings}
                  onRestoreLibrary={handleRestoreLibrary}
                  onEmptyTrash={handleEmptyTrash}
                />
              )}
            </Suspense>
          )}
        </main>
      </div>

      {storageWarning && (
        <div
          data-testid="storage-quota-banner"
          role="alert"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-50 max-w-lg w-[calc(100%-2rem)] px-4 py-3 rounded-2xl bg-red-600 text-white text-xs font-medium shadow-2xl flex items-center justify-between gap-3"
        >
          <span>{storageWarning}</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setEditingDocId(null);
                setActiveTab('profile');
                setStorageWarning(null);
              }}
              className="px-2.5 py-1 rounded-full bg-white text-red-700 font-semibold whitespace-nowrap cursor-pointer"
            >
              Storage Health
            </button>
            <button
              type="button"
              onClick={() => setStorageWarning(null)}
              className="px-2 py-1 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {importProgress && (
        <div
          data-testid="import-progress-banner"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] text-white text-xs font-semibold shadow-xl"
        >
          {importProgress}
        </div>
      )}

      {pdfPrompt && (
        <PdfImportOptionsModal
          fileName={pdfPrompt.file.name}
          mode={pdfPrompt.mode}
          totalPages={pdfPrompt.totalPages}
          errorMessage={pdfPrompt.errorMessage}
          onCancel={() => setPdfPrompt(null)}
          onConfirm={async ({ password, pageRange }) => {
            const current = pdfPrompt;
            const nextPassword = password ?? current.password;
            setPdfPrompt(null);
            setImportProgress(`Importing PDF "${current.file.name}"…`);
            try {
              const pdfDoc = await buildDocumentFromPdfFile(current.file, {
                defaultFilter: 'original',
                password: nextPassword,
                pageRange,
                promptOverPageLimit: !pageRange,
                onProgress: (cur, tot) => {
                  setImportProgress(`Importing ${current.file.name} — page ${cur} of ${tot}…`);
                },
              });
              handleUpdateDocument(pdfDoc);
              setEditingDocId(pdfDoc.id);
            } catch (err) {
              if (err instanceof PdfPasswordRequiredError) {
                setPdfPrompt({
                  file: current.file,
                  mode: 'password',
                  errorMessage: err.message,
                });
              } else if (err instanceof PdfLargeDocumentPromptError) {
                setPdfPrompt({
                  file: current.file,
                  mode: 'page_range',
                  totalPages: err.totalPages,
                  password: nextPassword,
                });
              } else {
                setImportProgress(
                  err instanceof Error ? `PDF import failed: ${err.message}` : `Could not import ${current.file.name}`
                );
                window.setTimeout(() => setImportProgress(null), 3500);
                return;
              }
            } finally {
              setImportProgress(null);
            }
          }}
        />
      )}

      {/* Always-Active Floating Frosted Obsidian Bottom Dock (Android Material 3 Nav) */}
      {!editingDoc && (
        <div className="fixed bottom-4 inset-x-4 z-40 pointer-events-none flex justify-center">
          <nav
            aria-label="Primary navigation"
            className="pointer-events-auto w-full max-w-[460px] h-[68px] px-2.5 rounded-full bg-white/95 dark:bg-[#1A1616]/95 backdrop-blur-md border border-black/[0.06] dark:border-white/[0.08] shadow-xl shadow-black/15 grid grid-cols-5 items-center"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  title={item.label}
                  className="min-h-[52px] flex flex-col items-center justify-center gap-0.5 cursor-pointer group"
                >
                  <span
                    className={`px-3.5 py-1 rounded-full flex items-center justify-center transition-colors ${
                      active
                        ? 'bg-[#0B0B0D] text-white dark:bg-[#E0531E] dark:text-white shadow-sm'
                        : 'text-zinc-500 dark:text-zinc-400 group-hover:text-zinc-900 dark:group-hover:text-white'
                    }`}
                  >
                    <Icon className="w-[18px] h-[18px]" />
                  </span>
                  <span
                    className={`text-[10px] leading-none font-semibold tracking-tight transition-colors ${
                      active
                        ? 'text-[#111114] dark:text-white'
                        : 'text-zinc-500 dark:text-zinc-400 group-hover:text-zinc-900 dark:group-hover:text-white'
                    }`}
                  >
                    {item.shortLabel}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>
      )}

      {/* Full-Screen Camera Scanner Modal */}
      {scannerOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center text-white text-sm">
              Initializing Optical Scanner…
            </div>
          }
        >
          <CameraScannerModal
            initialMode={scannerInitialMode}
            defaultFilter={settings.defaultFilter}
            autoCaptureDefault={settings.autoCaptureEnabled}
            batchPageLimit={getBatchPageLimit(settings.subscriptionTier)}
            onClose={() => {
              setScannerOpen(false);
              setScannerAppendDocId(null);
            }}
            onCompleteCapture={handleCompleteCapture}
          />
        </Suspense>
      )}

      {/* Explicit Cloud AI Upload Consent Dialog */}
      {consentPromptOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Cloud AI Processing Consent"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-3xl border border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#171414] p-6 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2.5 text-neutral-950 dark:text-neutral-100">
              <ShieldCheck className="w-5 h-5 text-[#C83E14] dark:text-[#F49342] shrink-0" />
              <h2 className="text-base font-semibold font-display">Allow Cloud AI Document Processing?</h2>
            </div>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
              This action sends the selected page image or extracted text to the server-side Gemini API for OCR, classification, summarization, translation, or Q&amp;A. Core scanning, filters, PDF tools, and Secure Vault remain 100% local on your device.
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => resolveConsent(false)}
                className="min-h-[40px] px-4 py-2 rounded-full border border-black/[0.08] dark:border-white/[0.12] text-xs font-medium text-neutral-700 dark:text-neutral-300 cursor-pointer"
              >
                Keep Offline
              </button>
              <button
                type="button"
                onClick={() => resolveConsent(true)}
                className="min-h-[40px] px-4 py-2 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] text-white text-xs font-semibold cursor-pointer"
              >
                Allow Cloud AI
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
