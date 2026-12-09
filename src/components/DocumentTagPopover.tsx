import React, { useState } from 'react';
import { Check, Plus, Trash2, X } from 'lucide-react';
import {
  TAG_COLOR_PALETTE,
  type ColorTagDefinition,
  type DocumentRecord,
  type TagColorKey,
} from '../types/document';
import { documentHasColorTag } from '../storage/libraryFilters';

interface DocumentTagPopoverProps {
  doc: DocumentRecord;
  customTags: ColorTagDefinition[];
  onToggleTag: (tag: ColorTagDefinition) => void;
  onCreateTag: (label: string, color: TagColorKey, assignToDoc: boolean) => void;
  onRecolorTag: (tagId: string, color: TagColorKey) => void;
  onDeleteTag: (tagId: string) => void;
  onClose: () => void;
}

const COLOR_KEYS = Object.keys(TAG_COLOR_PALETTE) as TagColorKey[];

export const DocumentTagPopover: React.FC<DocumentTagPopoverProps> = ({
  doc,
  customTags,
  onToggleTag,
  onCreateTag,
  onRecolorTag,
  onDeleteTag,
  onClose,
}) => {
  const [newLabel, setNewLabel] = useState('');
  const [newColor, setNewColor] = useState<TagColorKey>('crimson');
  const [recolorTagId, setRecolorTagId] = useState<string | null>(null);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newLabel.trim();
    if (!clean) return;
    onCreateTag(clean, newColor, true);
    setNewLabel('');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Manage color tags for ${doc.title}`}
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-3xl border border-black/[0.08] dark:border-white/[0.1] bg-white dark:bg-[#171414] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold text-neutral-950 dark:text-white truncate">
              Color Tags
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">{doc.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close tag manager"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[65vh] overflow-y-auto">
          <div className="space-y-1.5">
            {customTags.length === 0 ? (
              <p className="text-xs text-neutral-500 dark:text-neutral-400 py-2">
                No custom tags yet. Create your first color tag below.
              </p>
            ) : (
              customTags.map((tag) => {
                const active = documentHasColorTag(doc, tag);
                const swatch = TAG_COLOR_PALETTE[tag.color] ?? TAG_COLOR_PALETTE.slate;
                const isRecoloring = recolorTagId === tag.id;
                return (
                  <div
                    key={tag.id}
                    className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-neutral-50/70 dark:bg-white/[0.03] px-3 py-2 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        data-testid={`card-tag-toggle-${tag.id}`}
                        onClick={() => onToggleTag(tag)}
                        className="flex-1 min-h-[34px] flex items-center gap-2.5 text-left cursor-pointer"
                      >
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            active
                              ? 'bg-[#0B0B0D] dark:bg-[#E0531E] border-transparent text-white'
                              : 'border-neutral-300 dark:border-neutral-600 bg-white dark:bg-transparent'
                          }`}
                        >
                          {active && <Check className="w-3 h-3" />}
                        </span>
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: swatch.dotHex }}
                        />
                        <span className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                          {tag.label}
                        </span>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setRecolorTagId(isRecoloring ? null : tag.id)}
                          title="Change tag color"
                          aria-label={`Change color for ${tag.label}`}
                          className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
                        >
                          <span
                            className="w-3 h-3 rounded-full ring-2 ring-black/10 dark:ring-white/20"
                            style={{ backgroundColor: swatch.dotHex }}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteTag(tag.id)}
                          title="Delete tag from library"
                          aria-label={`Delete tag ${tag.label}`}
                          className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-md text-neutral-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {isRecoloring && (
                      <div className="flex items-center gap-1.5 pt-1 border-t border-black/[0.05] dark:border-white/[0.06]">
                        {COLOR_KEYS.map((ck) => (
                          <button
                            key={ck}
                            type="button"
                            onClick={() => {
                              onRecolorTag(tag.id, ck);
                              setRecolorTagId(null);
                            }}
                            aria-label={`Set ${tag.label} to ${TAG_COLOR_PALETTE[ck].label}`}
                            className={`w-6 h-6 rounded-full flex items-center justify-center cursor-pointer transition-transform ${
                              tag.color === ck ? 'ring-2 ring-offset-2 ring-neutral-900 dark:ring-white scale-105' : ''
                            }`}
                            style={{ backgroundColor: TAG_COLOR_PALETTE[ck].dotHex }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Create New Color Tag */}
          <form
            onSubmit={handleCreate}
            className="pt-3 border-t border-black/[0.06] dark:border-white/[0.08] space-y-2.5"
          >
            <div className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
              Create &amp; Apply New Tag
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="e.g. Client Ready"
                aria-label="New color tag name"
                maxLength={28}
                className="flex-1 h-9 px-3 rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-[#100E0E] text-xs text-neutral-950 dark:text-neutral-100"
              />
              <button
                type="submit"
                disabled={!newLabel.trim()}
                className="h-9 px-3.5 rounded-xl bg-[#0B0B0D] dark:bg-[#E0531E] disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            <div className="flex items-center gap-2">
              {COLOR_KEYS.map((ck) => (
                <button
                  key={ck}
                  type="button"
                  onClick={() => setNewColor(ck)}
                  aria-label={`Select color ${TAG_COLOR_PALETTE[ck].label}`}
                  className={`w-6 h-6 rounded-full cursor-pointer transition-transform ${
                    newColor === ck
                      ? 'ring-2 ring-offset-2 ring-neutral-900 dark:ring-white dark:ring-offset-[#171414] scale-110'
                      : 'opacity-80 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: TAG_COLOR_PALETTE[ck].dotHex }}
                />
              ))}
            </div>
          </form>
        </div>

        <div className="px-5 py-3 border-t border-black/[0.06] dark:border-white/[0.08] bg-neutral-50 dark:bg-black/20 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] px-4 py-1.5 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] text-white text-xs font-semibold cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
