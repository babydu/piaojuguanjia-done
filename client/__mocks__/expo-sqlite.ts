/** In-memory expo-sqlite test double used by local-storage regression tests. */

const databases = new Map<string, MockDatabase>();
let failNextOpen = false;
let failNextSchema = false;
let failNextWrite = false;
let failNextInsert = false;

interface MockSearchRow {
  updatedAt: string;
  definitionsHash: string;
  text: string;
}

function escapeRegExpCharacter(character: string): string {
  return /[.*+?^${}()|[\]\\]/.test(character) ? `\\${character}` : character;
}

/** 复刻 SQLite 的 LIKE 语义：% 通配、_ 单字符、\ 转义，ASCII 大小写不敏感。 */
function matchesLike(text: string, pattern: string): boolean {
  let expression = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '\\' && index + 1 < pattern.length) {
      index += 1;
      expression += escapeRegExpCharacter(pattern[index]);
      continue;
    }
    if (character === '%') {
      expression += '.*';
      continue;
    }
    if (character === '_') {
      expression += '.';
      continue;
    }
    expression += escapeRegExpCharacter(character);
  }
  return new RegExp(`^${expression}$`, 'is').test(text);
}

class MockDatabase {
  readonly rows = new Map<string, { position: number; payload: string }>();
  readonly meta = new Map<string, string>();
  readonly searchRows = new Map<string, MockSearchRow>();
  userVersion = 0;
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
    if (source.startsWith('PRAGMA user_version')) {
      const value = Number(source.split('=')[1]);
      this.userVersion = Number.isFinite(value) ? value : 0;
      return;
    }
    if (source === 'DROP TABLE IF EXISTS ticket_index') {
      this.rows.clear();
      return;
    }
    if (source === 'DROP TABLE IF EXISTS ticket_search') {
      this.searchRows.clear();
      return;
    }
    if (source === 'DROP TABLE IF EXISTS index_meta') {
      this.meta.clear();
      return;
    }
    if (source === 'DELETE FROM ticket_index') {
      this.rows.clear();
      return;
    }
    if (source === 'DELETE FROM ticket_index WHERE id = ?') {
      this.rows.delete(String(parameters[0]));
      return;
    }
    if (source === 'DELETE FROM ticket_search') {
      this.searchRows.clear();
      return;
    }
    if (source === 'DELETE FROM ticket_search WHERE id = ?') {
      this.searchRows.delete(String(parameters[0]));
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
    if (source.startsWith('INSERT INTO ticket_search')) {
      const [id, updatedAt, definitionsHash, text] = parameters;
      this.searchRows.set(String(id), {
        updatedAt: String(updatedAt),
        definitionsHash: String(definitionsHash),
        text: String(text),
      });
      return;
    }
    if (source.startsWith('INSERT INTO index_meta')) {
      this.meta.set(String(parameters[0]), String(parameters[1]));
      return;
    }
    throw new Error(`Unexpected SQL: ${source}`);
  }

  async getAllAsync<T>(source: string, parameters: (string | number)[] = []): Promise<T[]> {
    if (this.closed) throw new Error('database is closed');
    if (source.startsWith('PRAGMA user_version')) {
      return [{ user_version: this.userVersion } as T];
    }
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
    if (source.startsWith('SELECT id FROM ticket_search')) {
      const pattern = String(parameters[0] ?? '%');
      return [...this.searchRows.entries()]
        .filter(([, row]) => matchesLike(row.text, pattern))
        .map(([id]) => ({ id }) as T);
    }
    if (source.startsWith('SELECT id, updated_at, definitions_hash FROM ticket_search')) {
      return [...this.searchRows.entries()].map(([id, row]) => ({
        id,
        updated_at: row.updatedAt,
        definitions_hash: row.definitionsHash,
      }) as T);
    }
    if (source.startsWith('SELECT id, text FROM ticket_search')) {
      const ids = new Set(parameters.map(parameter => String(parameter)));
      return [...this.searchRows.entries()]
        .filter(([id]) => ids.has(id))
        .map(([id, row]) => ({ id, text: row.text }) as T);
    }
    throw new Error(`Unexpected SQL: ${source}`);
  }

  async withExclusiveTransactionAsync(task: (database: MockDatabase) => Promise<void>): Promise<void> {
    const rows = new Map(this.rows);
    const meta = new Map(this.meta);
    const searchRows = new Map(this.searchRows);
    try {
      await task(this);
    } catch (error) {
      this.rows.clear();
      for (const [key, value] of rows) this.rows.set(key, value);
      this.meta.clear();
      for (const [key, value] of meta) this.meta.set(key, value);
      this.searchRows.clear();
      for (const [key, value] of searchRows) this.searchRows.set(key, value);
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
      for (const [key, value] of database.searchRows) reopened.searchRows.set(key, value);
      reopened.userVersion = database.userVersion;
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
