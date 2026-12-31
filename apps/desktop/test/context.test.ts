import { expect, it } from 'vitest';
import { contextMenu } from '../src/context.js';

const all = { canCut: true, canCopy: true, canPaste: true };
const roles = (p: Parameters<typeof contextMenu>[0]) =>
  contextMenu(p).flatMap((i) => (i.role ? [`${i.role}${i.enabled === false ? ' off' : ''}`] : []));

it('offers to copy what is selected, and nothing where nothing is', () => {
  expect(roles({ isEditable: false, selectionText: 'words', editFlags: all })).toEqual(['copy']);
  expect(roles({ isEditable: false, selectionText: ' \n', editFlags: all })).toEqual([]);
});

it('offers in a field what can be done there', () => {
  expect(
    roles({
      isEditable: true,
      selectionText: '',
      editFlags: { canCut: false, canCopy: false, canPaste: true },
    }),
  ).toEqual(['cut off', 'copy off', 'paste', 'selectAll']);
});
