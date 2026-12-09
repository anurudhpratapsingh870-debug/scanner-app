import React, { useState } from 'react';
import { Check, Minus, Plus, Tag, X } from 'lucide-react';
import {
  TAG_COLOR_PALETTE,
  type ColorTagDefinition,
  type DocumentRecord,
  type TagColorKey,
} from '../types/document';
import { documentHasColorTag } from '../storage/libraryFilters';

interface BulkTagManagerModalProps {
  selectedDocuments: DocumentRecord[];
  customTags: ColorTagDefinition[];
  onCreateTag: (label: string, color: TagColorKey) => ColorTagDefinition;
  onApplyBulkTags: (addTagIds: string[], removeTagIds: string[]) => void;
  onClose: () => void;
}

const COLOR_KEYS = Object.keys(TAG_COLOR_PALETTE) as TagColorKey[];

type TriState = 'keep' | 'add' | 'remove';

export const BulkTagManagerModal: React.FC<BulkTagManagerModalProps> = ({
  selectedDocuments,
  customTags,
  onCreateTag,
  onApplyBulkTags,
  onClose,
}) => {
  const [decisions, setDecisions] = useState<Record<string, TriState>>({});
  const [newLabel, setNewLabel] = useState('');
  const [newColor, setNewColor] = useState<TagColorKey>('crimson');

  const getTagPresence = (tag: ColorTagDefinition): 'all' | 'some' | 'none' => {
    let hits = 0;
    for (const doc of selectedDocuments) {
      if (documentHasColorTag(doc, tag)) hits++;
    }
    if (hits === 0) return 'none';
    if (hits === selectedDocuments.length) return 'all';
    return 'some';
  };

  const cycleTag = (tag: ColorTagDefinition) => {
    const presence = getTagPresence(tag);
    setDecisions((prev) => {
      const current = prev[tag.id] ?? 'keep';
      let next: TriState;
      if (current === 'keep') {
        next = presence === 'all' ? 'remove' : 'add';
      } else if (current === 'add') {
        next = presence === 'none' ? 'keep' : 'remove';
      } else {
        next = 'keep';
      }
      return { ...prev, [tag.id]: next };
    });
  };

  const handleCreateAndStage = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newLabel.trim();
    if (!clean) return;
    const created = onCreateTag(clean, newColor);
    setDecisions((prev) => ({ ...prev, [created.id]: 'add' }));
    setNewLabel('');
  };

  const addTagIds = Object.entries(decisions)
    .filter(([, state]) => state === 'add')
    .map(([id]) => id);
  const removeTagIds = Object.entries(decisions)
    .filter(([, state]) => state === 'remove')
    .map(([id]) => id);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Bulk Manage Color Tags"
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl border border-black/[0.08] dark:border-white/[0.1] bg-white dark:bg-[#171414] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Tag className="w-4 h-4 text-[#C83E14] dark:text-[#F49342] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-sm font-semibold text-neutral-950 dark:text-white">
                Bulk Manage Color Tags
              </h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Applying to {selectedDocuments.length}{' '}
                {selectedDocuments.length === 1 ? 'document' : 'documents'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close bulk tag manager"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[65vh] overflow-y-auto">
          <div className="space-y-1.5">
            {customTags.map((tag) => {
              const presence = getTagPresence(tag);
              const decision = decisions[tag.id] ?? 'keep';
              const swatch = TAG_COLOR_PALETTE[tag.color] ?? TAG_COLOR_PALETTE.slate;

              const visualState: 'checked' | 'indeterminate' | 'unchecked' =
                decision === 'add'
                  ? 'checked'
                  : decision === 'remove'
                  ? 'unchecked'
                  : presence === 'all'
                  ? 'checked'
                  : presence === 'some'
                  ? 'indeterminate'
                  : 'unchecked';

              const statusText =
                decision === 'add'
                  ? 'Will add to all'
                  : decision === 'remove'
                  ? 'Will remove from all'
                  : presence === 'all'
                  ? 'On all selected'
                  : presence === 'some'
                  ? 'On some selected'
                  : 'Not applied';

              return (
                <button
                  key={tag.id}
                  type="button"
                  data-testid={`bulk-tag-row-${tag.id}`}
                  onClick={() => cycleTag(tag)}
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-neutral-50/70 dark:bg-white/[0.03] hover:border-black/15 dark:hover:border-white/20 flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        visualState === 'checked'
                          ? 'bg-[#0B0B0D] dark:bg-[#E0531E] border-transparent text-white'
                          : visualState === 'indeterminate'
                          ? 'bg-neutral-300 dark:bg-neutral-600 border-transparent text-neutral-900 dark:text-white'
                          : 'border-neutral-300 dark:border-neutral-600 bg-white dark:bg-transparent'
                      }`}
                    >
                      {visualState === 'checked' && <Check className="w-3 h-3" />}
                      {visualState === 'indeterminate' && <Minus className="w-3 h-3" />}
                    </span>
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: swatch.dotHex }}
                    />
                    <span className="text-xs font-medium text-neutral-900 dark:text-neutral-100 truncate">
                      {tag.label}
                    </span>
                  </div>
                  <span
                    className={`text-[11px] font-medium whitespace-nowrap ${
                      decision === 'add'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : decision === 'remove'
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-neutral-500 dark:text-neutral-400'
                    }`}
                  >
                    {statusText}
                  </span>
                </button>
              );
            })}
          </div>

          <form
            onSubmit={handleCreateAndStage}
            className="pt-3 border-t border-black/[0.06] dark:border-white/[0.08] space-y-2.5"
          >
            <div className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
              Create New Tag &amp; Stage for Selected
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="New color tag label"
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

        <div className="px-5 py-3.5 border-t border-black/[0.06] dark:border-white/[0.08] bg-neutral-50 dark:bg-black/20 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] px-4 py-1.5 rounded-full text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-white/[0.08] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="bulk-tag-apply-btn"
            disabled={addTagIds.length === 0 && removeTagIds.length === 0}
            onClick={() => onApplyBulkTags(addTagIds, removeTagIds)}
            className="min-h-[38px] px-5 py-1.5 rounded-full bg-[#0B0B0D] dark:bg-[#E0531E] hover:bg-neutral-800 dark:hover:bg-[#C83E14] disabled:opacity-45 text-white text-xs font-semibold cursor-pointer"
          >
            Apply Changes
          </button>
        </div>
      </div>
    </div>
  );
};
