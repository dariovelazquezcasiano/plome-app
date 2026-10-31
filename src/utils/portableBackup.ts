import type { PlumbingPackage } from '../types';

const HEADER = 'PLOME-APP-RESPALDO\t1';
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

type TarEntry = { name: string; bytes: Uint8Array };
type ImageRecord = { packageId: number; path: string; fileName: string; fileType: string; createdAt: string };

export async function createPortableBackupArchive(packages: PlumbingPackage[]): Promise<Uint8Array> {
  const lines = [HEADER];
  const entries: TarEntry[] = [];

  for (const item of packages) {
    lines.push(`§PAQUETE§\t${JSON.stringify({ id: item.id, name: item.name, notes: item.notes, done: Boolean(item.done), updatedAt: item.updatedAt })}`);

    for (const group of item.groups) {
      lines.push(`§TUBO§\t${JSON.stringify({ id: group.id, packageId: group.packageId, pipeSize: group.pipeSize, sortOrder: group.sortOrder })}`);
      for (const piece of group.pieces) {
        lines.push(`§PIEZA§\t${JSON.stringify({ ...piece })}`);
      }
    }

    if (item.design) {
      const image = decodeDataUrl(item.design.dataUrl);
      const extension = extensionForImage(image.fileType);
      const path = `imagenes/diseno-${item.id}.${extension}`;
      const imageRecord: ImageRecord = {
        packageId: item.id,
        path,
        fileName: item.design.fileName,
        fileType: image.fileType,
        createdAt: item.design.createdAt,
      };
      lines.push(`§IMAGEN§\t${JSON.stringify(imageRecord)}`);
      entries.push({ name: path, bytes: image.bytes });
    }
  }

  entries.unshift({ name: 'datos.txt', bytes: encoder.encode(`${lines.join('\n')}\n`) });
  return gzip(createTar(entries));
}

export async function readPortableBackupArchive(archive: Uint8Array): Promise<PlumbingPackage[]> {
  if (!archive.length || archive.length > MAX_ARCHIVE_BYTES) {
    throw new Error('El respaldo comprimido esta vacio o supera 100 MB');
  }

  const tar = await gunzip(archive);
  if (tar.length > MAX_ARCHIVE_BYTES) throw new Error('El respaldo descomprimido supera 100 MB');
  const entries = readTar(tar);
  const data = entries.get('datos.txt');
  if (!data) throw new Error('El respaldo no contiene datos.txt');

  const lines = decoder.decode(data).split(/\r?\n/);
  if (lines.shift() !== HEADER) throw new Error('El formato del respaldo no es compatible');

  const packages = new Map<number, PlumbingPackage>();
  const groups = new Map<number, PlumbingPackage['groups'][number]>();
  const pieces: Array<PlumbingPackage['groups'][number]['pieces'][number]> = [];
  const images: ImageRecord[] = [];

  for (const line of lines) {
    if (!line) continue;
    const separator = line.indexOf('\t');
    if (separator < 0) throw new Error('Hay una linea invalida en datos.txt');
    const marker = line.slice(0, separator);
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line.slice(separator + 1)) as Record<string, unknown>;
    } catch {
      throw new Error('No se pudo leer un registro de datos.txt');
    }

    if (marker === '§PAQUETE§') {
      const id = positiveInteger(record.id, 'paquete');
      if (packages.has(id)) throw new Error('El respaldo contiene paquetes duplicados');
      packages.set(id, {
        id,
        name: requiredString(record.name, 'nombre de paquete'),
        notes: typeof record.notes === 'string' ? record.notes : '',
        done: record.done === true || record.done === 1,
        updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
        design: null,
        groups: [],
      });
    } else if (marker === '§TUBO§') {
      const id = positiveInteger(record.id, 'tubo');
      const packageId = positiveInteger(record.packageId, 'paquete del tubo');
      if (groups.has(id)) throw new Error('El respaldo contiene tubos duplicados');
      groups.set(id, {
        id,
        packageId,
        pipeSize: requiredString(record.pipeSize, 'medida del tubo'),
        sortOrder: positiveInteger(record.sortOrder, 'orden del tubo', true),
        pieces: [],
      });
    } else if (marker === '§PIEZA§') {
      pieces.push({
        id: positiveInteger(record.id, 'pieza'),
        groupId: positiveInteger(record.groupId, 'tubo de la pieza'),
        name: requiredString(record.name, 'nombre de pieza'),
        quantity: positiveInteger(record.quantity, 'cantidad'),
        lengthInches: requiredString(record.lengthInches, 'medida de la pieza'),
        cutDone: record.cutDone === true || record.cutDone === 1,
        sortOrder: positiveInteger(record.sortOrder, 'orden de pieza', true),
      });
    } else if (marker === '§IMAGEN§') {
      images.push({
        packageId: positiveInteger(record.packageId, 'paquete de imagen'),
        path: safeArchivePath(record.path),
        fileName: requiredString(record.fileName, 'nombre de imagen'),
        fileType: requiredString(record.fileType, 'tipo de imagen'),
        createdAt: typeof record.createdAt === 'string' ? record.createdAt : '',
      });
    } else {
      throw new Error(`Tipo de registro desconocido: ${marker}`);
    }
  }

  for (const group of groups.values()) {
    const item = packages.get(group.packageId);
    if (!item) throw new Error('Un tubo apunta a un paquete inexistente');
    item.groups.push(group);
  }

  for (const piece of pieces) {
    const group = groups.get(piece.groupId);
    if (!group) throw new Error('Una pieza apunta a un tubo inexistente');
    group.pieces.push(piece);
  }

  for (const image of images) {
    const item = packages.get(image.packageId);
    const bytes = entries.get(image.path);
    if (!item || !bytes) throw new Error('Falta una imagen del respaldo');
    if (!image.fileType.startsWith('image/')) throw new Error('El respaldo contiene una imagen no compatible');
    item.design = {
      id: image.packageId,
      packageId: image.packageId,
      fileName: image.fileName,
      fileType: image.fileType,
      dataUrl: `data:${image.fileType};base64,${encodeBase64(bytes)}`,
      createdAt: image.createdAt,
    };
  }

  return [...packages.values()];
}

function createTar(entries: TarEntry[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    if (name.length > 100) throw new Error('Nombre de archivo demasiado largo en el respaldo');
    const header = new Uint8Array(512);
    header.set(name, 0);
    writeOctal(header, 100, 8, 0o644);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, entry.bytes.length);
    writeOctal(header, 136, 12, Math.floor(Date.now() / 1000));
    header.fill(32, 148, 156);
    header[156] = 48;
    header.set(encoder.encode('ustar\0'), 257);
    header.set(encoder.encode('00'), 263);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.set(encoder.encode(`${checksum.toString(8).padStart(6, '0')}\0 `), 148);
    blocks.push(header, entry.bytes);
    const padding = (512 - (entry.bytes.length % 512)) % 512;
    if (padding) blocks.push(new Uint8Array(padding));
  }

  blocks.push(new Uint8Array(1024));
  return concatenate(blocks);
}

function readTar(bytes: Uint8Array): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>();
  let offset = 0;
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = decoder.decode(header.subarray(0, 100)).split('\0')[0];
    const path = safeArchivePath(name);
    const sizeText = decoder.decode(header.subarray(124, 136)).replace(/\0.*$/, '').trim();
    const size = Number.parseInt(sizeText || '0', 8);
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > bytes.length) {
      throw new Error('El archivo comprimido esta danado');
    }

    offset += 512;
    const type = header[156];
    if (type === 0 || type === 48) {
      if (entries.has(path)) throw new Error('El respaldo contiene rutas duplicadas');
      entries.set(path, bytes.slice(offset, offset + size));
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return entries;
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') throw new Error('Este dispositivo no admite comprimir respaldos');
  const stream = new Blob([toArrayBuffer(bytes)]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('Este dispositivo no admite abrir respaldos comprimidos');
  try {
    const stream = new Blob([toArrayBuffer(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_ARCHIVE_BYTES) {
        await reader.cancel();
        throw new Error('El respaldo descomprimido supera 100 MB');
      }
      chunks.push(value);
    }

    return concatenate(chunks);
  } catch {
    throw new Error('El respaldo comprimido esta danado o no es compatible');
  }
}

function decodeDataUrl(dataUrl: string): { fileType: string; bytes: Uint8Array } {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/.exec(dataUrl);
  if (!match) throw new Error('No se pudo preparar una imagen del respaldo');
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { fileType: match[1], bytes };
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 32_768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function extensionForImage(fileType: string): string {
  const subtype = fileType.split('/')[1]?.toLowerCase();
  if (subtype === 'jpeg') return 'jpg';
  if (subtype === 'png' || subtype === 'webp' || subtype === 'gif') return subtype;
  throw new Error('El respaldo contiene un formato de imagen no compatible');
}

function safeArchivePath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.includes('..') || value.includes('\\')) {
    throw new Error('El respaldo contiene una ruta no segura');
  }
  return value;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`Falta ${label} en el respaldo`);
  return value;
}

function positiveInteger(value: unknown, label: string, allowZero = false): number {
  if (!Number.isInteger(value) || Number(value) < (allowZero ? 0 : 1)) {
    throw new Error(`El respaldo contiene un ${label} invalido`);
  }
  return Number(value);
}

function writeOctal(target: Uint8Array, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, '0');
  if (text.length >= length) throw new Error('Un archivo del respaldo es demasiado grande');
  target.set(encoder.encode(`${text}\0`), offset);
}

function concatenate(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
