import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  Check,
  Code2,
  Database,
  Download,
  Moon,
  Shield,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  WifiOff,
} from 'lucide-react';
import type {
  DocumentRecord,
  FilterPreset,
  SignatureAsset,
  SubscriptionTier,
  UserSettings,
  VaultEntry,
} from '../types/document';
import { FILTER_PRESETS } from '../vision/imageProcessor';
import { TIER_CONFIGS } from '../entitlements/entitlementManager';
import {
  cleanupOrphanPageBlobs,
  formatBytes,
  getStorageQuotaHealth,
  loadSignatures,
  loadVaultEntries,
  requestPersistentStorage,
  type StorageQuotaHealth,
} from '../storage/documentDb';
import {
  exportLibraryBackupZip,
  parseLibraryBackupZip,
  restoreLibraryFromBackup,
} from '../storage/libraryBackup';
import { triggerFileDownload } from '../pdf/pdfEngine';

interface ProfileViewProps {
  settings: UserSettings;
  documents: DocumentRecord[];
  vaultCount: number;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  onRestoreLibrary: (restored: {
    documents: DocumentRecord[];
    settings: UserSettings;
    signatures: SignatureAsset[];
    vaultEntries: VaultEntry[];
  }) => void;
  onEmptyTrash?: () => Promise<void> | void;
}

interface AndroidFileEntry {
  path: string;
  sizeBytes: number;
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  settings,
  documents,
  vaultCount,
  onUpdateSettings,
  onRestoreLibrary,
  onEmptyTrash,
}) => {
  const totalBytes = documents.reduce((sum, d) => sum + d.sizeBytes, 0);
  const trashedCount = documents.filter((d) => d.trashed).length;
  const activeTier = TIER_CONFIGS[settings.subscriptionTier];

  const [androidFiles, setAndroidFiles] = useState<AndroidFileEntry[]>([]);
  const [selectedAndroidPath, setSelectedAndroidPath] = useState<string>('');
  const [androidFileCode, setAndroidFileCode] = useState<string>('');
  const [loadingCode, setLoadingCode] = useState(false);

  // Full Offline Library Backup & Restore (.novascan.zip) state
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  // Local Storage & Health state
  const [storageHealth, setStorageHealth] = useState<StorageQuotaHealth | null>(null);
  const [cleaningOrphans, setCleaningOrphans] = useState(false);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);

  const refreshStorageHealth = async () => {
    const health = await getStorageQuotaHealth();
    setStorageHealth(health);
  };

  useEffect(() => {
    void refreshStorageHealth();
  }, [documents.length, vaultCount]);

  const handleCleanOrphanBlobs = async () => {
    setCleaningOrphans(true);
    setStorageNotice(null);
    try {
      const res = await cleanupOrphanPageBlobs();
      await refreshStorageHealth();
      setStorageNotice(
        res.removedCount > 0
          ? `Cleaned ${res.removedCount} orphan ${res.removedCount === 1 ? 'blob' : 'blobs'} (${formatBytes(res.freedBytes)} reclaimed).`
          : 'Storage is clean — 0 orphan blobs found.'
      );
    } catch {
      setStorageNotice('Unable to inspect local storage blobs in this browser context.');
    } finally {
      setCleaningOrphans(false);
    }
  };

  const handleRequestPersistence = async () => {
    const granted = await requestPersistentStorage();
    await refreshStorageHealth();
    setStorageNotice(
      granted
        ? 'Persistent local storage granted — browser will protect your scans from auto-eviction.'
        : 'Browser kept standard storage mode (install as PWA or bookmark to enable persistence).'
    );
  };

  useEffect(() => {
    fetch('/api/android/files')
      .then((r) => r.json())
      .then((data: { files?: AndroidFileEntry[] }) => {
        const list = data.files ?? [];
        setAndroidFiles(list);
        if (list.length > 0) {
          const defaultFile =
            list.find((f) => f.path.endsWith('OpenCvImageProcessor.kt')) ??
            list.find((f) => f.path.endsWith('MainActivity.kt')) ??
            list[0];
          setSelectedAndroidPath(defaultFile.path);
        }
      })
      .catch(() => {
        setAndroidFiles([]);
      });
  }, []);

  useEffect(() => {
    if (!selectedAndroidPath) return;
    setLoadingCode(true);
    fetch(`/api/android/file?path=${encodeURIComponent(selectedAndroidPath)}`)
      .then((r) => r.json())
      .then((data: { content?: string }) => {
        setAndroidFileCode(data.content ?? '');
      })
      .catch(() => setAndroidFileCode(''))
      .finally(() => setLoadingCode(false));
  }, [selectedAndroidPath]);

  const handleExportMetadataBackup = () => {
    const backup = {
      exportedAt: new Date().toISOString(),
      documentCount: documents.length,
      documents: documents.map((d) => ({
        id: d.id,
        title: d.title,
        docType: d.docType,
        folder: d.folder,
        tags: d.tags,
        pageCount: d.pages.length,
        ocrText: d.pages.map((p) => p.ocrText).join('\n\n'),
        entities: d.intelligence.entities,
      })),
    };
    triggerFileDownload(JSON.stringify(backup, null, 2), 'NovaScan_Library_Export.json', 'application/json');
  };

  const handleExportFullBackup = async () => {
    setBackupBusy(true);
    setBackupError(null);
    setBackupMessage('Packing documents, pages, signatures, and settings…');
    try {
      const [signatures, vaultEntries] = await Promise.all([loadSignatures(), loadVaultEntries()]);
      const result = await exportLibraryBackupZip({
        documents,
        settings,
        signatures,
        vaultEntries,
        onProgress: (msg) => setBackupMessage(msg),
      });
      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `NovaScan_Backup_${stamp}.novascan.zip`;
      triggerFileDownload(result.zipBytes, filename, 'application/zip');
      setBackupMessage(
        `Saved ${filename} (${result.docCount} docs, ${result.pageCount} pages, ${formatBytes(result.zipBytes.byteLength)})`
      );
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Could not build full library backup.');
      setBackupMessage(null);
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreBackupFile = async (file: File) => {
    setBackupBusy(true);
    setBackupError(null);
    setBackupMessage(`Validating ${file.name}…`);
    try {
      const zipBytes = new Uint8Array(await file.arrayBuffer());
      const parsed = await parseLibraryBackupZip(zipBytes);
      setBackupMessage(`Restoring ${parsed.documents.length} documents (${restoreMode} mode)…`);
      const result = await restoreLibraryFromBackup(parsed, restoreMode);
      onRestoreLibrary({
        documents: result.documents,
        settings: result.settings,
        signatures: result.signatures,
        vaultEntries: result.vaultEntries,
      });
      setBackupMessage(
        `Restored ${parsed.documents.length} ${parsed.documents.length === 1 ? 'document' : 'documents'} (${restoreMode === 'replace' ? 'Replace' : 'Merge'} mode). Library now has ${result.documents.length} documents.`
      );
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Invalid or corrupt .novascan.zip backup archive.');
      setBackupMessage(null);
    } finally {
      setBackupBusy(false);
    }
  };

  const featureRows: { label: string; free: string; pro: string }[] = [
    { label: '8-Node Bézier Curved Auto-Crop & 16×16 Coons-Patch Mesh Dewarp', free: 'Included', pro: 'Included' },
    { label: 'Pre-Capture 8-Handle Edge Correction & 2.5x Magnifier Loupe', free: 'Included', pro: 'Included' },
    { label: '3-Stage Extreme De-Blur & Morphological Shock-Filter Ink Restoration', free: 'Included', pro: 'Included' },
    { label: 'Spatial Live Text Canvas Overlay & 4-Tab OCR Studio Workbench', free: 'Included', pro: 'Included' },
    { label: 'Document scanning, 11 non-destructive filters & QR/Barcode scanner', free: 'Included', pro: 'Included' },
    { label: 'ID Card Two-Side A4 Sheet & Book Spread Spine Split', free: 'Included', pro: 'Included' },
    { label: 'Export to editable Word (.docx), Excel (.xlsx), Markdown & PDF', free: 'Included', pro: 'Included' },
    { label: 'Permanent PII Redaction & Form Fill-and-Sign', free: 'Included', pro: 'Included' },
    { label: 'Receipt Expense Tracker, Tax Reports & 9 PDF Tools', free: 'Included', pro: 'Included' },
    { label: 'AES-256-GCM Secure Vault & Line-by-Line Version Diff', free: 'Included', pro: 'Included' },
    { label: 'Batch scan page limit', free: 'Up to 100 pages', pro: 'Up to 200 pages' },
    { label: 'Cloud AI OCR & Assistant quota (SHA-256 cached)', free: '50 calls / month', pro: '1,000 calls / month' },
  ];

  return (
    <div className="space-y-8 pb-28 lg:pb-12">
      {/* Appearance & Scanning Preferences */}
      <section className="rounded-[24px] border border-black/[0.05] dark:border-white/[0.07] bg-white dark:bg-[#171414] p-6 space-y-5">
        <h2 className="font-display text-base font-semibold text-[#111114] dark:text-white">
          Scanner & Interface Settings
        </h2>

        <div className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-[#111114] dark:text-white">Appearance</div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">
                Switch between warm alabaster studio and obsidian dark interface
              </div>
            </div>
            <div className="flex items-center gap-1 p-1 rounded-full bg-[#F4F4F6] dark:bg-[#231F1F]">
              <button
                type="button"
                onClick={() => onUpdateSettings({ theme: 'light' })}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                  settings.theme === 'light'
                    ? 'bg-[#0B0B0D] text-white shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                Light
              </button>
              <button
                type="button"
                onClick={() => onUpdateSettings({ theme: 'dark' })}
                className={`px-3.5 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                  settings.theme === 'dark'
                    ? 'bg-[#E0531E] text-white shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                Dark
              </button>
            </div>
          </div>

          <div className="py-3.5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <label htmlFor="default-filter" className="text-sm font-medium text-[#111114] dark:text-white">
                Default Scan Filter
              </label>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">
                Applied non-destructively to new camera captures and imports
              </div>
            </div>
            <select
              id="default-filter"
              value={settings.defaultFilter}
              onChange={(e) => onUpdateSettings({ defaultFilter: e.target.value as FilterPreset })}
              className="h-9 px-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#231F1F] text-xs"
            >
              {FILTER_PRESETS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          <label className="py-3.5 flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-[#111114] dark:text-white">
                Automatic Capture on Stability
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">
                Captures automatically when live camera corners lock steadily
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.autoCaptureEnabled}
              onChange={(e) => onUpdateSettings({ autoCaptureEnabled: e.target.checked })}
              className="w-4 h-4 accent-[#C83E14]"
            />
          </label>
        </div>
      </section>

      {/* Native Android Project Code Explorer (live from /android) */}
      <section className="rounded-[24px] border border-black/[0.05] dark:border-white/[0.07] bg-white dark:bg-[#171414] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#111114] dark:text-white flex items-center gap-2">
              <Code2 className="w-4 h-4 text-[#C83E14] dark:text-[#F28C38]" />
              Native Android Studio Project (/android)
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Kotlin, Jetpack Compose Material 3, CameraX, OpenCV, ML Kit OCR, Room, Hilt, Keystore AES-GCM, Play Billing, and PdfDocument ({androidFiles.length} files).
            </p>
          </div>
          {selectedAndroidPath && androidFileCode && (
            <button
              type="button"
              onClick={() =>
                triggerFileDownload(
                  androidFileCode,
                  selectedAndroidPath.split('/').pop() || 'NovaScan.kt',
                  'text/plain'
                )
              }
              className="min-h-[36px] px-3.5 py-1.5 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download File
            </button>
          )}
        </div>

        {androidFiles.length > 0 && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-4 max-h-80 overflow-y-auto rounded-xl border border-black/[0.06] dark:border-white/[0.07] divide-y divide-black/[0.04] dark:divide-white/[0.05]">
              {androidFiles.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setSelectedAndroidPath(f.path)}
                  className={`w-full text-left px-3 py-2 text-xs font-mono flex items-center justify-between gap-2 cursor-pointer ${
                    selectedAndroidPath === f.path
                      ? 'bg-[#0B0B0D] text-white dark:bg-[#E0531E]'
                      : 'text-zinc-700 dark:text-zinc-300 hover:bg-[#F4F4F6] dark:hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="truncate">{f.path}</span>
                  <span className="shrink-0 opacity-70">{formatBytes(f.sizeBytes)}</span>
                </button>
              ))}
            </div>
            <div className="lg:col-span-8 rounded-xl border border-black/[0.06] dark:border-white/[0.07] bg-[#111114] text-zinc-100 p-4 max-h-80 overflow-auto font-mono text-xs leading-relaxed">
              {loadingCode ? 'Loading source file…' : <pre className="whitespace-pre">{androidFileCode}</pre>}
            </div>
          </div>
        )}
      </section>

      {/* Privacy, Offline Mode & Storage */}
      <section className="rounded-[24px] border border-black/[0.05] dark:border-white/[0.07] bg-white dark:bg-[#171414] p-6 space-y-5">
        <h2 className="font-display text-base font-semibold text-[#111114] dark:text-white flex items-center gap-2">
          <Shield className="w-4 h-4 text-[#C83E14] dark:text-[#F28C38]" />
          Privacy, Security & Local Data
        </h2>

        <div className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
          <label className="py-3.5 flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-[#111114] dark:text-white flex items-center gap-1.5">
                <WifiOff className="w-3.5 h-3.5 text-zinc-500" />
                Offline-Only Mode
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">
                Blocks all external Cloud AI calls; keeps scanning, filters, PDF tools, and Vault 100% local
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.offlineOnlyMode}
              onChange={(e) => onUpdateSettings({ offlineOnlyMode: e.target.checked })}
              className="w-4 h-4 accent-[#C83E14]"
            />
          </label>

          <label className="py-3.5 flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-[#111114] dark:text-white">
                Cloud AI Processing Consent
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">
                Explicitly authorizes sending selected pages to Cloud AI when you click OCR, Summarize, Translate, or Q&amp;A
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.cloudAiConsent}
              onChange={(e) => onUpdateSettings({ cloudAiConsent: e.target.checked })}
              className="w-4 h-4 accent-[#C83E14]"
            />
          </label>

          {/* Local Storage & Health Diagnostics */}
          <div className="py-4 space-y-3" data-testid="storage-health-card">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-[#111114] dark:text-white flex items-center gap-1.5">
                  <Database className="w-4 h-4 text-[#C83E14] dark:text-[#F28C38]" />
                  Local Storage &amp; Health
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
                  {documents.length} documents · {vaultCount} encrypted vault items · {formatBytes(totalBytes)} indexed
                </div>
              </div>
              <button
                type="button"
                onClick={handleExportMetadataBackup}
                className="min-h-[38px] px-4 py-2 rounded-full border border-zinc-200 dark:border-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-[#F4F4F6] dark:hover:bg-white/[0.05] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export Metadata JSON
              </button>
            </div>

            {storageHealth?.supported && (
              <div className="p-3.5 rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-[#F7F7F9] dark:bg-white/[0.03] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-mono tabular-nums font-semibold text-[#111114] dark:text-white">
                    {formatBytes(storageHealth.usageBytes)} / {formatBytes(storageHealth.quotaBytes)} browser quota (
                    {storageHealth.percentUsed < 0.1
                      ? '<0.1'
                      : storageHealth.percentUsed.toFixed(1)}
                    %)
                  </span>
                  <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    {storageHealth.persisted ? 'Persistent storage active' : 'Standard browser storage'}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-black/[0.07] dark:bg-white/[0.1] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      storageHealth.warningLevel === 'critical'
                        ? 'bg-red-600'
                        : storageHealth.warningLevel === 'high'
                        ? 'bg-amber-500'
                        : 'bg-[#0B0B0D] dark:bg-[#E0531E]'
                    }`}
                    style={{ width: `${Math.max(2, Math.min(100, storageHealth.percentUsed))}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="clean-orphans-btn"
                disabled={cleaningOrphans}
                onClick={() => void handleCleanOrphanBlobs()}
                className="min-h-[38px] px-3.5 py-1.5 rounded-full border border-black/[0.1] dark:border-white/[0.14] bg-white dark:bg-[#1F1B1B] hover:bg-[#F4F4F6] dark:hover:bg-white/[0.06] disabled:opacity-55 text-xs font-semibold text-[#111114] dark:text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F28C38]" />
                {cleaningOrphans ? 'Scanning Blobs…' : 'Clean Orphan Blobs'}
              </button>

              {storageHealth?.supported && !storageHealth.persisted && (
                <button
                  type="button"
                  onClick={() => void handleRequestPersistence()}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-full border border-black/[0.1] dark:border-white/[0.14] bg-white dark:bg-[#1F1B1B] hover:bg-[#F4F4F6] dark:hover:bg-white/[0.06] text-xs font-semibold text-zinc-700 dark:text-zinc-200 whitespace-nowrap cursor-pointer"
                >
                  Protect Local Storage
                </button>
              )}

              {trashedCount > 0 && onEmptyTrash && (
                <button
                  type="button"
                  data-testid="empty-trash-btn"
                  onClick={async () => {
                    await onEmptyTrash();
                    await refreshStorageHealth();
                    setStorageNotice(`Emptied ${trashedCount} trashed ${trashedCount === 1 ? 'document' : 'documents'}.`);
                  }}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-full border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-950/50 text-xs font-semibold text-red-700 dark:text-red-300 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Empty Trash ({trashedCount})
                </button>
              )}
            </div>

            {storageNotice && (
              <div
                data-testid="storage-health-notice"
                className="text-xs font-medium text-emerald-700 dark:text-emerald-400"
              >
                {storageNotice}
              </div>
            )}
          </div>

          {/* Full Offline Library Backup & Restore (.novascan.zip) */}
          <div className="py-4 space-y-3" data-testid="full-library-backup-section">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-[#111114] dark:text-white flex items-center gap-1.5">
                  <Archive className="w-4 h-4 text-[#C83E14] dark:text-[#F28C38]" />
                  Full Offline Library Backup &amp; Restore (.novascan.zip)
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                  Archives all high-resolution pages, OCR layers, custom color tags, signatures, and encrypted vault entries into one portable ZIP.
                </div>
              </div>

              <div className="flex items-center gap-1 p-1 rounded-full bg-[#F4F4F6] dark:bg-[#231F1F]">
                <button
                  type="button"
                  data-testid="restore-mode-merge"
                  onClick={() => setRestoreMode('merge')}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                    restoreMode === 'merge'
                      ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                      : 'text-zinc-600 dark:text-zinc-300'
                  }`}
                >
                  Merge on Restore
                </button>
                <button
                  type="button"
                  data-testid="restore-mode-replace"
                  onClick={() => setRestoreMode('replace')}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                    restoreMode === 'replace'
                      ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                      : 'text-zinc-600 dark:text-zinc-300'
                  }`}
                >
                  Replace Library
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                data-testid="export-full-backup-btn"
                disabled={backupBusy}
                onClick={() => void handleExportFullBackup()}
                className="min-h-[40px] px-4 py-2 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-55 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export Full Backup (.novascan.zip)
              </button>

              <button
                type="button"
                data-testid="restore-backup-btn"
                disabled={backupBusy}
                onClick={() => backupInputRef.current?.click()}
                className="min-h-[40px] px-4 py-2 rounded-full border border-black/[0.1] dark:border-white/[0.14] bg-white dark:bg-[#1F1B1B] hover:bg-[#F4F4F6] dark:hover:bg-white/[0.06] disabled:opacity-55 text-xs font-semibold text-[#111114] dark:text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Restore Backup Archive
              </button>

              <input
                ref={backupInputRef}
                type="file"
                accept=".zip,.novascan.zip,application/zip"
                className="hidden"
                aria-label="Select a .novascan.zip library backup archive"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleRestoreBackupFile(file);
                    e.target.value = '';
                  }
                }}
              />
            </div>

            {backupMessage && (
              <div
                data-testid="backup-status-message"
                className="text-xs font-medium text-emerald-700 dark:text-emerald-400"
              >
                {backupMessage}
              </div>
            )}
            {backupError && (
              <div
                data-testid="backup-error-message"
                className="text-xs font-medium text-red-600 dark:text-red-400"
              >
                {backupError}
              </div>
            )}
          </div>

          <div className="py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-500 dark:text-zinc-400">
            <span>Legal &amp; Google Play Data Safety</span>
            <div className="flex items-center gap-4 font-medium">
              <a
                href="/privacy"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#C83E14] dark:text-[#F28C38] hover:underline"
              >
                Privacy Policy
              </a>
              <a
                href="/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#C83E14] dark:text-[#F28C38] hover:underline"
              >
                Terms of Service
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Subscription & Central Entitlement Matrix */}
      <section className="rounded-[24px] border border-black/[0.05] dark:border-white/[0.07] bg-white dark:bg-[#171414] p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-[#111114] dark:text-white">
              Subscription & Central Entitlement Manager
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 max-w-xl">
              Feature permissions and quotas are enforced centrally across PDF export, batch scanning, Vault encryption, and AI tools.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-full bg-[#F4F4F6] dark:bg-[#231F1F]">
            {(['free', 'premium'] as SubscriptionTier[]).map((tier) => (
              <button
                key={tier}
                type="button"
                onClick={() => onUpdateSettings({ subscriptionTier: tier })}
                className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  settings.subscriptionTier === tier
                    ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                {TIER_CONFIGS[tier].label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-4 rounded-2xl bg-[#F4F4F6] dark:bg-[#1F1B1B]">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">Cloud OCR Calls</div>
            <div className="mt-1 font-display text-xl font-semibold tabular-nums text-[#111114] dark:text-white">
              {settings.usage.cloudOcrCallsThisMonth}
              <span className="text-zinc-400 text-sm font-normal"> / {activeTier.monthlyCloudOcrLimit}</span>
            </div>
          </div>
          <div className="p-4 rounded-2xl bg-[#F4F4F6] dark:bg-[#1F1B1B]">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">AI Assistant Queries</div>
            <div className="mt-1 font-display text-xl font-semibold tabular-nums text-[#111114] dark:text-white">
              {settings.usage.aiAssistantQueriesThisMonth}
              <span className="text-zinc-400 text-sm font-normal"> / {activeTier.monthlyAiQueriesLimit}</span>
            </div>
          </div>
          <div className="p-4 rounded-2xl bg-[#F4F4F6] dark:bg-[#1F1B1B]">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">PDFs Exported</div>
            <div className="mt-1 font-display text-xl font-semibold tabular-nums text-[#111114] dark:text-white">
              {settings.usage.pdfsExportedThisMonth}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto rounded-2xl border border-black/[0.06] dark:border-white/[0.07]">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F4F4F6] dark:bg-[#1F1B1B]">
              <tr>
                <th className="px-4 py-2.5 font-semibold text-zinc-700 dark:text-zinc-200">Capability</th>
                <th className="px-4 py-2.5 font-semibold text-zinc-700 dark:text-zinc-200">Standard ($0)</th>
                <th className="px-4 py-2.5 font-semibold text-[#C83E14] dark:text-[#F28C38]">
                  Nova Scan Pro ($6.99/mo)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
              {featureRows.map((row) => (
                <tr key={row.label}>
                  <td className="px-4 py-2.5 font-medium text-[#111114] dark:text-white">{row.label}</td>
                  <td className="px-4 py-2.5 text-zinc-600 dark:text-zinc-400">{row.free}</td>
                  <td className="px-4 py-2.5 font-medium text-[#111114] dark:text-white">
                    <span className="inline-flex items-center gap-1.5">
                      <Check className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F28C38]" />
                      {row.pro}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
