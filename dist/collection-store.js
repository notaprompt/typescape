import { sameScene, storedSourcePrompt, validateScene } from './scene.js';

const DATABASE = 'typescape.collection';
const MIGRATED = 'collection-v1-imported';
const STUDIO_DRAFT = 'studio-draft';
const STUDIO_RECOVERY = 'studio-recovery';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('scenes', { keyPath: 'id' });
      request.result.createObjectStore('metadata');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('Close other Typescape windows and reopen the studio.'));
  });
}

function transact(database, stores, mode, work) {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(stores, mode);
    let result;
    let error;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(error || tx.error || Error('Could not update saved scenes.'));
    const finish = value => { result = value; };
    const abort = failure => { error = failure; tx.abort(); };
    try { work(tx, finish, abort); } catch (failure) { abort(failure); }
  });
}

function sharesSource(stored, scene) {
  return stored?.kind === scene.kind && (scene.kind !== 'image' || stored.image === scene.image);
}

function normalizeStoredScene(scene) {
  try { return validateScene(scene); }
  catch { return undefined; }
}

function matchesScene(record, scene) {
  return sharesSource(record.scene, scene) && sameScene(normalizeStoredScene(record.scene), scene);
}

export function savedVersionConflict(record, expected) {
  if (!record) return 'missing';
  if (!matchesScene(record, expected.scene) || storedSourcePrompt(record.prompt) !== storedSourcePrompt(expected.prompt)) {
    return 'changed';
  }
}

export function excludeSavedCopies(candidates, storedScene) {
  if (!candidates.some(item => sharesSource(storedScene, item.scene))) return candidates;
  // Earlier saves can omit defaults. Validate a shared photo only once per row.
  const comparable = normalizeStoredScene(storedScene);
  return candidates.filter(item => !sameScene(comparable, item.scene));
}

export async function openCollection(legacyRecords = []) {
  const db = await openDatabase();
  db.onversionchange = () => db.close();
  try {
    await transact(db, ['scenes', 'metadata'], 'readwrite', (tx) => {
      const metadata = tx.objectStore('metadata');
      const stored = metadata.get(MIGRATED);
      stored.onsuccess = () => {
        if (stored.result) return;
        const scenes = tx.objectStore('scenes');
        legacyRecords.forEach((record, index) => {
          scenes.put({ ...record, order: -index });
        });
        metadata.put(true, MIGRATED);
      };
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function addMany(items, limit) {
    return transact(db, 'scenes', 'readwrite', (tx, finish, abort) => {
      const scenes = tx.objectStore('scenes');
      let pending = [];
      for (const item of items) {
        if (!pending.some(record => sameScene(record.scene, item.scene))) pending.push(item);
      }
      let total = 0, order = Date.now();
      const cursor = scenes.openCursor();
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (current) {
          total++;
          order = Math.max(order, Number(current.value.order) || 0);
          pending = excludeSavedCopies(pending, current.value.scene);
          current.continue();
          return;
        }
        if (pending.length && total + pending.length > limit) {
          abort(Error('Saved scenes are full. Remove some scenes, then try again.'));
          return;
        }
        const added = pending.map((item, index) => ({ ...item, order: order + pending.length - index }));
        added.forEach(item => scenes.add(item));
        finish(added);
      };
    });
  }

  return {
    readStudioDraft() {
      return transact(db, 'metadata', 'readonly', (tx, finish) => {
        const metadata = tx.objectStore('metadata');
        const recovery = metadata.get(STUDIO_RECOVERY);
        recovery.onsuccess = () => {
          if (recovery.result === false) finish({ enabled: false });
          else {
            const draft = metadata.get(STUDIO_DRAFT);
            draft.onsuccess = () => finish(draft.result);
          }
        };
      });
    },
    writeStudioDraft(draft, changePreference = false) {
      return transact(db, 'metadata', 'readwrite', tx => {
        const metadata = tx.objectStore('metadata');
        if (changePreference) {
          const enabled = draft.enabled !== false;
          metadata.put(enabled, STUDIO_RECOVERY);
          if (enabled) metadata.put(draft, STUDIO_DRAFT);
          else metadata.delete(STUDIO_DRAFT);
          return;
        }
        const current = metadata.get(STUDIO_RECOVERY);
        current.onsuccess = () => {
          if (current.result !== false) metadata.put(draft, STUDIO_DRAFT);
        };
      });
    },
    list() {
      return transact(db, 'scenes', 'readonly', (tx, finish) => {
        const request = tx.objectStore('scenes').getAll();
        request.onsuccess = () => finish(request.result.sort((a, b) => b.order - a.order));
      });
    },
    add(item, limit) {
      return addMany([item], limit);
    },
    addMany,
    update(expected, { scene, prompt }) {
      return transact(db, 'scenes', 'readwrite', (tx, finish) => {
        const scenes = tx.objectStore('scenes');
        const { id } = expected;
        const request = scenes.get(id);
        request.onsuccess = () => {
          const original = request.result;
          const conflict = savedVersionConflict(original, expected);
          if (conflict) {
            finish(conflict);
            return;
          }
          const update = () => {
            scenes.put({ ...original, scene, prompt: storedSourcePrompt(prompt) });
            finish('updated');
          };
          if (sameScene(expected.scene, scene)) {
            update();
            return;
          }
          const cursor = scenes.openCursor();
          cursor.onsuccess = () => {
            const current = cursor.result;
            if (!current) update();
            else if (current.primaryKey !== id && matchesScene(current.value, scene)) finish('duplicate');
            else current.continue();
          };
        };
      });
    },
    remove(expected) {
      return transact(db, 'scenes', 'readwrite', (tx, finish) => {
        const scenes = tx.objectStore('scenes');
        const request = scenes.get(expected.id);
        request.onsuccess = () => {
          const conflict = savedVersionConflict(request.result, expected);
          if (conflict) return finish(conflict);
          scenes.delete(expected.id);
          finish('removed');
        };
      });
    },
  };
}

