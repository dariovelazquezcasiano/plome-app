const DB_NAME = 'app-plomeria-local';
const STORE_NAME = 'sqlite-files';
const KEY = 'main.sqlite';

export async function readDatabaseBytes(): Promise<Uint8Array | null> {
  const database = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(KEY);

    request.onsuccess = () => {
      const result = request.result as ArrayBuffer | undefined;
      resolve(result ? new Uint8Array(result) : null);
    };

    request.onerror = () => reject(request.error);
  });
}

export async function writeDatabaseBytes(bytes: Uint8Array): Promise<void> {
  const database = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.put(bytes.buffer.slice(0), KEY);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function replaceDatabaseBytes(bytes: Uint8Array): Promise<void> {
  await writeDatabaseBytes(bytes);
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);

    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
