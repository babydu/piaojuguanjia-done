/** In-memory expo-sqlite test double used by local-storage regression tests. */

const databases = new Map<string, MockDatabase>();
let failNextOpen = false;
let failNextSchema = false;
let failNextWrite = false;
let failNextInsert = false;

class MockDatabase {
  readonly rows = new Map<string, { position: number; payload: string }>();
  readonly meta = new Map<string, string>();
  closed = false;

  async execAsync(): Promise<void> {
    if (failNextSchema) {
      failNextSchema = false;
      throw new Error('simulated SQLite schema failure');
    }
  }

  async runAsync(source: string, parameters: (string | number)[] = []): Promise<void> {
    if (this.closed) throw new Error('database is closed');
    if (failNextWrite) {
      failNextWrite = false;
      throw new Error('simulated SQLite write failure');
    }
    if (source === 'DELETE FROM ticket_index') {
      this.rows.clear();
      return;
    }
    if (source === 'DELETE FROM ticket_index WHERE id = ?') {
      this.rows.delete(String(parameters[0]));
      return;
    }
    if (source.startsWith('INSERT INTO ticket_index') && failNextInsert) {
      failNextInsert = false;
      throw new Error('simulated SQLite insert failure');
    }
    if (source.startsWith('INSERT INTO ticket_index')) {
      for (let index = 0; index < parameters.length; index += 3) {
        const [id, position, payload] = parameters.slice(index, index + 3);
        this.rows.set(String(id), { position: Number(position), payload: String(payload) });
      }
      return;
    }
    if (source.startsWith('INSERT INTO index_meta')) {
      this.meta.set(String(parameters[0]), String(parameters[1]));
      return;
    }
    throw new Error(`Unexpected SQL: ${source}`);
  }

  async getAllAsync<T>(source: string): Promise<T[]> {
    if (this.closed) throw new Error('database is closed');
    if (source.startsWith('SELECT id, position, payload')) {
      return [...this.rows.entries()].map(([id, row]) => ({ id, ...row }) as T);
    }
    if (source.startsWith('SELECT payload')) {
      return [...this.rows.values()]
        .sort((left, right) => left.position - right.position)
        .map(row => ({ payload: row.payload }) as T);
    }
    if (source.startsWith('SELECT key, value')) {
      return [...this.meta.entries()].map(([key, value]) => ({ key, value }) as T);
    }
    throw new Error(`Unexpected SQL: ${source}`);
  }

  async withExclusiveTransactionAsync(task: (database: MockDatabase) => Promise<void>): Promise<void> {
    const rows = new Map(this.rows);
    const meta = new Map(this.meta);
    try {
      await task(this);
    } catch (error) {
      this.rows.clear();
      for (const [key, value] of rows) this.rows.set(key, value);
      this.meta.clear();
      for (const [key, value] of meta) this.meta.set(key, value);
      throw error;
    }
  }

  async closeAsync(): Promise<void> {
    this.closed = true;
  }
}

export const openDatabaseAsync = jest.fn(async (
  databaseName: string,
  _options?: unknown,
  directory = 'file:///default-sqlite/',
) => {
  if (failNextOpen) {
    failNextOpen = false;
    throw new Error('simulated SQLite open failure');
  }
  const databasePath = `${directory.replace(/\/+$/, '')}/${databaseName.replace(/^\/+/, '')}`;
  let database = databases.get(databasePath);
  if (!database || database.closed) {
    const reopened = new MockDatabase();
    if (database) {
      for (const [key, value] of database.rows) reopened.rows.set(key, value);
      for (const [key, value] of database.meta) reopened.meta.set(key, value);
    }
    database = reopened;
    databases.set(databasePath, database);
  }
  return database;
});

export const mockSqliteControls = {
  reset(): void {
    databases.clear();
    failNextOpen = false;
    failNextSchema = false;
    failNextWrite = false;
    failNextInsert = false;
    openDatabaseAsync.mockClear();
  },
  failNextOpen(): void {
    failNextOpen = true;
  },
  failNextSchema(): void {
    failNextSchema = true;
  },
  failNextWrite(): void {
    failNextWrite = true;
  },
  failNextInsert(): void {
    failNextInsert = true;
  },
  openPaths(): string[] {
    return [...databases.keys()];
  },
};
