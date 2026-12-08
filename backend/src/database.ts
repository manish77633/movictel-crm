import { createHash } from 'node:crypto'
import mongoose, { type ClientSession, type Model } from 'mongoose'
import { aggregate, Query, update } from 'mingo'
import mysql, { type Pool, type PoolConnection, type RowDataPacket } from 'mysql2/promise'
import { env, required } from './config.js'

type Document = Record<string, unknown>
type Connection = Pool | PoolConnection
type Options = {
  session?: ClientSession
  projection?: Record<string, 0 | 1>
  sort?: Record<string, 1 | -1>
  skip?: number
  limit?: number
  upsert?: boolean
  returnDocument?: 'before' | 'after'
  includeResultMetadata?: boolean
  arrayFilters?: Document[]
}
type Index = {
  key: Document
  unique?: boolean
  partialFilterExpression?: Document
  expireAfterSeconds?: number
}

class SqlSession {}

const sessions = new WeakMap<ClientSession, { conn: PoolConnection; pending: Promise<unknown> }>()
const expiryTables = new Set<string>()
let pool: Pool | undefined

function connection(session?: ClientSession): Connection {
  if (session) {
    const active = sessions.get(session)
    if (!active) throw new Error('The database transaction has ended.')
    return active.conn
  }
  if (!pool) throw new Error('MySQL is unavailable.')
  return pool
}

export async function transaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  if (!pool) throw new Error('MySQL is unavailable.')
  const conn = await pool.getConnection()
  // Existing workflows pass this opaque handle through Mongoose's query options.
  const session = new SqlSession() as ClientSession
  const active = { conn, pending: Promise.resolve() as Promise<unknown> }
  sessions.set(session, active)
  try {
    await conn.beginTransaction()
    // Serialize mutations across collections so lease claims, counters and upserts stay atomic.
    await conn.query('SELECT id FROM crm_write_lock WHERE id = 1 FOR UPDATE')
    const result = await work(session)
    await active.pending
    await conn.commit()
    return result
  } catch (error) {
    await active.pending
    await conn.rollback()
    throw error
  } finally {
    sessions.delete(session)
    conn.release()
  }
}

function write<T>(session: ClientSession | undefined, work: (conn: Connection) => Promise<T>) {
  if (!session) return transaction((active) => work(connection(active)))
  const active = sessions.get(session)
  if (!active) throw new Error('The database transaction has ended.')
  const result = active.pending.then(() => work(active.conn))
  active.pending = result.catch(() => {})
  return result
}

function normalize(value: unknown): unknown {
  if (value instanceof mongoose.Types.ObjectId) return value.toHexString()
  if (value instanceof mongoose.Document) return normalize(value.toObject({ depopulate: true }))
  if (Array.isArray(value)) return Array.from(value, normalize)
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]))
  }
  return value
}

const bson = mongoose.mongo.BSON.EJSON
const serialize = (row: Document) => bson.stringify(row)
const parse = (json: string) => bson.parse(json) as Document

function sqlScope(filter: Document) {
  const clauses: string[] = []
  const params: unknown[] = []
  for (const [field, column] of [
    ['_id', 'id'],
    ['workspaceId', 'workspace_id'],
  ] as const) {
    const value = filter[field]
    if (typeof value === 'string') {
      clauses.push(column + ' = ?')
      params.push(value)
    } else if (
      value &&
      typeof value === 'object' &&
      '$in' in value &&
      Array.isArray(value.$in) &&
      value.$in.length <= 500 &&
      value.$in.every((id) => typeof id === 'string')
    ) {
      clauses.push(
        value.$in.length ? column + ' IN (' + value.$in.map(() => '?').join(', ') + ')' : '1 = 0',
      )
      params.push(...value.$in)
    }
  }
  return { clauses, params }
}

class Cursor {
  private rows?: Promise<Document[]>
  private offset = 0

  constructor(private readonly load: () => Promise<Document[]>) {}

  toArray() {
    return (this.rows ??= this.load())
  }

  async next() {
    return (await this.toArray())[this.offset++] ?? null
  }

  async close() {}
}

class SqlCollection {
  private readonly table: string
  private readonly indexes: Index[]
  private readonly expiry?: [string, number]

  constructor(model: Model<any>) {
    const name = model.collection.name
    if (!/^[a-z0-9]+$/.test(name)) throw new Error('Invalid collection name.')
    this.table = 'crm_' + name
    this.indexes = model.schema
      .indexes()
      .map(([key, options]) => ({ key, ...options, unique: Boolean(options.unique) }))
    const ttl = this.indexes.find((index) => index.expireAfterSeconds !== undefined)
    if (ttl) this.expiry = [Object.keys(ttl.key)[0], ttl.expireAfterSeconds!]
  }

  async init(conn: Connection) {
    await conn.query(`CREATE TABLE IF NOT EXISTS ${this.table} (
      id CHAR(24) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
      workspace_id CHAR(24) CHARACTER SET ascii COLLATE ascii_bin,
      expires_at BIGINT,
      payload JSON NOT NULL,
      KEY workspace_lookup (workspace_id),
      KEY expiry_lookup (expires_at)
    ) ENGINE=InnoDB`)
    if (this.expiry) expiryTables.add(this.table)
  }

  private uniqueKey(index: Index, position: number, row: Document) {
    const parts = Object.keys(index.key).map((key) => row[key] ?? null)
    return createHash('sha256')
      .update(JSON.stringify([this.table, position, parts]))
      .digest('hex')
  }

  private async read(conn: Connection, filter: Document, options: Options = {}) {
    const criteria = normalize(filter) as Document
    const { clauses, params } = sqlScope(criteria)
    const exactIndex = this.indexes.findIndex(
      (index) =>
        index.unique &&
        Object.keys(index.key).every((key) =>
          ['string', 'number', 'boolean'].includes(typeof criteria[key]),
        ) &&
        (!index.partialFilterExpression || new Query(index.partialFilterExpression).test(criteria)),
    )
    if (exactIndex >= 0) {
      clauses.push('id = (SELECT document_id FROM crm_unique_keys WHERE key_hash = ?)')
      params.push(this.uniqueKey(this.indexes[exactIndex], exactIndex, criteria))
    }
    if (this.expiry) {
      clauses.push('(expires_at IS NULL OR expires_at > ?)')
      params.push(Date.now())
    }
    const [result] = await conn.query<(RowDataPacket & { payload: string })[]>(
      `SELECT CAST(payload AS CHAR CHARACTER SET utf8mb4) AS payload FROM ${this.table}` +
        (clauses.length ? ' WHERE ' + clauses.join(' AND ') : ''),
      params,
    )
    const cursor = new Query<Document>(criteria).find<Document>(
      result.map((row) => parse(row.payload)),
      options.projection,
    )
    if (options.sort) cursor.sort(options.sort)
    if (options.skip) cursor.skip(options.skip)
    if (options.limit) cursor.limit(options.limit)
    return cursor.all()
  }

  find(filter: Document, options: Options = {}) {
    return new Cursor(() => this.read(connection(options.session), filter, options))
  }

  async findOne(filter: Document, options: Options = {}) {
    return (
      (await this.read(connection(options.session), filter, { ...options, limit: 1 }))[0] ?? null
    )
  }

  async countDocuments(filter: Document, options: Options = {}) {
    return (
      await this.read(connection(options.session), filter, { ...options, projection: { _id: 1 } })
    ).length
  }

  async distinct(field: string, filter: Document, options: Options = {}) {
    const rows = await this.read(connection(options.session), filter)
    return [
      ...new Set(rows.flatMap((row) => (row[field] === undefined ? [] : [row[field]].flat()))),
    ]
  }

  aggregate(pipeline: Document[], options: Options = {}) {
    return new Cursor(async () => {
      const first = pipeline[0]?.$match as Document | undefined
      const rows = await this.read(connection(options.session), first ?? {})
      return aggregate(rows, normalize(pipeline.slice(first ? 1 : 0)) as Document[])
    })
  }

  private async persist(conn: Connection, row: Document, insert: boolean) {
    const id = String(row._id)
    const payload = serialize(row)
    const expiryDate = this.expiry ? row[this.expiry[0]] : undefined
    const expires =
      this.expiry && expiryDate instanceof Date
        ? expiryDate.getTime() + this.expiry[1] * 1000
        : null
    const guards = this.indexes.flatMap((index, position) => {
      if (
        !index.unique ||
        (index.partialFilterExpression && !new Query(index.partialFilterExpression).test(row))
      )
        return []
      return [this.uniqueKey(index, position, row)]
    })
    try {
      // A savepoint also keeps ordered:false bulk writes safe after a duplicate.
      await conn.query('SAVEPOINT crm_write_row')
      await conn.query(
        'DELETE FROM crm_unique_keys WHERE collection_name = ? AND document_id = ?',
        [this.table, id],
      )
      for (const key of guards) {
        await conn.query(
          'INSERT INTO crm_unique_keys (key_hash, collection_name, document_id) VALUES (?, ?, ?)',
          [key, this.table, id],
        )
      }
      const workspace = row.workspaceId ?? null
      if (insert) {
        await conn.query(
          `INSERT INTO ${this.table} (id, workspace_id, expires_at, payload) VALUES (?, ?, ?, ?)`,
          [id, workspace, expires, payload],
        )
      } else {
        await conn.query(
          `UPDATE ${this.table} SET workspace_id = ?, expires_at = ?, payload = ? WHERE id = ?`,
          [workspace, expires, payload, id],
        )
      }
      await conn.query('RELEASE SAVEPOINT crm_write_row')
    } catch (error) {
      await conn.query('ROLLBACK TO SAVEPOINT crm_write_row')
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw Object.assign(new Error('A record with those values already exists.'), {
          code: 11000,
        })
      }
      throw error
    }
  }

  async insertOne(row: Document, options: Options = {}) {
    await write(options.session, (conn) => this.persist(conn, normalize(row) as Document, true))
    return { acknowledged: true, insertedId: row._id }
  }

  async insertMany(rows: Document[], options: Options = {}) {
    return write(options.session, async (conn) => {
      for (const row of rows) await this.persist(conn, normalize(row) as Document, true)
      return {
        acknowledged: true,
        insertedCount: rows.length,
        insertedIds: Object.fromEntries(rows.map((row, index) => [index, row._id])),
      }
    })
  }

  private async change(
    conn: Connection,
    filter: Document,
    modifier: Document,
    options: Options,
    many: boolean,
    remove = false,
  ) {
    const rows = await this.read(conn, filter, { sort: options.sort, limit: many ? undefined : 1 })
    const before = rows[0]
    let after: Document | undefined
    let modifiedCount = 0
    let upsertedId: unknown = null
    const { $setOnInsert, ...changes } = normalize(modifier) as Document
    for (const row of rows) {
      if (remove) {
        await conn.query(
          'DELETE FROM crm_unique_keys WHERE collection_name = ? AND document_id = ?',
          [this.table, row._id],
        )
        await conn.query(`DELETE FROM ${this.table} WHERE id = ?`, [row._id])
        modifiedCount++
        continue
      }
      const next = structuredClone(row)
      update(next, changes, options.arrayFilters)
      if (serialize(row) !== serialize(next)) {
        await this.persist(conn, next, false)
        modifiedCount++
      }
      after ??= next
    }
    if (!before && options.upsert && !remove) {
      const criteria = normalize(filter) as Document
      const row = Object.fromEntries(
        Object.entries(criteria).filter(
          ([key, value]) =>
            !key.startsWith('$') &&
            !(value instanceof RegExp) &&
            (value === null || typeof value !== 'object'),
        ),
      )
      update(row, { $set: $setOnInsert ?? {} })
      update(row, changes, options.arrayFilters)
      row._id ??= new mongoose.Types.ObjectId().toHexString()
      await this.persist(conn, row, true)
      after = row
      upsertedId = row._id
    }
    return {
      acknowledged: true,
      matchedCount: rows.length,
      modifiedCount,
      deletedCount: remove ? modifiedCount : 0,
      upsertedCount: upsertedId ? 1 : 0,
      upsertedId,
      before,
      after,
    }
  }

  updateOne(filter: Document, modifier: Document, options: Options = {}) {
    return write(options.session, (conn) => this.change(conn, filter, modifier, options, false))
  }

  updateMany(filter: Document, modifier: Document, options: Options = {}) {
    return write(options.session, (conn) => this.change(conn, filter, modifier, options, true))
  }

  deleteOne(filter: Document, options: Options = {}) {
    return write(options.session, (conn) => this.change(conn, filter, {}, options, false, true))
  }

  deleteMany(filter: Document, options: Options = {}) {
    return write(options.session, (conn) => this.change(conn, filter, {}, options, true, true))
  }

  async findOneAndUpdate(filter: Document, modifier: Document, options: Options = {}) {
    const result = await this.updateOne(filter, modifier, options)
    const row = options.returnDocument === 'after' ? result.after : result.before
    const value = row
      ? new Query<Document>({}).find<Document>([row], options.projection).all()[0]
      : null
    return options.includeResultMetadata ? { value, ok: 1 } : value
  }

  async findOneAndDelete(filter: Document, options: Options = {}) {
    const { before } = await this.deleteOne(filter, options)
    const value = before
      ? new Query<Document>({}).find<Document>([before], options.projection).all()[0]
      : null
    return options.includeResultMetadata ? { value, ok: 1 } : value
  }

  async bulkWrite(
    operations: {
      updateOne: { filter: Document; update: Document; upsert?: boolean; arrayFilters?: Document[] }
    }[],
    options: Options = {},
  ) {
    return write(options.session, async (conn) => {
      const totals = {
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedIds: {} as Record<number, unknown>,
        insertedCount: 0,
        deletedCount: 0,
        insertedIds: {},
      }
      for (const [index, operation] of operations.entries()) {
        const { filter, update: changes, upsert, arrayFilters } = operation.updateOne
        const result = await this.change(conn, filter, changes, { upsert, arrayFilters }, false)
        totals.matchedCount += result.matchedCount
        totals.modifiedCount += result.modifiedCount
        totals.upsertedCount += result.upsertedCount
        if (result.upsertedId) totals.upsertedIds[index] = result.upsertedId
      }
      return totals
    })
  }
}

export async function connectDatabase(
  models: Model<any>[],
  databaseUrl = env.DATABASE_URL,
  initialize = true,
) {
  if (pool) throw new Error('The database is already initialized.')
  const base = databaseUrl ? new URL(databaseUrl) : null
  if (base && base.protocol !== 'mysql:') throw new Error('DATABASE_URL must use mysql://.')
  const settings = base
    ? {
        host: base.hostname,
        port: Number(base.port || 3306),
        user: decodeURIComponent(base.username),
        password: decodeURIComponent(base.password),
        database: decodeURIComponent(base.pathname.slice(1)),
      }
    : {
        host: env.DB_HOST || '127.0.0.1',
        port: Number(env.DB_PORT || 3306),
        user: required('DB_USER'),
        password: required('DB_PASSWORD'),
        database: required('DB_NAME'),
      }
  pool = mysql.createPool({
    ...settings,
    connectionLimit: 8,
    charset: 'utf8mb4',
    supportBigNumbers: true,
  })
  try {
    if (initialize) {
      await pool.query(
        'CREATE TABLE IF NOT EXISTS crm_write_lock (id TINYINT PRIMARY KEY) ENGINE=InnoDB',
      )
      await pool.query('INSERT IGNORE INTO crm_write_lock (id) VALUES (1)')
      await pool.query(`CREATE TABLE IF NOT EXISTS crm_unique_keys (
      key_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
      collection_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      document_id CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      KEY document_lookup (collection_name, document_id)
    ) ENGINE=InnoDB`)
    }
    for (const model of models) {
      const adapter = new SqlCollection(model)
      if (initialize) await adapter.init(pool)
      const collection = model.collection as unknown as {
        collection: SqlCollection
        buffer: boolean
      }
      collection.collection = adapter
      collection.buffer = false
    }
  } catch (error) {
    await disconnectDatabase()
    throw error
  }
}

export async function databaseHealthy() {
  if (!pool) return false
  try {
    await pool.query('SELECT 1')
    return true
  } catch {
    return false
  }
}

export async function pruneExpiredRecords() {
  await transaction(async (session) => {
    const conn = connection(session)
    for (const table of expiryTables) {
      await conn.query(
        `DELETE guards, records FROM ${table} records
        LEFT JOIN crm_unique_keys guards ON guards.collection_name = ? AND guards.document_id = records.id
        WHERE records.expires_at <= ?`,
        [table, Date.now()],
      )
    }
  })
}

export async function disconnectDatabase() {
  const active = pool
  pool = undefined
  expiryTables.clear()
  await active?.end()
}
