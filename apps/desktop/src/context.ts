import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron';

type Asked = Pick<ContextMenuParams, 'isEditable' | 'selectionText'> & {
  editFlags: Pick<ContextMenuParams['editFlags'], 'canCut' | 'canCopy' | 'canPaste'>;
};

/** What a right-click offers where the page has no menu of its own. Nothing: no menu. */
export function contextMenu(p: Asked): MenuItemConstructorOptions[] {
  if (p.isEditable)
    return [
      { role: 'cut', enabled: p.editFlags.canCut },
      { role: 'copy', enabled: p.editFlags.canCopy },
      { role: 'paste', enabled: p.editFlags.canPaste },
      { type: 'separator' },
      { role: 'selectAll' },
    ];
  return p.selectionText.trim() ? [{ role: 'copy' }] : [];
}
