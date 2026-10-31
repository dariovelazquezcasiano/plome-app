import initSqlJs, { Database, SqlJsStatic, SqlValue } from 'sql.js';
import {
  PackageDesign,
  PackageDesignInput,
  PackageSummary,
  PieceInput,
  PipeGroup,
  PipePiece,
  PlumbingPackage,
} from '../types';
import { readDatabaseBytes, replaceDatabaseBytes, writeDatabaseBytes } from './localFileStore';

let servicePromise: Promise<PlumbingDb> | null = null;

export class IncompatibleDatabaseError extends Error {
  constructor() {
    super('La base local no es compatible con esta version de Plome-APP');
    this.name = 'IncompatibleDatabaseError';
  }
}

export type DatabaseBackupStats = {
  packageCount: number;
  groupCount: number;
  pieceCount: number;
  designCount: number;
};

export function getPlumbingDb(): Promise<PlumbingDb> {
  servicePromise ??= PlumbingDb.create();
  return servicePromise;
}

export function createFreshPlumbingDb(): Promise<PlumbingDb> {
  servicePromise = PlumbingDb.createFresh();
  return servicePromise;
}

export class PlumbingDb {
  private constructor(
    private readonly SQL: SqlJsStatic,
    private database: Database,
  ) {}

  static async create(): Promise<PlumbingDb> {
    const SQL = await initSqlJs({
      locateFile: (file) => `/${file}`,
    });
    const bytes = await readDatabaseBytes();

    if (!bytes) {
      return PlumbingDb.createFreshWithEngine(SQL);
    }

    let database: Database | null = null;

    try {
      database = new SQL.Database(bytes);
      validateImportedDatabase(database);
    } catch {
      database?.close();
      throw new IncompatibleDatabaseError();
    }

    const service = new PlumbingDb(SQL, database);
    service.migrate();
    await service.persist();
    return service;
  }

  static async createFresh(): Promise<PlumbingDb> {
    const SQL = await initSqlJs({
      locateFile: (file) => `/${file}`,
    });
    return PlumbingDb.createFreshWithEngine(SQL);
  }

  private static async createFreshWithEngine(SQL: SqlJsStatic): Promise<PlumbingDb> {
    const service = new PlumbingDb(SQL, new SQL.Database());

    service.migrate();
    service.seedInitialData();
    await service.persist();

    return service;
  }

  listPackages(): PackageSummary[] {
    return this.query<PackageSummary>(
      `
        SELECT
          p.id,
          p.name,
          p.done AS done,
          p.updated_at AS updatedAt,
          COUNT(DISTINCT g.id) AS groupCount,
          COUNT(pc.id) AS pieceCount
        FROM packages p
        LEFT JOIN pipe_groups g ON g.package_id = p.id
        LEFT JOIN pieces pc ON pc.group_id = g.id
        GROUP BY p.id
        ORDER BY p.updated_at DESC, p.name COLLATE NOCASE ASC
      `,
    );
  }

  getPackage(id: number): PlumbingPackage | null {
    const packages = this.query<Omit<PlumbingPackage, 'groups'>>(
      'SELECT id, name, notes, done AS done, updated_at AS updatedAt FROM packages WHERE id = ?',
      [id],
    );

    const found = packages[0];
    if (!found) return null;

    const groups = this.query<Omit<PipeGroup, 'pieces'>>(
      `
        SELECT
          id,
          package_id AS packageId,
          pipe_size AS pipeSize,
          sort_order AS sortOrder
        FROM pipe_groups
        WHERE package_id = ?
        ORDER BY sort_order ASC, pipe_size ASC
      `,
      [id],
    );

    return {
      ...found,
      design: this.getPackageDesign(id),
      groups: groups.map((group) => ({
        ...group,
        pieces: this.query<PipePiece>(
          `
            SELECT
              id,
              group_id AS groupId,
              name,
              quantity,
              length_inches AS lengthInches,
              cut_done AS cutDone,
              sort_order AS sortOrder
            FROM pieces
            WHERE group_id = ?
            ORDER BY sort_order ASC, id ASC
          `,
          [group.id],
        ),
      })),
    };
  }

  async createPackage(name: string): Promise<number> {
    const now = timestamp();
    this.database.run('INSERT INTO packages (name, notes, created_at, updated_at) VALUES (?, ?, ?, ?)', [
      name.trim(),
      '',
      now,
      now,
    ]);
    const id = Number(this.database.exec('SELECT last_insert_rowid() AS id')[0].values[0][0]);
    await this.persist();
    return id;
  }

  async updatePackage(id: number, name: string): Promise<void> {
    this.database.run('UPDATE packages SET name = ?, updated_at = ? WHERE id = ?', [name.trim(), timestamp(), id]);
    await this.persist();
  }

  async togglePackageDone(packageId: number, done: boolean): Promise<void> {
    this.database.run('UPDATE packages SET done = ? WHERE id = ?', [done ? 1 : 0, packageId]);
    await this.persist();
  }

  async deletePackage(id: number): Promise<void> {
    this.database.run('DELETE FROM packages WHERE id = ?', [id]);
    await this.persist();
  }

  async duplicatePackage(id: number): Promise<number> {
    const source = this.getPackage(id);
    if (!source) throw new Error('Paquete no encontrado');

    const copyId = await this.createPackage(`${source.name} copia`);

    if (source.design) {
      await this.savePackageDesign(copyId, {
        fileName: source.design.fileName,
        fileType: source.design.fileType,
        dataUrl: source.design.dataUrl,
      });
    }

    for (const group of source.groups) {
      const groupId = await this.createGroup(copyId, group.pipeSize);

      for (const piece of group.pieces) {
        await this.createPiece(groupId, {
          name: piece.name,
          quantity: piece.quantity,
          lengthInches: piece.lengthInches,
        });
      }
    }

    return copyId;
  }

  async createGroup(packageId: number, pipeSize: string): Promise<number> {
    const nextOrder = this.nextSortOrder('pipe_groups', 'package_id', packageId);
    this.database.run('INSERT INTO pipe_groups (package_id, pipe_size, sort_order) VALUES (?, ?, ?)', [
      packageId,
      pipeSize.trim(),
      nextOrder,
    ]);
    this.touchPackage(packageId);
    const id = Number(this.database.exec('SELECT last_insert_rowid() AS id')[0].values[0][0]);
    await this.persist();
    return id;
  }

  async updateGroup(groupId: number, pipeSize: string): Promise<void> {
    const group = this.query<{ packageId: number }>('SELECT package_id AS packageId FROM pipe_groups WHERE id = ?', [
      groupId,
    ])[0];
    this.database.run('UPDATE pipe_groups SET pipe_size = ? WHERE id = ?', [pipeSize.trim(), groupId]);
    if (group) this.touchPackage(group.packageId);
    await this.persist();
  }

  async deleteGroup(groupId: number): Promise<void> {
    const group = this.query<{ packageId: number }>('SELECT package_id AS packageId FROM pipe_groups WHERE id = ?', [
      groupId,
    ])[0];
    this.database.run('DELETE FROM pipe_groups WHERE id = ?', [groupId]);
    if (group) this.touchPackage(group.packageId);
    await this.persist();
  }

  async createPiece(groupId: number, input: PieceInput): Promise<number> {
    const group = this.query<{ packageId: number }>('SELECT package_id AS packageId FROM pipe_groups WHERE id = ?', [
      groupId,
    ])[0];
    const nextOrder = this.nextSortOrder('pieces', 'group_id', groupId);
    this.database.run(
      'INSERT INTO pieces (group_id, name, quantity, length_inches, sort_order) VALUES (?, ?, ?, ?, ?)',
      [groupId, input.name.trim(), input.quantity, input.lengthInches.trim(), nextOrder],
    );
    if (group) this.touchPackage(group.packageId);
    const id = Number(this.database.exec('SELECT last_insert_rowid() AS id')[0].values[0][0]);
    await this.persist();
    return id;
  }

  async updatePiece(pieceId: number, input: PieceInput): Promise<void> {
    const piece = this.query<{ packageId: number }>(
      `
        SELECT g.package_id AS packageId
        FROM pieces p
        JOIN pipe_groups g ON g.id = p.group_id
        WHERE p.id = ?
      `,
      [pieceId],
    )[0];

    this.database.run('UPDATE pieces SET name = ?, quantity = ?, length_inches = ? WHERE id = ?', [
      input.name.trim(),
      input.quantity,
      input.lengthInches.trim(),
      pieceId,
    ]);

    if (piece) this.touchPackage(piece.packageId);
    await this.persist();
  }

  async deletePiece(pieceId: number): Promise<void> {
    const piece = this.query<{ packageId: number }>(
      `
        SELECT g.package_id AS packageId
        FROM pieces p
        JOIN pipe_groups g ON g.id = p.group_id
        WHERE p.id = ?
      `,
      [pieceId],
    )[0];
    this.database.run('DELETE FROM pieces WHERE id = ?', [pieceId]);
    if (piece) this.touchPackage(piece.packageId);
    await this.persist();
  }

  async togglePieceCut(pieceId: number, cutDone: boolean): Promise<void> {
    this.database.run('UPDATE pieces SET cut_done = ? WHERE id = ?', [cutDone ? 1 : 0, pieceId]);
    await this.persist();
  }

  async setAllPiecesCut(packageId: number, cutDone: boolean): Promise<void> {
    this.database.run(
      `
        UPDATE pieces
        SET cut_done = ?
        WHERE group_id IN (
          SELECT id FROM pipe_groups WHERE package_id = ?
        )
      `,
      [cutDone ? 1 : 0, packageId],
    );
    await this.persist();
  }

  getPackageDesign(packageId: number): PackageDesign | null {
    return (
      this.query<PackageDesign>(
        `
          SELECT
            id,
            package_id AS packageId,
            file_name AS fileName,
            file_type AS fileType,
            stored_path AS dataUrl,
            created_at AS createdAt
          FROM attachments
          WHERE package_id = ?
          ORDER BY created_at DESC, id DESC
          LIMIT 1
        `,
        [packageId],
      )[0] ?? null
    );
  }

  async savePackageDesign(packageId: number, input: PackageDesignInput): Promise<void> {
    const now = timestamp();
    this.database.run('DELETE FROM attachments WHERE package_id = ?', [packageId]);
    this.database.run(
      'INSERT INTO attachments (package_id, file_name, file_type, stored_path, created_at) VALUES (?, ?, ?, ?, ?)',
      [packageId, input.fileName.trim() || 'diseno.jpg', input.fileType || 'image/jpeg', input.dataUrl, now],
    );
    this.touchPackage(packageId);
    await this.persist();
  }

  async deletePackageDesign(packageId: number): Promise<void> {
    this.database.run('DELETE FROM attachments WHERE package_id = ?', [packageId]);
    this.touchPackage(packageId);
    await this.persist();
  }

  exportPortablePackages(): PlumbingPackage[] {
    return this.listPackages().flatMap((item) => {
      const fullPackage = this.getPackage(item.id);
      return fullPackage ? [fullPackage] : [];
    });
  }

  getBackupStats(): DatabaseBackupStats {
    return getDatabaseStats(this.database);
  }

  async importPortablePackages(packages: PlumbingPackage[]): Promise<DatabaseBackupStats> {
    if (!Array.isArray(packages)) throw new Error('El respaldo no contiene una lista de paquetes');

    const importedDatabase = new this.SQL.Database();
    const importedService = new PlumbingDb(this.SQL, importedDatabase);

    try {
      importedService.migrate();

      for (const item of packages) {
        if (!isPositiveId(item.id) || typeof item.name !== 'string' || !Array.isArray(item.groups)) {
          throw new Error('El respaldo contiene un paquete invalido');
        }
        const updatedAt = typeof item.updatedAt === 'string' ? item.updatedAt : timestamp();
        importedDatabase.run(
          'INSERT INTO packages (id, name, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          [item.id, item.name, typeof item.notes === 'string' ? item.notes : '', updatedAt, updatedAt],
        );
        importedDatabase.run('UPDATE packages SET done = ? WHERE id = ?', [item.done ? 1 : 0, item.id]);

        for (const group of item.groups) {
          if (!isPositiveId(group.id) || group.packageId !== item.id || !Array.isArray(group.pieces)) {
            throw new Error('El respaldo contiene un tubo invalido');
          }
          importedDatabase.run(
            'INSERT INTO pipe_groups (id, package_id, pipe_size, sort_order) VALUES (?, ?, ?, ?)',
            [group.id, item.id, group.pipeSize, group.sortOrder],
          );

          for (const piece of group.pieces) {
            if (!isPositiveId(piece.id) || piece.groupId !== group.id) {
              throw new Error('El respaldo contiene una pieza invalida');
            }
            importedDatabase.run(
              'INSERT INTO pieces (id, group_id, name, quantity, length_inches, cut_done, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
              [piece.id, group.id, piece.name, piece.quantity, piece.lengthInches, piece.cutDone ? 1 : 0, piece.sortOrder],
            );
          }
        }

        if (item.design) {
          if (!item.design.dataUrl.startsWith('data:image/')) {
            throw new Error('Una imagen del respaldo no es valida');
          }
          importedDatabase.run(
            'INSERT INTO attachments (id, package_id, file_name, file_type, stored_path, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            [item.design.id, item.id, item.design.fileName, item.design.fileType, item.design.dataUrl, item.design.createdAt],
          );
        }
      }

      validateImportedDatabase(importedDatabase);
      const stats = getDatabaseStats(importedDatabase);
      await replaceDatabaseBytes(importedDatabase.export());
      this.database.close();
      this.database = importedDatabase;
      return stats;
    } catch (cause) {
      importedDatabase.close();
      throw cause instanceof Error ? cause : new Error('No se pudo importar el respaldo comprimido');
    }
  }

  private migrate(): void {
    this.database.run('PRAGMA foreign_keys = ON');
    this.database.run(`
      CREATE TABLE IF NOT EXISTS packages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS pipe_groups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        package_id INTEGER NOT NULL,
        pipe_size TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (package_id) REFERENCES packages(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS pieces (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 1,
        length_inches TEXT NOT NULL,
        cut_done INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (group_id) REFERENCES pipe_groups(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        package_id INTEGER NOT NULL,
        file_name TEXT NOT NULL,
        file_type TEXT NOT NULL,
        stored_path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (package_id) REFERENCES packages(id) ON DELETE CASCADE
      );
    `);
    this.ensureColumn('packages', 'done', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('pieces', 'cut_done', 'INTEGER NOT NULL DEFAULT 0');
  }

  private seedInitialData(): void {
    const now = timestamp();
    this.database.run('INSERT INTO packages (name, notes, created_at, updated_at) VALUES (?, ?, ?, ?)', [
      'Paquete ejemplo',
      '',
      now,
      now,
    ]);
  }

  private query<T extends Record<string, unknown>>(sql: string, params: SqlValue[] = []): T[] {
    const statement = this.database.prepare(sql);
    const rows: T[] = [];

    try {
      statement.bind(params);

      while (statement.step()) {
        rows.push(statement.getAsObject() as T);
      }

      return rows;
    } finally {
      statement.free();
    }
  }

  private nextSortOrder(table: string, parentColumn: string, parentId: number): number {
    const row = this.query<{ nextOrder: number }>(
      `SELECT COALESCE(MAX(sort_order), 0) + 1 AS nextOrder FROM ${table} WHERE ${parentColumn} = ?`,
      [parentId],
    )[0];
    return row?.nextOrder ?? 1;
  }

  private touchPackage(id: number): void {
    this.database.run('UPDATE packages SET updated_at = ? WHERE id = ?', [timestamp(), id]);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.query<{ name: string }>(`PRAGMA table_info(${table})`);
    if (columns.some((item) => item.name === column)) return;
    this.database.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  private async persist(): Promise<void> {
    await writeDatabaseBytes(this.database.export());
  }
}

function getDatabaseStats(database: Database): DatabaseBackupStats {
  return {
    packageCount: countDatabaseRows(database, 'packages'),
    groupCount: countDatabaseRows(database, 'pipe_groups'),
    pieceCount: countDatabaseRows(database, 'pieces'),
    designCount: countDatabaseRows(database, 'attachments'),
  };
}

function countDatabaseRows(database: Database, table: string): number {
  return Number(database.exec(`SELECT COUNT(*) FROM ${table}`)[0]?.values[0]?.[0] ?? 0);
}

function validateImportedDatabase(database: Database): void {
  const integrity = database.exec('PRAGMA integrity_check')[0]?.values[0]?.[0];
  if (integrity !== 'ok') {
    throw new Error('El respaldo SQLite esta danado');
  }

  const tableRows = database.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values ?? [];
  const tables = new Set(tableRows.map((row) => String(row[0])));
  const requiredSchema: Record<string, string[]> = {
    packages: ['id', 'name', 'notes', 'created_at', 'updated_at'],
    pipe_groups: ['id', 'package_id', 'pipe_size', 'sort_order'],
    pieces: ['id', 'group_id', 'name', 'quantity', 'length_inches', 'sort_order'],
  };

  for (const [table, requiredColumns] of Object.entries(requiredSchema)) {
    if (!tables.has(table)) {
      throw new Error('El archivo no es un respaldo compatible de Plome-APP');
    }

    const columnRows = database.exec(`PRAGMA table_info(${table})`)[0]?.values ?? [];
    const columns = new Set(columnRows.map((row) => String(row[1])));
    if (requiredColumns.some((column) => !columns.has(column))) {
      throw new Error('El archivo no es un respaldo compatible de Plome-APP');
    }
  }

  if (tables.has('attachments')) {
    const attachmentRows = database.exec('PRAGMA table_info(attachments)')[0]?.values ?? [];
    const attachmentColumns = new Set(attachmentRows.map((row) => String(row[1])));
    const requiredAttachmentColumns = ['id', 'package_id', 'file_name', 'file_type', 'stored_path', 'created_at'];
    if (requiredAttachmentColumns.some((column) => !attachmentColumns.has(column))) {
      throw new Error('El archivo no es un respaldo compatible de Plome-APP');
    }
  }
}

function timestamp(): string {
  return new Date().toISOString();
}

function isPositiveId(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) > 0;
}
