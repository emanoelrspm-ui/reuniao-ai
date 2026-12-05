const DB_NAME = 'meeting_ai_db';
const DB_VERSION = 2;

export type StoreName =
  | 'meetings'
  | 'participants'
  | 'recordingFiles'
  | 'transcriptSegments'
  | 'meetingMinutes'
  | 'actionItems'
  | 'calendarEvents'
  | 'providerSettings'
  | 'retainedAudioBlobs';

export const ALL_STORES: StoreName[] = [
  'meetings',
  'participants',
  'recordingFiles',
  'transcriptSegments',
  'meetingMinutes',
  'actionItems',
  'calendarEvents',
  'providerSettings',
  'retainedAudioBlobs',
];

let dbPromise: Promise<IDBDatabase> | null = null;

export function isIndexedDbAvailable(): boolean {
  return typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB !== null;
}

export function openDatabase(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(
      new Error('IndexedDB não está disponível neste navegador ou modo de navegação.')
    );
  }

  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains('meetings')) {
        const store = db.createObjectStore('meetings', { keyPath: 'id' });
        store.createIndex('by_scheduledAt', 'scheduledAt', { unique: false });
        store.createIndex('by_status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains('participants')) {
        const store = db.createObjectStore('participants', { keyPath: 'id' });
        store.createIndex('by_meetingId', 'meetingId', { unique: false });
      }

      if (!db.objectStoreNames.contains('recordingFiles')) {
        const store = db.createObjectStore('recordingFiles', { keyPath: 'id' });
        store.createIndex('by_meetingId', 'meetingId', { unique: false });
      }

      if (!db.objectStoreNames.contains('transcriptSegments')) {
        const store = db.createObjectStore('transcriptSegments', { keyPath: 'id' });
        store.createIndex('by_meetingId', 'meetingId', { unique: false });
      }

      if (!db.objectStoreNames.contains('meetingMinutes')) {
        const store = db.createObjectStore('meetingMinutes', { keyPath: 'id' });
        store.createIndex('by_meetingId', 'meetingId', { unique: true });
      }

      if (!db.objectStoreNames.contains('actionItems')) {
        const store = db.createObjectStore('actionItems', { keyPath: 'id' });
        store.createIndex('by_meetingId', 'meetingId', { unique: false });
        store.createIndex('by_status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains('calendarEvents')) {
        const store = db.createObjectStore('calendarEvents', { keyPath: 'id' });
        store.createIndex('by_meetingId', 'meetingId', { unique: false });
        store.createIndex('by_startsAt', 'startsAt', { unique: false });
      }

      if (!db.objectStoreNames.contains('providerSettings')) {
        db.createObjectStore('providerSettings', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('retainedAudioBlobs')) {
        const store = db.createObjectStore('retainedAudioBlobs', { keyPath: 'id' });
        store.createIndex('by_meetingId', 'meetingId', { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(
        new Error(
          request.error?.message || 'Não foi possível abrir o banco de dados local (IndexedDB).'
        )
      );
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('O banco de dados local está bloqueado por outra aba aberta.'));
    };
  });

  return dbPromise;
}

export async function getAllFromStore<T>(storeName: StoreName): Promise<T[]> {
  const db = await openDatabase();
  return new Promise<T[]>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () =>
      reject(new Error(req.error?.message || `Erro ao ler registros de ${storeName}.`));
  });
}

export async function getByIdFromStore<T>(
  storeName: StoreName,
  id: string
): Promise<T | undefined> {
  const db = await openDatabase();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(id);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () =>
      reject(new Error(req.error?.message || `Erro ao buscar registro em ${storeName}.`));
  });
}

export async function putInStore<T>(storeName: StoreName, value: T): Promise<T> {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(value);
    tx.oncomplete = () => resolve(value);
    tx.onerror = () =>
      reject(new Error(tx.error?.message || `Erro ao salvar registro em ${storeName}.`));
  });
}

export async function putManyInStore<T>(storeName: StoreName, values: T[]): Promise<void> {
  if (values.length === 0) return;
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const value of values) {
      store.put(value);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(new Error(tx.error?.message || `Erro ao salvar lote em ${storeName}.`));
  });
}

export async function deleteFromStore(storeName: StoreName, id: string): Promise<void> {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(new Error(tx.error?.message || `Erro ao remover registro de ${storeName}.`));
  });
}

export async function deleteByMeetingIdCascade(meetingId: string): Promise<void> {
  const db = await openDatabase();
  const stores: StoreName[] = [
    'meetings',
    'participants',
    'recordingFiles',
    'transcriptSegments',
    'meetingMinutes',
    'actionItems',
    'calendarEvents',
    'retainedAudioBlobs',
  ];

  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore('meetings').delete(meetingId);

    const childStores: StoreName[] = [
      'participants',
      'recordingFiles',
      'transcriptSegments',
      'meetingMinutes',
      'actionItems',
      'calendarEvents',
      'retainedAudioBlobs',
    ];

    for (const name of childStores) {
      const store = tx.objectStore(name);
      const index = store.index('by_meetingId');
      const cursorReq = index.openCursor(IDBKeyRange.only(meetingId));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(new Error(tx.error?.message || 'Erro ao excluir reunião e registros vinculados.'));
  });
}

export async function clearAllStores(): Promise<void> {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(ALL_STORES, 'readwrite');
    for (const name of ALL_STORES) {
      tx.objectStore(name).clear();
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(new Error(tx.error?.message || 'Erro ao limpar o banco de dados local.'));
  });
}
