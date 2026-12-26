import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addCategoryToList,
  renameCategoryInList,
  removeCategoryFromList,
} from '../server/db/categoryHelpers.js';

describe('server/db/categoryHelpers', () => {
  it('adds trimmed unique categories without mutating existing array', () => {
    const initial = ['Ação', 'Drama'];
    const added = addCategoryToList(initial, '  Sci-Fi  ');
    assert.deepEqual(added, { categories: ['Ação', 'Drama', 'Sci-Fi'], changed: true });
    assert.deepEqual(initial, ['Ação', 'Drama']);

    assert.equal(addCategoryToList(added.categories, 'Sci-Fi').changed, false);
    assert.equal(addCategoryToList(added.categories, '   ').changed, false);
  });

  it('renames category and cascades update to matching items', () => {
    const items = [
      { id: '1', category: 'Ação' },
      { id: '2', category: 'Drama' },
      { id: '3', category: 'Ação' },
    ];
    const res = renameCategoryInList(['Ação', 'Drama'], 'Ação', ' Ação & Aventura ', items);
    assert.deepEqual(res, { categories: ['Ação & Aventura', 'Drama'], changed: true });
    assert.deepEqual(items.map(i => i.category), ['Ação & Aventura', 'Drama', 'Ação & Aventura']);

    assert.equal(renameCategoryInList(res.categories, 'Inexistente', 'X', items).changed, false);
    assert.equal(renameCategoryInList(res.categories, 'Drama', '   ', items).changed, false);
  });

  it('removes category cleanly and reports changed flag', () => {
    assert.deepEqual(removeCategoryFromList(['A', 'B', 'C'], 'B'), {
      categories: ['A', 'C'],
      changed: true,
    });
    assert.deepEqual(removeCategoryFromList(['A', 'B'], 'Z'), {
      categories: ['A', 'B'],
      changed: false,
    });
  });
});
