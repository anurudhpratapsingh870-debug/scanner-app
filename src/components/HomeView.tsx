import React, { useRef } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Camera,
  ChevronRight,
  FileDiff,
  FileDown,
  FileImage,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Layers,
  Lock,
  PenTool,
  Receipt,
  Scissors,
  Star,
  Table2,
  Upload,
} from 'lucide-react';
import type { AppTab, DocumentRecord, UserSettings } from '../types/document';
import { formatBytes } from '../storage/documentDb';

interface HomeViewProps {
  documents: DocumentRecord[];
  vaultCount: number;
  settings: UserSettings;
  onOpenScanner: (initialMode?: string) => void;
  onImportFiles: (files: FileList) => void;
  onOpenDocument: (docId: string) => void;
  onToggleFavorite: (docId: string) => void;
  onNavigateTab: (tab: AppTab, toolId?: string) => void;
}

function formatRelativeDate(ts: number): string {
  const diffMs = Date.now() - ts;
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export const HomeView: React.FC<HomeViewProps> = ({
  documents,
  vaultCount,
  settings,
  onOpenScanner,
  onImportFiles,
  onOpenDocument,
  onToggleFavorite,
  onNavigateTab,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeDocs = documents.filter((d) => !d.trashed && !d.archived);
  const recentDocs = activeDocs.slice(0, 6);
  const totalPages = activeDocs.reduce((sum, d) => sum + d.pages.length, 0);
  const totalBytes = documents.reduce((sum, d) => sum + d.sizeBytes, 0);

  const formattedSize = formatBytes(totalBytes);
  const [sizeMain, sizeUnit] = formattedSize.split(' ');

  const quickTools = [
    { id: 'expenses', label: 'Expenses', desc: 'Tax & CSV', icon: Receipt },
    { id: 'office', label: 'Word/Excel', desc: 'DOCX & XLSX', icon: FileSpreadsheet },
    { id: 'idbook', label: 'ID & Book', desc: '2-side & split', icon: BookOpen },
    { id: 'merge', label: 'Merge PDFs', desc: 'Combine files', icon: Layers },
    { id: 'split', label: 'Split PDF', desc: 'Extract pages', icon: Scissors },
    { id: 'sign', label: 'Signatures', desc: 'Stamp & sign', icon: PenTool },
  ];

  const scanModes = [
    { id: 'Document', label: 'Document', hint: 'Auto edge & shadow cleanup' },
    { id: 'ID Card', label: 'ID Card (2-Side)', hint: 'Front + Back on 1 A4' },
    { id: 'Book Split', label: 'Book Split', hint: '2-page spread auto split' },
    { id: 'QR Code', label: 'QR & Receipt', hint: 'Decode QR or track spend' },
  ];

  return (
    <div className="space-y-6 pb-20 lg:pb-10">
      {/* Luminous Crimson-to-Amber Signature Hero Panel */}
      <section className="nova-ember-hero relative overflow-hidden rounded-[26px] p-5 sm:p-6 lg:p-8 text-white shadow-xl shadow-[#861108]/15">
        {/* Subtle Editorial Curve Line inspired by reference graphic */}
        <svg
          aria-hidden="true"
          viewBox="0 0 800 180"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-x-0 bottom-0 w-full h-32 opacity-25"
        >
          <path
            d="M0 135 L95 110 L175 128 L270 86 L360 94 L465 52 L575 74 L690 36 L800 18 L800 180 L0 180 Z"
            fill="rgba(255,255,255,0.18)"
          />
          <path
            d="M0 135 L95 110 L175 128 L270 86 L360 94 L465 52 L575 74 L690 36 L800 18"
            fill="none"
            stroke="rgba(255,255,255,0.75)"
            strokeWidth="2"
          />
        </svg>

        <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-7 space-y-4">
            <div className="text-xs font-medium text-white/80 tracking-wide">
              Document Capture Studio · {activeDocs.length} active files · {totalPages} pages
            </div>

            <h1 className="font-display text-3xl sm:text-4xl lg:text-[38px] font-semibold leading-[1.1] tracking-[-0.015em] text-white">
              Modern Tools for Crisp Paper Scans
            </h1>

            <p className="text-sm sm:text-[15px] text-white/85 max-w-xl leading-relaxed">
              8-node curved paper dewarping, 3-stage de-blur ink restoration, interactive Live Text OCR, and AES-256 encrypted local vault storage.
            </p>

            {/* Primary White & Translucent Glass Actions matching reference */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => onOpenScanner('Document')}
                className="min-h-[48px] inline-flex items-center gap-2.5 px-6 py-3 rounded-full bg-white hover:bg-zinc-100 active:scale-[0.98] text-[#0B0B0D] text-sm font-semibold shadow-sm transition-all whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                Scan Document
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[48px] inline-flex items-center gap-2 px-5 py-3 rounded-full bg-white/18 hover:bg-white/25 backdrop-blur-md text-white text-sm font-medium border border-white/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                Import Photos / PDF
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,application/pdf"
                multiple
                className="hidden"
                aria-label="Import document images or PDF files from device"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    onImportFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
            </div>
          </div>

          {/* Right Frosted Scan Mode Glass Grid */}
          <div className="lg:col-span-5 grid grid-cols-2 gap-2.5">
            {scanModes.map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => onOpenScanner(mode.id)}
                className="group min-h-[74px] text-left p-3.5 rounded-2xl bg-black/22 hover:bg-black/32 backdrop-blur-md border border-white/15 transition-all cursor-pointer flex flex-col justify-between"
              >
                <div className="flex items-center justify-between text-white">
                  <span className="font-display text-sm font-semibold">{mode.label}</span>
                  <ArrowUpRight className="w-4 h-4 text-white/60 group-hover:text-white transition-colors" />
                </div>
                <div className="text-xs text-white/75 mt-1">{mode.hint}</div>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Bento Summary Tiles (Clean #F5F5F7 / White tactile geometry from reference) */}
      <section aria-label="Workspace storage and quota summary" className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="p-4 rounded-[20px] bg-white dark:bg-[#171414] border border-black/[0.05] dark:border-white/[0.07]">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500 dark:text-zinc-400">
            <span>Active Documents</span>
            <FileText className="w-4 h-4 text-zinc-400" />
          </div>
          <div className="mt-3 font-display text-3xl font-semibold tabular-nums text-[#111114] dark:text-white">
            {activeDocs.length}
            <span className="text-zinc-400 dark:text-zinc-500 text-lg font-medium ml-1.5">
              /{totalPages}p
            </span>
          </div>
          <div className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            Originals preserved losslessly
          </div>
        </div>

        <div className="p-4 rounded-[20px] bg-white dark:bg-[#171414] border border-black/[0.05] dark:border-white/[0.07]">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500 dark:text-zinc-400">
            <span>Local Storage</span>
            <Layers className="w-4 h-4 text-zinc-400" />
          </div>
          <div className="mt-2 font-display text-3xl font-semibold tabular-nums text-[#111114] dark:text-white">
            {sizeMain}
            <span className="text-zinc-400 dark:text-zinc-500 text-lg font-medium ml-1">
              {sizeUnit}
            </span>
          </div>
          <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            IndexedDB offline library
          </div>
        </div>

        <button
          type="button"
          onClick={() => onNavigateTab('documents')}
          className="text-left p-4 rounded-[20px] bg-white dark:bg-[#171414] border border-black/[0.05] dark:border-white/[0.07] hover:border-[#C83E14]/40 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500 dark:text-zinc-400">
            <span>Secure Vault</span>
            <Lock className="w-4 h-4 text-zinc-400" />
          </div>
          <div className="mt-2 font-display text-3xl font-semibold tabular-nums text-[#111114] dark:text-white">
            {vaultCount}
            <span className="text-zinc-400 dark:text-zinc-500 text-lg font-medium ml-1.5">locked</span>
          </div>
          <div className="mt-1 text-xs text-[#C83E14] dark:text-[#F28C38] font-medium">
            {settings.vaultConfigured ? 'AES-256-GCM active' : 'Set up vault PIN'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('profile')}
          className="text-left p-4 rounded-[20px] bg-white dark:bg-[#171414] border border-black/[0.05] dark:border-white/[0.07] hover:border-[#C83E14]/40 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs font-medium text-zinc-500 dark:text-zinc-400">
            <span>Plan & Native Code</span>
            <ChevronRight className="w-4 h-4 text-zinc-400" />
          </div>
          <div className="mt-2 font-display text-xl sm:text-2xl font-semibold text-[#111114] dark:text-white">
            {settings.subscriptionTier === 'premium' ? 'Nova Scan Pro' : 'Standard Free'}
          </div>
          <div className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            Android Kotlin source ready
          </div>
        </button>
      </section>

      {/* Quick PDF Tools Bento Row */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-[#111114] dark:text-white">Quick PDF Tools</h2>
          <button
            type="button"
            onClick={() => onNavigateTab('tools')}
            className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-[#111114] dark:hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            View All
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {quickTools.map((tool) => {
            const Icon = tool.icon;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => onNavigateTab('tools', tool.id)}
                className="group text-left p-3.5 rounded-[18px] bg-white dark:bg-[#171414] border border-black/[0.05] dark:border-white/[0.07] hover:border-[#C83E14]/40 transition-colors cursor-pointer"
              >
                <div className="w-8 h-8 rounded-full bg-[#F4F4F6] dark:bg-[#231F1F] text-[#111114] dark:text-zinc-100 group-hover:bg-[#0B0B0D] group-hover:text-white dark:group-hover:bg-[#E0531E] flex items-center justify-center transition-colors">
                  <Icon className="w-4 h-4" />
                </div>
                <div className="mt-2.5 font-display text-sm font-semibold text-[#111114] dark:text-white truncate">
                  {tool.label}
                </div>
                <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 truncate">
                  {tool.desc}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Recent Scans */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-[#111114] dark:text-white">Recent Documents</h2>
          <button
            type="button"
            onClick={() => onNavigateTab('documents')}
            className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-[#111114] dark:hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            View All
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {recentDocs.length === 0 ? (
          <div className="rounded-[24px] border border-dashed border-zinc-300 dark:border-zinc-700 bg-white dark:bg-[#171414] p-10 text-center space-y-3">
            <FolderOpen className="w-9 h-9 mx-auto text-zinc-400" />
            <h3 className="text-base font-semibold text-[#111114] dark:text-white">No scans yet</h3>
            <p className="text-sm text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
              Capture a paper document with automatic perspective straightening or import images from your device.
            </p>
            <button
              type="button"
              onClick={() => onOpenScanner('Document')}
              className="mt-2 min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#0B0B0D] hover:bg-zinc-800 text-white text-sm font-semibold cursor-pointer"
            >
              <Camera className="w-4 h-4" />
              Start First Scan
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {recentDocs.map((doc) => {
              const cover =
                doc.thumbnailDataUrl || doc.pages[0]?.processedDataUrl || doc.pages[0]?.originalDataUrl;
              return (
                <div
                  key={doc.id}
                  className="group rounded-[22px] border border-black/[0.05] dark:border-white/[0.07] bg-white dark:bg-[#171414] overflow-hidden hover:border-[#C83E14]/35 transition-colors flex flex-col"
                >
                  <button
                    type="button"
                    onClick={() => onOpenDocument(doc.id)}
                    aria-label={`Open ${doc.title}`}
                    className="relative aspect-[16/10] w-full bg-[#F4F4F6] dark:bg-[#0F0D0D] overflow-hidden border-b border-black/[0.04] dark:border-white/[0.05] text-left cursor-pointer"
                  >
                    {cover ? (
                      <img
                        src={cover}
                        alt={`Preview of ${doc.title}`}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover object-top group-hover:scale-[1.02] transition-transform duration-200"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-zinc-400">
                        <FileText className="w-8 h-8" />
                      </div>
                    )}
                  </button>

                  <div className="p-4 flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onOpenDocument(doc.id)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <h3 className="font-display text-sm font-semibold text-[#111114] dark:text-white truncate group-hover:text-[#C83E14] dark:group-hover:text-[#F28C38] transition-colors">
                        {doc.title}
                      </h3>
                      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                        <span>{doc.docType}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {doc.pages.length} {doc.pages.length === 1 ? 'pg' : 'pgs'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                          {doc.intelligence.ocrConfidence ?? 98}% OCR
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{formatBytes(doc.sizeBytes)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatRelativeDate(doc.updatedAt)}</span>
                      </div>
                      {doc.pages[0]?.ocrText && (
                        <div className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-400 line-clamp-1 font-mono">
                          {doc.pages[0].ocrText.split('\n').slice(0, 2).join(' · ')}
                        </div>
                      )}
                      {doc.intelligence.tables.length > 0 && (
                        <div className="mt-1 inline-flex items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400">
                          <Table2 className="w-3.5 h-3.5" />
                          <span>
                            {doc.intelligence.tables.length} structured{' '}
                            {doc.intelligence.tables.length === 1 ? 'table' : 'tables'}
                          </span>
                        </div>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleFavorite(doc.id)}
                      aria-label={doc.favorite ? `Remove ${doc.title} from favorites` : `Star ${doc.title}`}
                      className="min-w-[40px] min-h-[40px] -mr-2 -mt-1 flex items-center justify-center rounded-full text-zinc-400 hover:text-amber-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                    >
                      <Star className={`w-4 h-4 ${doc.favorite ? 'fill-amber-400 text-amber-500' : ''}`} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
