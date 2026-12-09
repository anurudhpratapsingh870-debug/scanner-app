import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  CheckSquare,
  Copy,
  FileArchive,
  FileText,
  Folder,
  FolderPlus,
  Grid2x2,
  Layers,
  List,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Star,
  Tag,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import {
  DEFAULT_COLOR_TAGS,
  TAG_COLOR_PALETTE,
  type ColorTagDefinition,
  type DocumentRecord,
  type DocumentType,
  type SmartFilterId,
  type TagColorKey,
  type UserSettings,
  type VaultEntry,
} from '../types/document';
import { formatBytes, hydrateDocumentPages } from '../storage/documentDb';
import {
  computeCategoryCounts,
  computeSmartFilterCounts,
  computeTagCounts,
  filterByScopeAndFolder,
  filterDocuments,
  getDocColorTags,
  libraryThumbnailCache,
  SMART_FILTER_OPTIONS,
} from '../storage/libraryFilters';
import { DocumentSearchIndex } from '../storage/searchIndex';
import { buildPdfFromDocument, mergePdfBytes, triggerFileDownload } from '../pdf/pdfEngine';
import { checkEntitlement } from '../entitlements/entitlementManager';
import { useWindowedRows } from '../hooks/useWindowedRows';
import { BulkEncryptedZipModal } from './BulkEncryptedZipModal';
import { BulkTagManagerModal } from './BulkTagManagerModal';
import { DocumentTagPopover } from './DocumentTagPopover';

interface DocumentsLibraryViewProps {
  documents: DocumentRecord[];
  vaultEntries: VaultEntry[];
  unlockedVaultDocs: DocumentRecord[] | null;
  settings: UserSettings;
  onOpenDocument: (docId: string) => void;
  onUpdateDocument: (doc: DocumentRecord) => void;
  onDuplicateDocument: (docId: string) => void;
  onDeletePermanently: (docId: string) => void;
  onBulkUpdate: (ids: string[], patch: Partial<DocumentRecord>) => void;
  onBulkUpdateTags: (ids: string[], addTagIds: string[], removeTagIds: string[]) => void;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  onImportFiles: (files: FileList) => void;
  onSetupVaultPin: (pin: string) => Promise<void>;
  onUnlockVault: (pin: string) => Promise<boolean>;
  onLockVault: () => void;
  onMoveToVault: (docId: string, pin?: string) => Promise<boolean>;
  onRestoreFromVault: (entryId: string) => Promise<void>;
}

type LibraryScope = 'all' | 'favorites' | 'archive' | 'trash' | 'vault';
type SortKey = 'date' | 'name' | 'size' | 'type';

const COLOR_KEYS = Object.keys(TAG_COLOR_PALETTE) as TagColorKey[];

function useResponsiveGridColumns(): number {
  const [cols, setCols] = useState<number>(() => {
    if (typeof window === 'undefined') return 3;
    if (window.innerWidth >= 1024) return 3;
    if (window.innerWidth >= 640) return 2;
    return 1;
  });

  useEffect(() => {
    const update = () => {
      const next = window.innerWidth >= 1024 ? 3 : window.innerWidth >= 640 ? 2 : 1;
      setCols((prev) => (prev === next ? prev : next));
    };
    window.addEventListener('resize', update, { passive: true });
    return () => window.removeEventListener('resize', update);
  }, []);

  return cols;
}

interface CardProps {
  doc: DocumentRecord;
  scope: LibraryScope;
  multiSelect: boolean;
  isSelected: boolean;
  isRenaming: boolean;
  renameDraft: string;
  colorTags: ColorTagDefinition[];
  canVault: boolean;
  onSelectOrOpen: (docId: string) => void;
  onStartRename: (doc: DocumentRecord) => void;
  onChangeRenameDraft: (val: string) => void;
  onCommitRename: (doc: DocumentRecord) => void;
  onCancelRename: () => void;
  onOpenTagManager: (docId: string) => void;
  onUpdateDocument: (doc: DocumentRecord) => void;
  onDuplicateDocument: (docId: string) => void;
  onDeletePermanently: (docId: string) => void;
  onMoveToVaultClick: (doc: DocumentRecord) => void;
}

const DocumentGridCard = React.memo<CardProps>(
  ({
    doc,
    scope,
    multiSelect,
    isSelected,
    isRenaming,
    renameDraft,
    colorTags,
    onSelectOrOpen,
    onStartRename,
    onChangeRenameDraft,
    onCommitRename,
    onCancelRename,
    onOpenTagManager,
    onUpdateDocument,
    onDuplicateDocument,
    onDeletePermanently,
    onMoveToVaultClick,
  }) => {
    const cover = libraryThumbnailCache.resolve(doc);

    return (
      <div
        data-testid={`doc-card-${doc.id}`}
        className={`rounded-3xl border overflow-hidden bg-white dark:bg-[#171414] transition-colors flex flex-col ${
          isSelected
            ? 'border-[#C83E14] ring-1 ring-[#C83E14]'
            : 'border-black/[0.05] dark:border-white/[0.08] hover:border-black/15 dark:hover:border-white/20'
        }`}
      >
        <button
          type="button"
          onClick={() => onSelectOrOpen(doc.id)}
          aria-label={multiSelect ? `Select ${doc.title}` : `Open ${doc.title}`}
          className="relative aspect-[16/10] bg-[#EFEFF2] dark:bg-black/40 border-b border-black/[0.04] dark:border-white/[0.06] overflow-hidden cursor-pointer"
        >
          {cover && (
            <img
              src={cover}
              alt={doc.title}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover object-top"
            />
          )}
          {multiSelect && (
            <span
              className={`absolute top-2.5 left-2.5 w-5 h-5 rounded-md border flex items-center justify-center text-xs ${
                isSelected
                  ? 'bg-[#C83E14] border-[#C83E14] text-white'
                  : 'bg-white/90 border-neutral-400'
              }`}
            >
              {isSelected ? '✓' : ''}
            </span>
          )}
        </button>

        <div className="p-4 flex-1 flex flex-col justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            {isRenaming ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  data-testid={`rename-input-${doc.id}`}
                  value={renameDraft}
                  onChange={(e) => onChangeRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      onCommitRename(doc);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      onCancelRename();
                    }
                  }}
                  onBlur={() => onCommitRename(doc)}
                  aria-label={`Rename ${doc.title}`}
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-lg border border-[#C83E14] bg-white dark:bg-[#100E0E] text-sm font-semibold text-neutral-950 dark:text-white focus:outline-none"
                />
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onCommitRename(doc);
                  }}
                  aria-label="Save title"
                  className="w-8 h-8 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] text-white flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onSelectOrOpen(doc.id)}
                className="w-full text-left min-w-0 cursor-pointer"
              >
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {doc.title}
                </h3>
              </button>
            )}

            <button
              type="button"
              onClick={() => onSelectOrOpen(doc.id)}
              className="w-full text-left min-w-0 cursor-pointer block"
            >
              <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-slate-400">
                <span>{doc.docType}</span>
                <span aria-hidden="true">·</span>
                <span>{doc.folder}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{doc.pages.length}p</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                  {doc.intelligence.ocrConfidence ?? 98}% OCR
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{formatBytes(doc.sizeBytes)}</span>
              </div>

              {/* Unboxed inline color tags (7px swatch dot + clean text, zero static pills) */}
              {colorTags.length > 0 && (
                <div
                  data-testid={`doc-tags-${doc.id}`}
                  className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-medium text-neutral-600 dark:text-neutral-300"
                >
                  {colorTags.map((tag) => {
                    const swatch = TAG_COLOR_PALETTE[tag.color] ?? TAG_COLOR_PALETTE.slate;
                    return (
                      <span key={tag.id} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <span
                          className="w-[7px] h-[7px] rounded-full shrink-0"
                          style={{ backgroundColor: swatch.dotHex }}
                        />
                        <span>{tag.label}</span>
                      </span>
                    );
                  })}
                </div>
              )}

              {doc.pages[0]?.ocrText && (
                <p className="mt-1.5 text-[11px] font-mono text-slate-600 dark:text-slate-400 line-clamp-2 leading-relaxed">
                  {doc.pages[0].ocrText.split('\n').slice(0, 2).join(' · ')}
                </p>
              )}
            </button>
          </div>

          {/* Clean Action Row */}
          <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 pt-2.5 -mb-1">
            {scope === 'trash' ? (
              <div className="flex items-center gap-2 w-full">
                <button
                  type="button"
                  onClick={() => onUpdateDocument({ ...doc, trashed: false })}
                  className="flex-1 min-h-[34px] px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Restore
                </button>
                <button
                  type="button"
                  onClick={() => onDeletePermanently(doc.id)}
                  className="flex-1 min-h-[34px] px-2.5 py-1 rounded-lg bg-red-50 dark:bg-red-950/60 text-xs font-medium text-red-700 dark:text-red-300 cursor-pointer"
                >
                  Delete Forever
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => onUpdateDocument({ ...doc, favorite: !doc.favorite })}
                    aria-label={`Toggle favorite for ${doc.title}`}
                    title="Favorite"
                    className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-md text-slate-400 hover:text-amber-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Star className={`w-4 h-4 ${doc.favorite ? 'fill-amber-400 text-amber-500' : ''}`} />
                  </button>
                  <button
                    type="button"
                    data-testid={`tag-doc-${doc.id}`}
                    onClick={() => onOpenTagManager(doc.id)}
                    aria-label={`Manage color tags for ${doc.title}`}
                    title="Manage Color Tags"
                    className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-md text-slate-400 hover:text-[#C83E14] dark:hover:text-[#F49342] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Tag className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    data-testid={`rename-doc-${doc.id}`}
                    onClick={() => onStartRename(doc)}
                    aria-label={`Rename ${doc.title}`}
                    title="Quick Rename (F2)"
                    className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDuplicateDocument(doc.id)}
                    aria-label={`Duplicate ${doc.title}`}
                    title="Duplicate"
                    className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onMoveToVaultClick(doc)}
                    aria-label={`Encrypt ${doc.title} into Secure Vault`}
                    title="Move to Encrypted Vault"
                    className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-md text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Lock className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateDocument({ ...doc, archived: !doc.archived })}
                    aria-label={doc.archived ? `Unarchive ${doc.title}` : `Archive ${doc.title}`}
                    title={doc.archived ? 'Unarchive' : 'Archive'}
                    className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Archive className="w-4 h-4" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => onUpdateDocument({ ...doc, trashed: true, trashedAt: Date.now() })}
                  aria-label={`Move ${doc.title} to trash`}
                  title="Move to Trash"
                  className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
);
DocumentGridCard.displayName = 'DocumentGridCard';

const DocumentListRow = React.memo<CardProps>(
  ({
    doc,
    multiSelect,
    isSelected,
    isRenaming,
    renameDraft,
    colorTags,
    onSelectOrOpen,
    onStartRename,
    onChangeRenameDraft,
    onCommitRename,
    onCancelRename,
    onOpenTagManager,
    onUpdateDocument,
  }) => {
    const cover = libraryThumbnailCache.resolve(doc);
    return (
      <div
        data-testid={`doc-row-${doc.id}`}
        className={`px-4 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/50 ${
          isSelected ? 'bg-[#C83E14]/[0.05] dark:bg-[#E0531E]/10' : ''
        }`}
      >
        <div className="min-w-0 flex-1 flex items-center gap-3">
          <button
            type="button"
            onClick={() => onSelectOrOpen(doc.id)}
            className="flex items-center gap-3 shrink-0 cursor-pointer"
          >
            {multiSelect && (
              <span
                className={`w-4 h-4 rounded border flex items-center justify-center text-[10px] shrink-0 ${
                  isSelected ? 'bg-[#C83E14] border-[#C83E14] text-white' : 'border-slate-400'
                }`}
              >
                {isSelected ? '✓' : ''}
              </span>
            )}
            {cover ? (
              <img
                src={cover}
                alt={doc.title}
                loading="lazy"
                decoding="async"
                className="w-9 h-12 rounded object-cover border border-slate-200 dark:border-slate-700 shrink-0"
              />
            ) : (
              <div className="w-9 h-12 rounded border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-400">
                <FileText className="w-4 h-4" />
              </div>
            )}
          </button>

          <div className="min-w-0 flex-1">
            {isRenaming ? (
              <input
                type="text"
                autoFocus
                data-testid={`rename-input-${doc.id}`}
                value={renameDraft}
                onChange={(e) => onChangeRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onCommitRename(doc);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancelRename();
                  }
                }}
                onBlur={() => onCommitRename(doc)}
                aria-label={`Rename ${doc.title}`}
                className="w-full max-w-sm h-8 px-2.5 rounded-lg border border-[#C83E14] bg-white dark:bg-[#100E0E] text-sm font-semibold text-neutral-950 dark:text-white focus:outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => onSelectOrOpen(doc.id)}
                className="text-left min-w-0 block w-full cursor-pointer"
              >
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {doc.title}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5">
                  <span>{doc.docType}</span>
                  <span aria-hidden="true">·</span>
                  <span>{doc.folder}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{doc.pages.length} pages</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatBytes(doc.sizeBytes)}</span>
                  {colorTags.map((tag) => {
                    const swatch = TAG_COLOR_PALETTE[tag.color] ?? TAG_COLOR_PALETTE.slate;
                    return (
                      <span
                        key={tag.id}
                        className="inline-flex items-center gap-1 ml-1 text-[11px] font-medium text-neutral-600 dark:text-neutral-300"
                      >
                        <span
                          className="w-[7px] h-[7px] rounded-full"
                          style={{ backgroundColor: swatch.dotHex }}
                        />
                        {tag.label}
                      </span>
                    );
                  })}
                </div>
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onOpenTagManager(doc.id)}
            aria-label={`Tags for ${doc.title}`}
            title="Manage Color Tags"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-md text-slate-400 hover:text-[#C83E14] cursor-pointer"
          >
            <Tag className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onStartRename(doc)}
            aria-label={`Rename ${doc.title}`}
            title="Quick Rename (F2)"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onUpdateDocument({ ...doc, favorite: !doc.favorite })}
            aria-label={`Star ${doc.title}`}
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-md text-slate-400 hover:text-amber-500 cursor-pointer"
          >
            <Star className={`w-4 h-4 ${doc.favorite ? 'fill-amber-400 text-amber-500' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => onUpdateDocument({ ...doc, trashed: true, trashedAt: Date.now() })}
            aria-label={`Trash ${doc.title}`}
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-md text-slate-400 hover:text-red-600 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }
);
DocumentListRow.displayName = 'DocumentListRow';

export const DocumentsLibraryView: React.FC<DocumentsLibraryViewProps> = ({
  documents,
  vaultEntries,
  unlockedVaultDocs,
  settings,
  onOpenDocument,
  onUpdateDocument,
  onDuplicateDocument,
  onDeletePermanently,
  onBulkUpdate,
  onBulkUpdateTags,
  onUpdateSettings,
  onImportFiles,
  onSetupVaultPin,
  onUnlockVault,
  onLockVault,
  onMoveToVault,
  onRestoreFromVault,
}) => {
  const [scope, setScope] = useState<LibraryScope>('all');
  const [selectedFolder, setSelectedFolder] = useState<string>('All Folders');
  const [customFolders, setCustomFolders] = useState<string[]>(['Finance', 'Expenses', 'Legal', 'Study', 'General']);
  const [newFolderName, setNewFolderName] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);

  // Quick-filter bar state: Categories + Custom Color Tags + Smart Filters
  const [selectedCategories, setSelectedCategories] = useState<DocumentType[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedSmartFilters, setSelectedSmartFilters] = useState<SmartFilterId[]>([]);
  const [showNewTagInline, setShowNewTagInline] = useState(false);
  const [newTagLabel, setNewTagLabel] = useState('');
  const [newTagColor, setNewTagColor] = useState<TagColorKey>('crimson');

  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('date');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkFolder, setBulkFolder] = useState('General');
  const [showZipExportModal, setShowZipExportModal] = useState(false);
  const [showBulkTagModal, setShowBulkTagModal] = useState(false);
  const [taggingDocId, setTaggingDocId] = useState<string | null>(null);

  // Inline quick-rename state
  const [renamingDocId, setRenamingDocId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [feedback, setFeedback] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  // Vault UI state
  const [pinInput, setPinInput] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);

  const customTags = useMemo<ColorTagDefinition[]>(
    () => (settings.customTags && settings.customTags.length > 0 ? settings.customTags : DEFAULT_COLOR_TAGS),
    [settings.customTags]
  );

  const canVault = checkEntitlement(settings.subscriptionTier, 'secure_vault', settings.usage).allowed;

  const allFolders = useMemo(() => {
    const set = new Set<string>(customFolders);
    documents.forEach((d) => d.folder && set.add(d.folder));
    return ['All Folders', ...Array.from(set)];
  }, [customFolders, documents]);

  // Fast inverted prefix FTS index (<5ms across 1,000+ scanned pages)
  const searchIndex = useMemo(() => {
    const index = new DocumentSearchIndex();
    index.rebuild(documents);
    return index;
  }, [documents]);

  // Scope + Folder baseline for accurate live counts inside the Quick-Filter Bar
  const scopedDocs = useMemo(
    () => (scope === 'vault' ? [] : filterByScopeAndFolder(documents, scope, selectedFolder)),
    [documents, scope, selectedFolder]
  );

  const categoryCounts = useMemo(() => computeCategoryCounts(scopedDocs), [scopedDocs]);
  const tagCounts = useMemo(() => computeTagCounts(scopedDocs, customTags), [scopedDocs, customTags]);
  const smartCounts = useMemo(
    () => computeSmartFilterCounts(scopedDocs, customTags),
    [scopedDocs, customTags]
  );

  const filteredDocs = useMemo(() => {
    if (scope === 'vault') return [];
    const matchingSearchIds = searchIndex.search(query);
    return filterDocuments(documents, {
      scope,
      selectedFolder,
      selectedCategories,
      selectedTagIds,
      smartFilters: selectedSmartFilters,
      matchingSearchIds,
      customTags,
      sortBy,
    });
  }, [
    documents,
    query,
    scope,
    searchIndex,
    selectedFolder,
    selectedCategories,
    selectedTagIds,
    selectedSmartFilters,
    customTags,
    sortBy,
  ]);

  const hasActiveFilters =
    selectedCategories.length > 0 ||
    selectedTagIds.length > 0 ||
    selectedSmartFilters.length > 0 ||
    selectedFolder !== 'All Folders' ||
    query.trim().length > 0;

  const resetAllFilters = useCallback(() => {
    setSelectedCategories([]);
    setSelectedTagIds([]);
    setSelectedSmartFilters([]);
    setSelectedFolder('All Folders');
    setQuery('');
  }, []);

  const showNotice = useCallback((msg: string) => {
    setFeedback(msg);
    window.setTimeout(() => setFeedback((c) => (c === msg ? null : c)), 2800);
  }, []);

  const toggleSelection = useCallback((id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const handleSelectOrOpen = useCallback(
    (docId: string) => {
      if (multiSelect) {
        toggleSelection(docId);
      } else {
        onOpenDocument(docId);
      }
    },
    [multiSelect, toggleSelection, onOpenDocument]
  );

  // Tag CRUD helpers
  const createColorTag = useCallback(
    (label: string, color: TagColorKey): ColorTagDefinition => {
      const clean = label.trim().slice(0, 28);
      const slug = clean
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const existing = customTags.find(
        (t) => t.id === slug || t.label.toLowerCase() === clean.toLowerCase()
      );
      if (existing) return existing;
      const created: ColorTagDefinition = {
        id: slug || `tag-${Date.now()}`,
        label: clean,
        color,
      };
      onUpdateSettings({ customTags: [...customTags, created] });
      return created;
    },
    [customTags, onUpdateSettings]
  );

  const handleRecolorTag = useCallback(
    (tagId: string, color: TagColorKey) => {
      onUpdateSettings({
        customTags: customTags.map((t) => (t.id === tagId ? { ...t, color } : t)),
      });
    },
    [customTags, onUpdateSettings]
  );

  const handleDeleteTag = useCallback(
    (tagId: string) => {
      const target = customTags.find((t) => t.id === tagId);
      onUpdateSettings({
        customTags: customTags.filter((t) => t.id !== tagId),
      });
      setSelectedTagIds((prev) => prev.filter((id) => id !== tagId));
      // Also strip deleted tag from any documents holding it
      const affected = documents
        .filter(
          (d) =>
            d.tags.includes(tagId) ||
            (target && d.tags.some((raw) => raw.toLowerCase() === target.label.toLowerCase()))
        )
        .map((d) => d.id);
      if (affected.length > 0) {
        onBulkUpdateTags(affected, [], [tagId]);
      }
      if (target) showNotice(`Removed tag "${target.label}"`);
    },
    [customTags, documents, onBulkUpdateTags, onUpdateSettings, showNotice]
  );

  const handleToggleTagOnDoc = useCallback(
    (doc: DocumentRecord, tag: ColorTagDefinition) => {
      const lowerId = tag.id.toLowerCase();
      const lowerLabel = tag.label.toLowerCase();
      const hasIt = doc.tags.some((t) => t.toLowerCase() === lowerId || t.toLowerCase() === lowerLabel);
      const nextTags = hasIt
        ? doc.tags.filter((t) => t.toLowerCase() !== lowerId && t.toLowerCase() !== lowerLabel)
        : [...doc.tags, tag.id];
      onUpdateDocument({ ...doc, tags: nextTags, updatedAt: Date.now() });
    },
    [onUpdateDocument]
  );

  // Inline quick-rename handlers
  const handleStartRename = useCallback((doc: DocumentRecord) => {
    setRenamingDocId(doc.id);
    setRenameDraft(doc.title);
  }, []);

  const handleCommitRename = useCallback(
    (doc: DocumentRecord) => {
      const clean = renameDraft.trim();
      setRenamingDocId(null);
      if (!clean || clean === doc.title) return;
      onUpdateDocument({ ...doc, title: clean, updatedAt: Date.now() });
      showNotice(`Renamed to "${clean}"`);
    },
    [renameDraft, onUpdateDocument, showNotice]
  );

  const handleCancelRename = useCallback(() => {
    setRenamingDocId(null);
    setRenameDraft('');
  }, []);

  const handleMoveToVaultClick = useCallback(
    async (doc: DocumentRecord) => {
      if (!canVault) {
        showNotice('Secure Vault requires Nova Scan Pro');
        return;
      }
      const moved = await onMoveToVault(doc.id);
      if (moved) {
        showNotice(`Encrypted & moved ${doc.title} to Secure Vault`);
      } else {
        setScope('vault');
        showNotice('Unlock or configure Secure Vault first');
      }
    },
    [canVault, onMoveToVault, showNotice]
  );

  // Library Keyboard Shortcuts (/, F2, Ctrl/Cmd+A, Esc, Delete)
  useEffect(() => {
    if (scope === 'vault') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (showZipExportModal || showBulkTagModal || taggingDocId) {
        if (e.key === 'Escape') {
          setShowZipExportModal(false);
          setShowBulkTagModal(false);
          setTaggingDocId(null);
        }
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        if (renamingDocId) {
          handleCancelRename();
          return;
        }
        if (showNewTagInline) {
          setShowNewTagInline(false);
          return;
        }
        if (selectedIds.length > 0 || multiSelect) {
          setSelectedIds([]);
          setMultiSelect(false);
        }
        return;
      }

      if (isEditable) return;

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (filteredDocs.length > 0) {
          e.preventDefault();
          setMultiSelect(true);
          setSelectedIds(filteredDocs.map((d) => d.id));
        }
        return;
      }

      if (e.key === 'F2') {
        const targetDoc =
          selectedIds.length === 1
            ? filteredDocs.find((d) => d.id === selectedIds[0])
            : filteredDocs[0];
        if (targetDoc) {
          e.preventDefault();
          handleStartRename(targetDoc);
        }
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && multiSelect && selectedIds.length > 0 && scope !== 'trash') {
        e.preventDefault();
        onBulkUpdate(selectedIds, { trashed: true, trashedAt: Date.now() });
        showNotice(`Moved ${selectedIds.length} ${selectedIds.length === 1 ? 'document' : 'documents'} to Trash`);
        setSelectedIds([]);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    scope,
    showZipExportModal,
    showBulkTagModal,
    taggingDocId,
    renamingDocId,
    showNewTagInline,
    selectedIds,
    multiSelect,
    filteredDocs,
    handleCancelRename,
    handleStartRename,
    onBulkUpdate,
    showNotice,
  ]);

  const handleBulkExportMerged = async () => {
    const chosen = documents.filter((d) => selectedIds.includes(d.id));
    if (chosen.length === 0) return;
    try {
      const pdfBinaries: Uint8Array[] = [];
      for (const rawDoc of chosen) {
        const doc = await hydrateDocumentPages(rawDoc);
        const bytes = await buildPdfFromDocument(doc, {
          quality: 'balanced',
          pageSize: 'A4',
          searchableOcrLayer: true,
          includePageNumbers: true,
          flattenAnnotations: true,
        });
        pdfBinaries.push(bytes);
      }
      const merged = await mergePdfBytes(pdfBinaries);
      triggerFileDownload(merged, `NovaScan_Batch_${chosen.length}_Docs.pdf`, 'application/pdf');
      showNotice(`Exported merged PDF (${chosen.length} documents)`);
    } catch {
      showNotice('Could not merge selected documents');
    }
  };

  const handleCreateFolder = () => {
    const clean = newFolderName.trim();
    if (!clean) return;
    if (!customFolders.includes(clean)) {
      setCustomFolders((prev) => [...prev, clean]);
    }
    setSelectedFolder(clean);
    setNewFolderName('');
    setShowNewFolder(false);
  };

  const handleInlineNewTagSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newTagLabel.trim();
    if (!clean) return;
    const created = createColorTag(clean, newTagColor);
    setNewTagLabel('');
    setShowNewTagInline(false);
    showNotice(`Created color tag "${created.label}"`);
  };

  const handleVaultSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setVaultError(null);
    if (!canVault) {
      setVaultError('Secure Vault requires Nova Scan Pro. Switch plans in Profile to enable.');
      return;
    }
    setVaultBusy(true);
    try {
      if (!settings.vaultConfigured) {
        if (pinInput.length < 4) {
          setVaultError('Passphrase must be at least 4 characters.');
          return;
        }
        if (pinInput !== pinConfirm) {
          setVaultError('Passphrases do not match.');
          return;
        }
        await onSetupVaultPin(pinInput);
        setPinInput('');
        setPinConfirm('');
        showNotice('AES-256-GCM Secure Vault initialized and unlocked');
      } else {
        const ok = await onUnlockVault(pinInput);
        if (!ok) {
          setVaultError('Incorrect vault passphrase.');
        } else {
          setPinInput('');
        }
      }
    } finally {
      setVaultBusy(false);
    }
  };

  const counts = {
    all: documents.filter((d) => !d.trashed && !d.archived).length,
    favorites: documents.filter((d) => !d.trashed && !d.archived && d.favorite).length,
    archive: documents.filter((d) => !d.trashed && d.archived).length,
    trash: documents.filter((d) => d.trashed).length,
    vault: vaultEntries.length,
  };

  // Windowed grid & list rendering for smooth 60fps scrolling at 500+ docs
  const gridCols = useResponsiveGridColumns();
  const windowedGrid = useWindowedRows({
    totalItems: filteredDocs.length,
    columns: viewMode === 'grid' ? gridCols : 1,
    rowHeight: viewMode === 'grid' ? 372 : 76,
    overscanRows: 2,
    activationThreshold: 24,
  });

  const visibleDocs = useMemo(
    () => filteredDocs.slice(windowedGrid.startIndex, windowedGrid.endIndex),
    [filteredDocs, windowedGrid.startIndex, windowedGrid.endIndex]
  );

  const taggingDoc = taggingDocId ? documents.find((d) => d.id === taggingDocId) ?? null : null;

  return (
    <div className="space-y-5 pb-24 lg:pb-10">
      {/* Scope Segmented Navigation + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 rounded-2xl bg-black/[0.05] dark:bg-white/[0.06] overflow-x-auto max-w-full">
          {(
            [
              { id: 'all', label: `All (${counts.all})` },
              { id: 'favorites', label: `Starred (${counts.favorites})` },
              { id: 'archive', label: `Archive (${counts.archive})` },
              { id: 'trash', label: `Trash (${counts.trash})` },
              { id: 'vault', label: `Vault (${counts.vault})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setScope(tab.id);
                setSelectedIds([]);
              }}
              className={`min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                scope === tab.id
                  ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white shadow-xs'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {scope !== 'vault' && (
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              data-testid="library-import-btn"
              onClick={() => importInputRef.current?.click()}
              className="min-h-[38px] px-3.5 py-1.5 rounded-full border border-black/[0.07] dark:border-white/[0.08] bg-white dark:bg-[#171414] hover:border-[#C83E14]/40 text-xs font-medium text-neutral-800 dark:text-neutral-100 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F49342]" />
              Import PDF / Images
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept="image/*,application/pdf"
              multiple
              className="hidden"
              aria-label="Import PDF files or images into library"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onImportFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />

            <button
              type="button"
              data-testid="library-select-toggle"
              onClick={() => {
                setMultiSelect((m) => !m);
                setSelectedIds([]);
              }}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                multiSelect
                  ? 'border-[#C83E14] bg-[#C83E14]/10 dark:bg-[#E0531E]/15 text-[#9C250B] dark:text-[#F49342]'
                  : 'border-black/[0.07] dark:border-white/[0.08] bg-white dark:bg-[#171414] text-neutral-700 dark:text-neutral-200'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              {multiSelect ? `Selected (${selectedIds.length})` : 'Select'}
            </button>

            <div className="flex items-center p-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-label="Grid view"
                className={`p-1.5 rounded-md cursor-pointer ${
                  viewMode === 'grid'
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                    : 'text-slate-400'
                }`}
              >
                <Grid2x2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-label="List view"
                className={`p-1.5 rounded-md cursor-pointer ${
                  viewMode === 'list'
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                    : 'text-slate-400'
                }`}
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {feedback && (
        <div
          data-testid="library-feedback-toast"
          className="px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-[#241E1E] border border-white/10 text-white text-xs font-medium"
        >
          {feedback}
        </div>
      )}

      {/* SECURE VAULT VIEW */}
      {scope === 'vault' ? (
        <section className="rounded-3xl border border-black/[0.05] dark:border-white/[0.08] bg-white dark:bg-[#171414] p-6 lg:p-8 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-black/[0.05] dark:border-white/[0.07] pb-5">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold font-display text-neutral-950 dark:text-neutral-100 flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[#C83E14] dark:text-[#F49342]" />
                AES-256-GCM Encrypted Secure Vault
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
                Documents stored here are encrypted locally in your browser using Web Crypto PBKDF2-SHA256 (120,000 iterations) and AES-256-GCM before being written to IndexedDB.
              </p>
            </div>
            {unlockedVaultDocs && (
              <button
                type="button"
                onClick={onLockVault}
                className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                Lock Vault
              </button>
            )}
          </div>

          {!unlockedVaultDocs ? (
            <form onSubmit={handleVaultSubmit} className="max-w-md space-y-4">
              <div className="space-y-1">
                <label htmlFor="vault-pin" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {settings.vaultConfigured
                    ? 'Enter Vault Passphrase to Unlock'
                    : 'Create a Vault Passphrase (min 4 characters)'}
                </label>
                <input
                  id="vault-pin"
                  type="password"
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder="Enter passphrase"
                  className="w-full h-11 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              {!settings.vaultConfigured && (
                <div className="space-y-1">
                  <label
                    htmlFor="vault-pin-confirm"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Confirm Passphrase
                  </label>
                  <input
                    id="vault-pin-confirm"
                    type="password"
                    value={pinConfirm}
                    onChange={(e) => setPinConfirm(e.target.value)}
                    placeholder="Re-enter passphrase"
                    className="w-full h-11 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </div>
              )}

              {vaultError && (
                <div className="text-xs text-red-600 dark:text-red-400 font-medium">{vaultError}</div>
              )}

              <button
                type="submit"
                disabled={vaultBusy}
                className="min-h-[42px] inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-60 text-white text-sm font-semibold cursor-pointer"
              >
                <Unlock className="w-4 h-4" />
                {vaultBusy
                  ? 'Deriving Key…'
                  : settings.vaultConfigured
                  ? `Unlock Vault (${vaultEntries.length} encrypted)`
                  : 'Create Encrypted Vault'}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              {unlockedVaultDocs.length === 0 ? (
                <div className="p-8 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
                  <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                    Your encrypted vault is unlocked and empty.
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Open the All Documents tab and click the Lock icon on any document to encrypt and move it here.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {unlockedVaultDocs.map((vdoc) => (
                    <div
                      key={vdoc.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/50"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {vdoc.title}
                          </h3>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {vdoc.docType} · {vdoc.pages.length} {vdoc.pages.length === 1 ? 'pg' : 'pgs'} · Decrypted in RAM
                          </p>
                        </div>
                        <Lock className="w-4 h-4 text-emerald-600 shrink-0" />
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void onRestoreFromVault(vdoc.id)}
                          className="flex-1 min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
                        >
                          Move Back to Library
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      ) : (
        <>
          {/* Search, Folder Strip, and Sort Toolbar */}
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search filenames, folders, tags, or OCR text… (press /)"
                  aria-label="Search documents"
                  className="w-full h-11 pl-10 pr-4 rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#171414] text-sm text-neutral-950 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-[#C83E14]"
                />
              </div>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                aria-label="Sort documents"
                className="h-11 px-3.5 rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#171414] text-sm text-neutral-700 dark:text-neutral-200"
              >
                <option value="date">Sort: Most Recent</option>
                <option value="name">Sort: Name (A–Z)</option>
                <option value="size">Sort: File Size</option>
                <option value="type">Sort: Document Type</option>
              </select>
            </div>

            {/* Folders Row */}
            <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
              {allFolders.map((folder) => (
                <button
                  key={folder}
                  type="button"
                  onClick={() => setSelectedFolder(folder)}
                  className={`min-h-[34px] px-3.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    selectedFolder === folder
                      ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                      : 'bg-white dark:bg-[#171414] border border-black/[0.06] dark:border-white/[0.08] text-neutral-600 dark:text-neutral-300 hover:border-black/15'
                  }`}
                >
                  <Folder className="w-3.5 h-3.5" />
                  {folder}
                </button>
              ))}
              {showNewFolder ? (
                <div className="inline-flex items-center gap-1.5 shrink-0">
                  <input
                    type="text"
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleCreateFolder()}
                    placeholder="Folder name"
                    aria-label="New folder name"
                    className="h-8 px-2.5 rounded-lg border border-black/10 dark:border-white/15 bg-white dark:bg-[#171414] text-xs w-32"
                  />
                  <button
                    type="button"
                    onClick={handleCreateFolder}
                    className="h-8 px-3 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] text-white text-xs font-medium cursor-pointer"
                  >
                    Add
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowNewFolder(true)}
                  className="min-h-[34px] px-3 py-1 rounded-full border border-dashed border-neutral-300 dark:border-neutral-700 text-xs text-neutral-500 hover:text-neutral-950 dark:hover:text-white inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  New Folder
                </button>
              )}
            </div>

            {/* Quick-Filter Bar: Categories + Custom Color Tags + Smart Filters */}
            <section
              data-testid="library-quick-filter-bar"
              aria-label="Quick filters by category, color tag, and smart criteria"
              className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#171414] p-3.5 space-y-2.5"
            >
              {/* Categories Row */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 mr-1.5">
                  Category
                </span>
                <button
                  type="button"
                  data-testid="filter-cat-all"
                  onClick={() => setSelectedCategories([])}
                  className={`min-h-[30px] px-2.5 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    selectedCategories.length === 0
                      ? 'bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                      : 'border border-black/[0.07] dark:border-white/[0.1] text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-white/[0.05]'
                  }`}
                >
                  All <span className="font-mono tabular-nums opacity-75">({scopedDocs.length})</span>
                </button>
                {categoryCounts.map(({ category, count }) => {
                  const active = selectedCategories.includes(category);
                  return (
                    <button
                      key={category}
                      type="button"
                      data-testid={`filter-cat-${category.toLowerCase().replace(/\s+/g, '-')}`}
                      onClick={() =>
                        setSelectedCategories((prev) =>
                          prev.includes(category) ? prev.filter((c) => c !== category) : [...prev, category]
                        )
                      }
                      className={`min-h-[30px] px-2.5 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#C83E14] text-white'
                          : 'border border-black/[0.07] dark:border-white/[0.1] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      {category}{' '}
                      <span className="font-mono tabular-nums opacity-75">({count})</span>
                    </button>
                  );
                })}
              </div>

              {/* Custom Color Tags Row */}
              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-black/[0.04] dark:border-white/[0.06]">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 mr-1.5">
                  Color Tags
                </span>
                {customTags.map((tag) => {
                  const active = selectedTagIds.includes(tag.id);
                  const swatch = TAG_COLOR_PALETTE[tag.color] ?? TAG_COLOR_PALETTE.slate;
                  const count = tagCounts[tag.id] ?? 0;
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      data-testid={`filter-tag-${tag.id}`}
                      onClick={() =>
                        setSelectedTagIds((prev) =>
                          prev.includes(tag.id) ? prev.filter((id) => id !== tag.id) : [...prev, tag.id]
                        )
                      }
                      className={`min-h-[30px] px-2.5 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer border ${
                        active
                          ? 'border-[#C83E14] bg-[#C83E14]/10 dark:bg-[#E0531E]/20 text-[#9C250B] dark:text-[#F49342]'
                          : 'border-black/[0.07] dark:border-white/[0.1] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: swatch.dotHex }}
                      />
                      <span>{tag.label}</span>
                      <span className="font-mono tabular-nums opacity-65">({count})</span>
                    </button>
                  );
                })}

                {showNewTagInline ? (
                  <form
                    onSubmit={handleInlineNewTagSubmit}
                    className="inline-flex flex-wrap items-center gap-1.5 pl-1"
                  >
                    <input
                      type="text"
                      autoFocus
                      data-testid="quick-new-tag-input"
                      value={newTagLabel}
                      onChange={(e) => setNewTagLabel(e.target.value)}
                      placeholder="Tag label"
                      maxLength={28}
                      aria-label="New color tag label"
                      className="h-8 px-2.5 rounded-lg border border-black/15 dark:border-white/15 bg-white dark:bg-[#100E0E] text-xs w-28"
                    />
                    <div className="inline-flex items-center gap-1">
                      {COLOR_KEYS.map((ck) => (
                        <button
                          key={ck}
                          type="button"
                          onClick={() => setNewTagColor(ck)}
                          aria-label={`Color ${TAG_COLOR_PALETTE[ck].label}`}
                          className={`w-4 h-4 rounded-full cursor-pointer ${
                            newTagColor === ck
                              ? 'ring-2 ring-offset-1 ring-neutral-900 dark:ring-white dark:ring-offset-[#171414]'
                              : 'opacity-75 hover:opacity-100'
                          }`}
                          style={{ backgroundColor: TAG_COLOR_PALETTE[ck].dotHex }}
                        />
                      ))}
                    </div>
                    <button
                      type="submit"
                      data-testid="quick-new-tag-save"
                      disabled={!newTagLabel.trim()}
                      className="h-8 px-2.5 rounded-lg bg-[#0B0B0D] dark:bg-[#E0531E] disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowNewTagInline(false)}
                      aria-label="Cancel new tag"
                      className="h-8 w-7 rounded-lg text-neutral-400 hover:text-neutral-800 dark:hover:text-white flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    data-testid="quick-new-tag-btn"
                    onClick={() => setShowNewTagInline(true)}
                    className="min-h-[30px] px-2.5 py-1 rounded-lg border border-dashed border-neutral-300 dark:border-neutral-700 text-xs font-medium text-neutral-500 hover:text-neutral-950 dark:hover:text-white inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    New Tag
                  </button>
                )}
              </div>

              {/* Smart Filters + Reset Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-black/[0.04] dark:border-white/[0.06]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 mr-1.5">
                    Smart
                  </span>
                  {SMART_FILTER_OPTIONS.map((sf) => {
                    const active = selectedSmartFilters.includes(sf.id);
                    const count = smartCounts[sf.id] ?? 0;
                    return (
                      <button
                        key={sf.id}
                        type="button"
                        data-testid={`filter-smart-${sf.id}`}
                        onClick={() =>
                          setSelectedSmartFilters((prev) =>
                            prev.includes(sf.id) ? prev.filter((id) => id !== sf.id) : [...prev, sf.id]
                          )
                        }
                        className={`min-h-[30px] px-2.5 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer border ${
                          active
                            ? 'border-[#0B0B0D] dark:border-[#E0531E] bg-[#0B0B0D] dark:bg-[#E0531E] text-white'
                            : 'border-black/[0.07] dark:border-white/[0.1] text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        {sf.label}{' '}
                        <span className="font-mono tabular-nums opacity-70">({count})</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-3 text-[11px] text-neutral-500 dark:text-neutral-400">
                  {hasActiveFilters ? (
                    <>
                      <span className="font-mono tabular-nums">
                        Showing {filteredDocs.length} of {scopedDocs.length}
                      </span>
                      <button
                        type="button"
                        data-testid="reset-library-filters-btn"
                        onClick={resetAllFilters}
                        className="font-semibold text-[#C83E14] dark:text-[#F49342] hover:underline cursor-pointer"
                      >
                        Reset filters
                      </button>
                    </>
                  ) : (
                    <span className="hidden md:inline text-neutral-400 dark:text-neutral-500">
                      Shortcuts: / Search · F2 Rename · Ctrl+A Select · Esc Clear
                    </span>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* Bulk Operations Bar */}
          {multiSelect && selectedIds.length > 0 && (
            <div className="p-3.5 rounded-2xl border border-[#C83E14]/25 bg-[#C83E14]/[0.06] dark:bg-[#E0531E]/15 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="font-semibold text-[#8A1A0A] dark:text-[#F49342]">
                {selectedIds.length} {selectedIds.length === 1 ? 'document' : 'documents'} selected
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="bulk-manage-tags-btn"
                  onClick={() => setShowBulkTagModal(true)}
                  className="px-3.5 py-1.5 rounded-full bg-white dark:bg-[#1E1A1A] border border-black/[0.12] dark:border-white/[0.15] text-neutral-800 dark:text-neutral-100 hover:border-[#C83E14] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Tag className="w-3.5 h-3.5 text-[#C83E14] dark:text-[#F49342]" />
                  Manage Tags
                </button>
                <button
                  type="button"
                  onClick={() => void handleBulkExportMerged()}
                  className="px-3.5 py-1.5 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  Merge &amp; Export PDF
                </button>
                <button
                  type="button"
                  onClick={() => setShowZipExportModal(true)}
                  className="px-3.5 py-1.5 rounded-full bg-white dark:bg-[#1E1A1A] border border-[#C83E14]/40 text-[#9C250B] dark:text-[#F49342] hover:bg-[#C83E14]/10 font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileArchive className="w-3.5 h-3.5" />
                  Export Encrypted ZIP
                </button>
                <div className="inline-flex items-center gap-1">
                  <select
                    value={bulkFolder}
                    onChange={(e) => setBulkFolder(e.target.value)}
                    aria-label="Destination folder"
                    className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    {allFolders
                      .filter((f) => f !== 'All Folders')
                      .map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      onBulkUpdate(selectedIds, { folder: bulkFolder });
                      setSelectedIds([]);
                      showNotice(`Moved to ${bulkFolder}`);
                    }}
                    className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-medium cursor-pointer"
                  >
                    Move
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onBulkUpdate(selectedIds, { archived: true });
                    setSelectedIds([]);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-medium cursor-pointer"
                >
                  Archive
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onBulkUpdate(selectedIds, { trashed: true, trashedAt: Date.now() });
                    setSelectedIds([]);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-medium cursor-pointer"
                >
                  Move to Trash
                </button>
              </div>
            </div>
          )}

          {/* Documents Grid or List (Windowed for 500+ docs, native for small libraries) */}
          {filteredDocs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-[#171414] p-12 text-center space-y-2.5">
              <FileText className="w-8 h-8 mx-auto text-slate-400" />
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                No matching documents
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {hasActiveFilters
                  ? 'No documents match your active category, tag, smart filter, or search criteria.'
                  : scope === 'trash'
                  ? 'Trash is empty.'
                  : 'Scan or import a PDF or image to populate this view.'}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="mt-1 px-4 py-1.5 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] text-white text-xs font-semibold cursor-pointer"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <div ref={windowedGrid.containerRef}>
              {windowedGrid.topSpacerPx > 0 && (
                <div style={{ height: `${windowedGrid.topSpacerPx}px` }} aria-hidden="true" />
              )}

              {viewMode === 'grid' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {visibleDocs.map((doc) => (
                    <DocumentGridCard
                      key={doc.id}
                      doc={doc}
                      scope={scope}
                      multiSelect={multiSelect}
                      isSelected={selectedIds.includes(doc.id)}
                      isRenaming={renamingDocId === doc.id}
                      renameDraft={renameDraft}
                      colorTags={getDocColorTags(doc, customTags)}
                      canVault={canVault}
                      onSelectOrOpen={handleSelectOrOpen}
                      onStartRename={handleStartRename}
                      onChangeRenameDraft={setRenameDraft}
                      onCommitRename={handleCommitRename}
                      onCancelRename={handleCancelRename}
                      onOpenTagManager={setTaggingDocId}
                      onUpdateDocument={onUpdateDocument}
                      onDuplicateDocument={onDuplicateDocument}
                      onDeletePermanently={onDeletePermanently}
                      onMoveToVaultClick={(d) => void handleMoveToVaultClick(d)}
                    />
                  ))}
                </div>
              ) : (
                <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#171414] overflow-hidden divide-y divide-black/[0.05] dark:divide-white/[0.06]">
                  {visibleDocs.map((doc) => (
                    <DocumentListRow
                      key={doc.id}
                      doc={doc}
                      scope={scope}
                      multiSelect={multiSelect}
                      isSelected={selectedIds.includes(doc.id)}
                      isRenaming={renamingDocId === doc.id}
                      renameDraft={renameDraft}
                      colorTags={getDocColorTags(doc, customTags)}
                      canVault={canVault}
                      onSelectOrOpen={handleSelectOrOpen}
                      onStartRename={handleStartRename}
                      onChangeRenameDraft={setRenameDraft}
                      onCommitRename={handleCommitRename}
                      onCancelRename={handleCancelRename}
                      onOpenTagManager={setTaggingDocId}
                      onUpdateDocument={onUpdateDocument}
                      onDuplicateDocument={onDuplicateDocument}
                      onDeletePermanently={onDeletePermanently}
                      onMoveToVaultClick={(d) => void handleMoveToVaultClick(d)}
                    />
                  ))}
                </div>
              )}

              {windowedGrid.bottomSpacerPx > 0 && (
                <div style={{ height: `${windowedGrid.bottomSpacerPx}px` }} aria-hidden="true" />
              )}
            </div>
          )}
        </>
      )}

      {/* Inline Card Tag Popover Modal */}
      {taggingDoc && (
        <DocumentTagPopover
          doc={taggingDoc}
          customTags={customTags}
          onToggleTag={(tag) => handleToggleTagOnDoc(taggingDoc, tag)}
          onCreateTag={(label, color, assignToDoc) => {
            const created = createColorTag(label, color);
            if (assignToDoc) {
              handleToggleTagOnDoc(taggingDoc, created);
            }
          }}
          onRecolorTag={handleRecolorTag}
          onDeleteTag={handleDeleteTag}
          onClose={() => setTaggingDocId(null)}
        />
      )}

      {/* Bulk Color Tag Manager Modal */}
      {showBulkTagModal && selectedIds.length > 0 && (
        <BulkTagManagerModal
          selectedDocuments={documents.filter((d) => selectedIds.includes(d.id))}
          customTags={customTags}
          onCreateTag={(label, color) => createColorTag(label, color)}
          onApplyBulkTags={(addTagIds, removeTagIds) => {
            onBulkUpdateTags(selectedIds, addTagIds, removeTagIds);
            setShowBulkTagModal(false);
            showNotice(`Updated tags on ${selectedIds.length} ${selectedIds.length === 1 ? 'document' : 'documents'}`);
          }}
          onClose={() => setShowBulkTagModal(false)}
        />
      )}

      {/* Bulk Encrypted ZIP Modal */}
      {showZipExportModal && selectedIds.length > 0 && (
        <BulkEncryptedZipModal
          documents={documents.filter((d) => selectedIds.includes(d.id))}
          onClose={() => setShowZipExportModal(false)}
          onExportComplete={({ filename, fileCount, byteLength, encryptionMode }) => {
            setShowZipExportModal(false);
            setSelectedIds([]);
            setMultiSelect(false);
            const algo = encryptionMode === 'aes256' ? 'AES-256' : 'ZipCrypto';
            showNotice(
              `Downloaded ${filename} (${fileCount} ${fileCount === 1 ? 'PDF' : 'PDFs'}, ${formatBytes(byteLength)}, ${algo} encrypted)`
            );
          }}
        />
      )}
    </div>
  );
};
