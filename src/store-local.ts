import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { freeName, type Steps } from "./config.ts";
import { type Embeddings, entryOf, profiles, saveAccount } from "./credentials.ts";
import { checkEmbeddings, embed, nearness, piecesOf } from "./embeddings.ts";
import { MemoryError, patiently, UNCHANGED } from "./errors.ts";
import { adapterDirectory } from "./files.ts";
import type { Account, Hit, Item, ItemPage, Origin, SemanticHits, Vault } from "./knowz-api.ts";
import type { Ability, BeginOptions, MemoryStore, OpenOptions, SignIn } from "./store.ts";

export { checkEmbeddings };

/** How long a call waits while another program writes to the file. */
const BUSY_MS = 5_000;
/** The same for the end of a deletion, where another program can read for long. The caller tries again, and others can work in between. */
const OVERWRITE_MS = 500;
/** An agent waits for the answer, so a search goes on without the model server after this time. */
const MODEL_MS = 8_000;
/** Nobody waits for the vectors of older notes, and a model can be slow. */
const BACKGROUND_MS = 60_000;
const NOTES_AT_ONCE = 16;
/** Enough for a long question. Each word is one look into the index. */
const MAX_WORDS = 64;

const FORMAT = 1;
/**
 * `n` grows with each note, so it is also the order in which they came. The index `words` has no text of its own,
 * and with "secure-delete" it drops the words of a deleted note at once and not at some later time.
 */
const TABLES = `
  BEGIN;
  CREATE TABLE vaults (id TEXT PRIMARY KEY COLLATE NOCASE, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL) STRICT;
  CREATE TABLE notes (
    n INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE COLLATE NOCASE,
    vault TEXT NOT NULL COLLATE NOCASE REFERENCES vaults (id),
    origin TEXT UNIQUE,
    updated_at TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL
  ) STRICT;
  CREATE INDEX notes_of_vault ON notes (vault);
  CREATE TABLE vectors (
    note INTEGER NOT NULL REFERENCES notes (n) ON DELETE CASCADE,
    piece INTEGER NOT NULL,
    model TEXT NOT NULL,
    vector BLOB NOT NULL,
    UNIQUE (note, piece)
  ) STRICT;
  CREATE VIRTUAL TABLE words USING fts5 (title, content, content = 'notes', content_rowid = 'n', tokenize = 'porter unicode61 remove_diacritics 2');
  INSERT INTO words (words, rank) VALUES ('secure-delete', 1);
  CREATE TRIGGER note_added AFTER INSERT ON notes BEGIN
    INSERT INTO words (rowid, title, content) VALUES (new.n, new.title, new.content);
  END;
  CREATE TRIGGER note_deleted AFTER DELETE ON notes BEGIN
    INSERT INTO words (words, rowid, title, content) VALUES ('delete', old.n, old.title, old.content);
  END;
  CREATE TRIGGER note_changed AFTER UPDATE OF title, content ON notes WHEN old.title <> new.title OR old.content <> new.content BEGIN
    INSERT INTO words (words, rowid, title, content) VALUES ('delete', old.n, old.title, old.content);
    INSERT INTO words (rowid, title, content) VALUES (new.n, new.title, new.content);
    DELETE FROM vectors WHERE note = new.n;
  END;
  PRAGMA user_version = ${FORMAT};
  COMMIT;
`;

/** Memories in a file on this computer, without an account. */
export function open(profile: string, { timeoutMs }: OpenOptions): MemoryStore {
  return new LocalStore(localFile(profile), () => entryOf(profile).embeddings, timeoutMs);
}

/** Makes an account at once, because nobody has to approve it. A file that stayed from an earlier account is used again. */
export async function begin({ embeddings }: BeginOptions): Promise<SignIn> {
  const profile = freeName("local", profiles().map(({ name }) => name));
  const file = localFile(profile);
  if (existsSync(file)) await new LocalStore(file).account();
  else create(file);
  await saveAccount(profile, { route: "local", ...(embeddings && { embeddings }) });
  return { page: "", code: "", done: Promise.resolve(profile), cancel: () => undefined };
}

/** The file with the memories of an account. */
export function localFile(profile: string): string {
  return join(adapterDirectory(), "local", `${profile}.db`);
}

export class LocalStore implements MemoryStore {
  readonly route = "local";
  readonly #file: string;
  /** Asked for each search, because the person can change it while the program runs. */
  readonly #embeddings: () => Embeddings | undefined;
  readonly #modelMs: number;
  readonly #filling = new Map<string, Promise<void>>();

  constructor(file: string, embeddings: () => Embeddings | undefined = () => undefined, modelMs = MODEL_MS) {
    this.#file = file;
    this.#embeddings = embeddings;
    this.#modelMs = modelMs;
  }

  get lacks(): readonly Ability[] {
    return this.#embeddings() ? ["processing"] : ["processing", "meaning"];
  }

  /** Also reads the whole file once, so a damaged one is noticed here and not in the middle of the work. */
  async account(): Promise<Account> {
    return this.#read((db) => {
      if (db.prepare("PRAGMA quick_check (1)").get()?.quick_check !== "ok") throw damaged(this.#file);
      return { workspace: "This computer", email: "" };
    });
  }

  async listVaults(): Promise<Vault[]> {
    return this.#read((db) => db.prepare(`${VAULTS} ORDER BY name`).all().map(toVault));
  }

  async getVault(id: string): Promise<Vault> {
    const vault = this.#read((db) => db.prepare(`${VAULTS} WHERE id = ?`).get(id));
    if (vault) return toVault(vault);
    throw noVault();
  }

  async createVault(name: string, description: string): Promise<Vault> {
    const id = randomUUID();
    const { changes } = this.#write((db) => db.prepare("INSERT INTO vaults (id, name, description) VALUES (?, ?, ?) ON CONFLICT (name) DO NOTHING").run(id, name, description));
    if (changes === 0) throw new MemoryError("invalid", `There is a vault "${name}" already.`);
    return this.getVault(id);
  }

  /** An origin has one note, also when two programs save it at the same moment. That note can be corrected by now, so it stays as it is. */
  async createItem(vaultId: string, title: string, content: string, origin?: Origin): Promise<string> {
    const id = randomUUID();
    return this.#write((db) => {
      const { changes } = db
        .prepare("INSERT INTO notes (id, vault, origin, updated_at, title, content) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (origin) DO NOTHING")
        .run(id, vaultId, origin?.id ?? null, origin?.writtenAt ?? now(), title, content);
      return changes === 0 ? String(db.prepare("SELECT id FROM notes WHERE origin = ?").get(origin!.id)!.id) : id;
    });
  }

  async getItem(id: string): Promise<Item | null> {
    const note = this.#read((db) => db.prepare("SELECT id, title, content, vault AS vaultId, updated_at AS updatedAt FROM notes WHERE id = ?").get(id));
    return note ? ({ ...note } as unknown as Item) : null;
  }

  async updateItem(id: string, { title, content, vaultId }: { title?: string; content?: string; vaultId?: string; changeReason: string }): Promise<void> {
    const { changes } = this.#write((db) =>
      db
        .prepare("UPDATE notes SET title = coalesce(?, title), content = coalesce(?, content), vault = coalesce(?, vault), updated_at = ? WHERE id = ?")
        .run(title ?? null, content ?? null, vaultId ?? null, now(), id),
    );
    if (changes === 0) throw new MemoryError("not-found", "This account has no such memory.");
    // The new text is saved. When the old one cannot be overwritten now, a later change does it.
    if (content !== undefined) this.#overwriteOld();
  }

  /** A second call also ends what an earlier one could not. */
  async deleteItem(id: string): Promise<void> {
    this.#write((db) => db.prepare("DELETE FROM notes WHERE id = ?").run(id));
    if (!this.#overwriteOld()) throw new MemoryError("busy", "The memory is deleted, but its old text could not be overwritten in the file yet.");
  }

  async listItems(vaultId: string, page: number, pageSize: number): Promise<ItemPage> {
    return this.#read((db) => ({
      items: db
        .prepare("SELECT id, title, updated_at AS updatedAt FROM notes WHERE vault = ? ORDER BY n DESC LIMIT ? OFFSET ?")
        .all(vaultId, pageSize, (page - 1) * pageSize)
        .map((note) => ({ ...note }) as unknown as ItemPage["items"][number]),
      total: countOf(db, vaultId),
    }));
  }

  async listOrigins(id?: string): Promise<Map<string, string>> {
    const rows = this.#read((db) => db.prepare("SELECT origin, id FROM notes WHERE origin = coalesce(?, origin)").all(id ?? null));
    return new Map(rows.map((row) => [String(row.origin), String(row.id)]));
  }

  async listOwn(_vaultId: string): Promise<string[]> {
    throw noProcessing();
  }

  async namesIn(_id: string): Promise<string[]> {
    throw noProcessing();
  }

  async process(_id: string, _steps: Steps): Promise<void> {
    throw noProcessing();
  }

  async wordSearch(vaultId: string, words: string, limit: number): Promise<Hit[]> {
    return this.#read((db) => hitsOf(db, byWords(db, vaultId, words, limit)));
  }

  /** The nearest notes, and then those that share words with the question. Without a model server it is only the second. */
  async semanticSearch(vaultId: string, query: string, limit: number): Promise<SemanticHits> {
    const embeddings = this.#embeddings();
    const words = this.#read((db) => byWords(db, vaultId, query, limit));
    const { near, complete } = embeddings ? await this.#byMeaning(vaultId, query, limit, embeddings) : { near: [], complete: false };
    return { hits: this.#read((db) => hitsOf(db, [...new Set([...near, ...words])].slice(0, limit))), complete };
  }

  /** `complete` is false when the model server did not answer, or when it did not get to all notes yet. */
  async #byMeaning(vaultId: string, query: string, limit: number, embeddings: Embeddings): Promise<{ near: number[]; complete: boolean }> {
    if (this.#read((db) => countOf(db, vaultId)) === 0) return { near: [], complete: true };
    const until = performance.now() + this.#modelMs;
    const [wanted] = await embed(embeddings, [query], this.#modelMs).catch(() => []);
    if (!wanted) return { near: [], complete: false };
    const late = () => new MemoryError("timeout", "The model server is not ready.");
    // It goes on in the background after this time, so a later search has more.
    await patiently(this.#fill(vaultId, embeddings, wanted.length), Math.max(0, until - performance.now()), late).catch(() => undefined);
    return this.#read((db) => ({
      near: nearest(db, vaultId, embeddings.model, wanted, limit),
      complete: withoutVector(db, vaultId, embeddings.model, wanted.length, 0, 1).length === 0,
    }));
  }

  /** Asks for the vectors that are missing in a vault: of new and changed notes, and of all when the model is another one. */
  #fill(vaultId: string, embeddings: Embeddings, length: number): Promise<void> {
    const key = JSON.stringify([vaultId, embeddings, length]);
    const running = this.#filling.get(key);
    if (running) return running;
    const work = async () => {
      let notes: NoteText[];
      for (let after = 0; ; after = notes.at(-1)!.n) {
        notes = this.#read((db) => withoutVector(db, vaultId, embeddings.model, length, after, NOTES_AT_ONCE));
        if (notes.length === 0) return;
        await this.#addVectors(notes, embeddings).catch(async (error: unknown) => {
          if (!refused(error)) throw error;
          // One note that the model does not take must not keep the others out.
          for (const note of notes) {
            await this.#addVectors([note], embeddings).catch((single: unknown) => {
              if (!refused(single)) throw single;
            });
          }
        });
      }
    };
    const filling = work().finally(() => this.#filling.delete(key));
    this.#filling.set(key, filling);
    return filling;
  }

  async #addVectors(notes: NoteText[], embeddings: Embeddings): Promise<void> {
    const pieces = notes.flatMap((note) => piecesOf(note.title, note.content).map((text, piece) => ({ note, piece, text })));
    const vectors = await embed(embeddings, pieces.map(({ text }) => text), BACKGROUND_MS, true);
    this.#write((db) => {
      for (const { n } of notes) db.prepare("DELETE FROM vectors WHERE note = ?").run(n);
      // The note can be changed or gone since the question, and then this vector is wrong.
      const add = db.prepare("INSERT INTO vectors (note, piece, model, vector) SELECT n, ?, ?, ? FROM notes WHERE id = ? AND title = ? AND content = ?");
      for (const [index, { note, piece }] of pieces.entries()) {
        add.run(piece, embeddings.model, new Uint8Array(vectors[index]!.buffer), note.id, note.title, note.content);
      }
    });
  }

  /** Old text is also in the log of the database, until the log is empty. False when that is not possible now, as while another program reads. */
  #overwriteOld(): boolean {
    return this.#read((db) => {
      db.exec(`PRAGMA busy_timeout = ${OVERWRITE_MS}`);
      try {
        return db.prepare("PRAGMA wal_checkpoint (TRUNCATE)").get()?.busy === 0;
      } catch {
        return false;
      } finally {
        db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
      }
    });
  }

  #read<T>(run: (db: DatabaseSync) => T): T {
    try {
      return run(connected(this.#file));
    } catch (error) {
      throw readable(error, this.#file);
    }
  }

  /** All of it or nothing, also when the computer stops in the middle. */
  #write<T>(run: (db: DatabaseSync) => T): T {
    return this.#read((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = run(db);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    });
  }
}

const noProcessing = () => new MemoryError("unsupported", `Only Knowz can process a note, and this one is in a file on this computer. ${UNCHANGED}`);

const VAULTS = "SELECT id, name, description, (SELECT count(*) FROM notes WHERE vault = vaults.id) AS notes FROM vaults";

function toVault(row: Record<string, unknown>): Vault {
  return { id: String(row.id), name: String(row.name), description: String(row.description), parentId: null, canRead: true, canWrite: true, notes: Number(row.notes) };
}

const now = () => new Date().toISOString();
const countOf = (db: DatabaseSync, vaultId: string): number => Number(db.prepare("SELECT count(*) AS notes FROM notes WHERE vault = ?").get(vaultId)!.notes);

function hitsOf(db: DatabaseSync, notes: number[]): Hit[] {
  const one = db.prepare("SELECT id, content FROM notes WHERE n = ?");
  return notes.flatMap((n) => {
    const note = one.get(n);
    return note ? [{ id: String(note.id), start: String(note.content) }] : [];
  });
}

/**
 * First the notes with exactly this title, then those with the most words of the text, the newest first when two are equal.
 * A word counts more when few notes have it, so "ferry" in a question says more than "when" and "the".
 */
function byWords(db: DatabaseSync, vaultId: string, text: string, limit: number): number[] {
  const same = db.prepare("SELECT n FROM notes WHERE vault = ? AND title = ? ORDER BY n DESC LIMIT ?").all(vaultId, text, limit);
  // CROSS JOIN keeps this order. The SQLite of Node.js 22 would else ask the word index once for each note of the vault.
  const having = db.prepare("SELECT n FROM words CROSS JOIN notes ON n = words.rowid WHERE words MATCH ? AND vault = ?");
  const all = countOf(db, vaultId);
  const fit = new Map<number, number>();
  for (const word of [...new Set(text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu))].slice(0, MAX_WORDS)) {
    // In quotes, a word such as NOT or NEAR is only a word.
    const notes = having.all(`"${word}"`, vaultId);
    const weight = Math.log(1 + (all - notes.length + 0.5) / (notes.length + 0.5));
    for (const { n } of notes) fit.set(Number(n), (fit.get(Number(n)) ?? 0) + weight);
  }
  const ranked = [...fit].sort(([one, left], [other, right]) => right - left || other - one).map(([n]) => n);
  return [...new Set([...same.map(({ n }) => Number(n)), ...ranked])].slice(0, limit);
}

/** Compares with every vector of the vault. For some thousand notes that is faster than any index is worth. */
function nearest(db: DatabaseSync, vaultId: string, model: string, wanted: Float32Array, limit: number): number[] {
  const rows = db.prepare("SELECT note, vector FROM notes JOIN vectors ON note = n WHERE vault = ? AND model = ? AND length(vector) = ?");
  const best = new Map<number, number>();
  for (const row of rows.iterate(vaultId, model, wanted.byteLength)) {
    const { buffer, byteOffset } = row.vector as Uint8Array<ArrayBuffer>;
    const near = nearness(new Float32Array(buffer, byteOffset, wanted.length), wanted);
    // A long note is as near as its nearest piece.
    if (near > (best.get(Number(row.note)) ?? -Infinity)) best.set(Number(row.note), near);
  }
  return [...best].sort(([, left], [, right]) => right - left).slice(0, limit).map(([n]) => n);
}

interface NoteText {
  n: number;
  id: string;
  title: string;
  content: string;
}

/** A vector of another model, or of another length, says nothing about this question, so it counts as missing. */
function withoutVector(db: DatabaseSync, vaultId: string, model: string, length: number, after: number, limit: number): NoteText[] {
  const usable = "SELECT 1 FROM vectors WHERE note = n AND model = ? AND length(vector) = ?";
  return db
    .prepare(`SELECT n, id, title, content FROM notes WHERE vault = ? AND n > ? AND NOT EXISTS (${usable}) ORDER BY n LIMIT ?`)
    .all(vaultId, after, model, length * Float32Array.BYTES_PER_ELEMENT, limit) as unknown as NoteText[];
}

const refused = (error: unknown): boolean => error instanceof MemoryError && error.kind === "server";

/** One connection to each file, for all stores of this program. */
const connections = new Map<string, { db: DatabaseSync; inode: number }>();

/**
 * A program that runs for weeks must see that somebody deleted the file or put a copy in its place. Without the look
 * at the file, it would go on saving to one that nobody can open any more.
 */
function connected(file: string): DatabaseSync {
  const inode = statSync(file, { throwIfNoEntry: false })?.ino;
  const known = connections.get(file);
  if (known && known.inode === inode) return known.db;
  disconnect(file);
  if (inode === undefined) {
    throw new MemoryError("config", `The file with the memories of this account is gone: ${file}. Put it back, or make a new account with: knowz-openbot account add --route local`);
  }
  const db = connect(file);
  connections.set(file, { db, inode });
  return db;
}

function disconnect(file: string): void {
  connections.get(file)?.db.close();
  connections.delete(file);
}

function connect(file: string): DatabaseSync {
  // A copy that somebody put back can be open to others. The files next to it get the same rights.
  chmodSync(dirname(file), 0o700);
  chmodSync(file, 0o600);
  const db = new (sqlite().DatabaseSync)(file, { timeout: BUSY_MS });
  try {
    const format = Number(db.prepare("PRAGMA user_version").get()!.user_version);
    if (format > FORMAT) throw new MemoryError("config", `The memories in ${file} are from a newer version of this program. Update this one: https://github.com/knowz-io/openbot-knowz-plugin`);
    if (format < FORMAT) throw damaged(file);
    // Deleted text is overwritten, and no part of a memory goes to a file in another folder.
    db.exec("PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA temp_store = MEMORY; PRAGMA checkpoint_fullfsync = ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Under another name first, so a file with the right name always has all its tables. */
function create(file: string): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(temporary, "", { mode: 0o600, flag: "wx" });
    const db = new (sqlite().DatabaseSync)(temporary);
    try {
      db.exec(TABLES);
    } finally {
      db.close();
    }
    // What is left of a deleted database would be taken for the newest changes of this one.
    for (const side of ["-wal", "-shm"]) rmSync(file + side, { force: true });
    renameSync(temporary, file);
  } catch (error) {
    if (existsSync(temporary)) rmSync(temporary);
    throw readable(error, file);
  }
}

/** Node.js 22 warns that its SQLite is new. That helps nobody who reads the output of a command. */
function sqlite(): typeof import("node:sqlite") {
  const warn = process.emitWarning;
  process.emitWarning = () => undefined;
  try {
    return process.getBuiltinModule("node:sqlite");
  } finally {
    process.emitWarning = warn;
  }
}

const noVault = () => new MemoryError("not-found", "This account has no such vault.");
const damaged = (file: string, cause?: unknown) =>
  new MemoryError("config", `The file with the memories of this account is damaged: ${file}. Nothing was changed. Put a copy in its place, or keep the file and ask for help.`, { cause });

/** Says in plain words what SQLite reports as a number, and what the system says about the file. */
function readable(error: unknown, file: string): unknown {
  const { errcode, syscall } = (error ?? {}) as { errcode?: number; syscall?: string };
  if (errcode === undefined && syscall === undefined) return error;
  switch ((errcode ?? 0) & 0xff) {
    case 5: // SQLITE_BUSY
      return new MemoryError("busy", "Another program writes to the memories on this computer now. Nothing was changed.", { cause: error });
    case 13: // SQLITE_FULL
      return new MemoryError("server", "The disk of this computer is full. Nothing was changed.", { cause: error });
    case 19: // SQLITE_CONSTRAINT: the only rule that a call can break is that a note needs a vault
      return noVault();
    case 11: // SQLITE_CORRUPT
    case 26: // SQLITE_NOTADB
      disconnect(file);
      return damaged(file, error);
    default:
      disconnect(file);
      return new MemoryError("server", `This computer could not read or write the file with the memories: ${file}. Nothing was changed.`, { cause: error });
  }
}
