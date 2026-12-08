import type { D1Database } from '@cloudflare/workers-types'
import { catalog as CATALOG } from "@/data/catalog";
import {
  summarizeProperty,
  summarizePortfolio,
  type PropertySummary,
  type PropertyStock,
  type StockItem,
} from '@/lib/stock'

export type Env = {
  DB: D1Database
  ASSETS: Fetcher
  JWT_SECRET: string
  ADMIN_EMAILS: string
  WHATSAPP_NUMBER: string
}

export type User = {
  id: string
  email: string
  name: string | null
  role: 'host' | 'admin'
  whatsapp: string | null
}

export async function findUserByEmail(db: D1Database, email: string): Promise<User | null> {
  const row = await db.prepare('SELECT id, email, name, role, whatsapp FROM users WHERE email = ?').bind(email).first<User>()
  return row ?? null
}

export async function findUserById(db: D1Database, id: string): Promise<User | null> {
  const row = await db.prepare('SELECT id, email, name, role, whatsapp FROM users WHERE id = ?').bind(id).first<User>()
  return row ?? null
}

export async function getUserPassword(db: D1Database, id: string): Promise<string | null> {
  const row = await db.prepare('SELECT password FROM users WHERE id = ?').bind(id).first<{ password: string }>()
  return row?.password ?? null
}

export async function createUser(
  db: D1Database,
  data: { email: string; name: string; password: string; role: 'host' | 'admin'; whatsapp?: string | null },
): Promise<User> {
  const id = crypto.randomUUID()
  await db.prepare('INSERT INTO users (id, email, name, password, role, whatsapp) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, data.email, data.name, data.password, data.role, data.whatsapp ?? null).run()
  return { id, email: data.email, name: data.name, role: data.role, whatsapp: data.whatsapp ?? null }
}

export async function updateUserProfile(db: D1Database, id: string, data: { name?: string; password?: string }): Promise<void> {
  if (data.name) await db.prepare('UPDATE users SET name = ?, updated_at = datetime(\'now\') WHERE id = ?').bind(data.name, id).run()
  if (data.password) await db.prepare('UPDATE users SET password = ?, updated_at = datetime(\'now\') WHERE id = ?').bind(data.password, id).run()
}

export async function createInvite(db: D1Database, email: string, role: 'host' | 'admin' = 'host', ttlHours = 168): Promise<string> {
  const token = crypto.randomUUID()
  const expires = new Date(Date.now() + ttlHours * 60 * 60 * 1000).toISOString()
  await db.prepare('INSERT INTO invites (token, email, role, expires_at) VALUES (?, ?, ?, ?)').bind(token, email, role, expires).run()
  return token
}

export async function findInvite(db: D1Database, token: string) {
  return db.prepare('SELECT token, email, role, expires_at, accepted_at FROM invites WHERE token = ?').bind(token)
    .first<{ token: string; email: string; role: 'host' | 'admin'; expires_at: string; accepted_at: string | null }>()
}

export async function acceptInvite(db: D1Database, token: string): Promise<void> {
  await db.prepare('UPDATE invites SET accepted_at = datetime(\'now\') WHERE token = ?').bind(token).run()
}

export type PropertyRow = { id: string; user_id: string; name: string; address: string | null; active: number; updated_at: string | null }

export async function createProperty(db: D1Database, userId: string, name: string, address: string | null): Promise<string> {
  const id = crypto.randomUUID()
  await db.batch([
    db.prepare('INSERT INTO properties (id, user_id, name, address) VALUES (?, ?, ?, ?)').bind(id, userId, name, address),
    ...CATALOG.map((sku) =>
      db.prepare('INSERT INTO stock_items (id, property_id, sku_id, name, detail, category, pct, threshold) VALUES (?, ?, ?, ?, ?, ?, 100, 30)')
        .bind(crypto.randomUUID(), id, sku.id, sku.name, sku.detail, sku.category),
    ),
  ])
  return id
}

export async function getPropertiesByUser(db: D1Database, userId: string): Promise<PropertyRow[]> {
  const result = await db.prepare('SELECT id, user_id, name, address, active, updated_at FROM properties WHERE user_id = ? ORDER BY name').bind(userId).all<PropertyRow>()
  return result.results
}

export async function getPropertyById(db: D1Database, propertyId: string): Promise<PropertyRow | null> {
  return db.prepare('SELECT id, user_id, name, address, active, updated_at FROM properties WHERE id = ?').bind(propertyId).first<PropertyRow>()
}

const BRAND_BY_SKU = new Map(CATALOG.map((sku) => [sku.id, sku.brand] as const))

export async function getStockItems(db: D1Database, propertyId: string): Promise<StockItem[]> {
  const result = await db
    .prepare('SELECT id, sku_id, name, detail, category, pct, threshold, updated_at FROM stock_items WHERE property_id = ? ORDER BY category, name')
    .bind(propertyId)
    .all<{ id: string; sku_id: string; name: string; detail: string | null; category: string; pct: number; threshold: number; updated_at: string | null }>()

  return result.results.map((row) => ({
    id: row.id,
    name: row.name,
    detail: row.detail,
    category: row.category,
    pct: row.pct,
    threshold: row.threshold,
    updatedAt: row.updated_at,
  }))
}

export async function getDashboardData(db: D1Database, userId: string) {
  const properties = await getPropertiesByUser(db, userId)
  const summaries: PropertySummary[] = []
  for (const prop of properties) {
    const items = await getStockItems(db, prop.id)
    summaries.push(summarizeProperty({ 
      id: prop.id, 
      name: prop.name, 
      address: prop.address, 
      items,
      updatedAt: prop.updated_at
    }))
  }
  return { portfolio: summarizePortfolio(summaries), properties: summaries }
}

export async function getPropertySummary(db: D1Database, propertyId: string): Promise<PropertySummary | null> {
  const prop = await getPropertyById(db, propertyId)
  if (!prop) return null
  const items = await getStockItems(db, propertyId)
  return summarizeProperty({ 
    id: prop.id, 
    name: prop.name, 
    address: prop.address, 
    items,
    updatedAt: prop.updated_at
  })
}

const PILOT_LEADS_TABLE = `CREATE TABLE IF NOT EXISTS pilot_leads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  whatsapp TEXT NOT NULL,
  properties TEXT NOT NULL,
  neighborhoods TEXT NOT NULL,
  current_supply TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`

export type PilotLead = {
  id: string
  name: string
  whatsapp: string
  properties: string
  neighborhoods: string
  currentSupply: string | null
  createdAt: string
}

/** Salva o lead do formulário do piloto. Cria a tabela na primeira gravação. */
export async function createPilotLead(
  db: D1Database,
  data: { name: string; whatsapp: string; properties: string; neighborhoods: string; currentSupply?: string | null },
): Promise<void> {
  await db.batch([
    db.prepare(PILOT_LEADS_TABLE),
    db
      .prepare('INSERT INTO pilot_leads (id, name, whatsapp, properties, neighborhoods, current_supply) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), data.name, data.whatsapp, data.properties, data.neighborhoods, data.currentSupply ?? null),
  ])
}

/** Últimos leads do piloto, do mais recente para o mais antigo. */
export async function getPilotLeads(db: D1Database): Promise<PilotLead[]> {
  const result = await db
    .prepare('SELECT id, name, whatsapp, properties, neighborhoods, current_supply, created_at FROM pilot_leads ORDER BY created_at DESC, rowid DESC LIMIT 200')
    .all<{ id: string; name: string; whatsapp: string; properties: string; neighborhoods: string; current_supply: string | null; created_at: string }>()

  return result.results.map(({ current_supply, created_at, ...lead }) => ({
    ...lead,
    currentSupply: current_supply,
    createdAt: created_at,
  }))
}

export type HostWithProperties = {
  id: string; email: string; name: string | null; whatsapp: string | null; identityId: string | null
  properties: { id: string; name: string; address: string | null; active: boolean }[]
}

export async function getAllHosts(db: D1Database): Promise<HostWithProperties[]> {
  const users = await db.prepare("SELECT id, email, name, whatsapp FROM users WHERE role = 'host' ORDER BY name").all<User>()
  const hosts: HostWithProperties[] = []
  for (const u of users.results) {
    const props = await getPropertiesByUser(db, u.id)
    hosts.push({ id: u.id, email: u.email, name: u.name, whatsapp: u.whatsapp, identityId: u.id, properties: props.map((p) => ({ id: p.id, name: p.name, address: p.address, active: p.active === 1 })) })
  }
  return hosts
}

export async function seedDemoProperties(db: D1Database, userId: string): Promise<void> {
  const demos = [
    { name: 'Apto 302 · Beira-mar', address: 'Rua das Conchas, 302' },
    { name: 'Studio Centro', address: 'Av. Atlântica, 1205' },
    { name: 'Casa 4 quartos · Jardim', address: 'Rua das Acácias, 88' },
  ]
  for (const d of demos) await createProperty(db, userId, d.name, d.address)
}

export async function consumeInvite(db: D1Database, token: string): Promise<boolean> {
  const r = await db
    .prepare("UPDATE invites SET accepted_at = datetime('now') WHERE token = ? AND accepted_at IS NULL")
    .bind(token)
    .run()
  return (r.meta.changes ?? 0) === 1
}

export async function releaseInvite(db: D1Database, token: string): Promise<void> {
  await db.prepare('UPDATE invites SET accepted_at = NULL WHERE token = ?').bind(token).run()
}

export async function createPasswordResetToken(db: D1Database, email: string): Promise<string | null> {
  const user = await findUserByEmail(db, email)
  if (!user) return null
  const token = crypto.randomUUID()
  const expires = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
  await db.prepare('INSERT INTO password_resets (token, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(token, user.id, expires).run()
  return token
}

export async function validateResetToken(db: D1Database, token: string): Promise<string | null> {
  const row = await db.prepare('SELECT user_id, expires_at, used_at FROM password_resets WHERE token = ?')
    .bind(token).first<{ user_id: string; expires_at: string; used_at: string | null }>()
  if (!row || row.used_at || new Date(row.expires_at) < new Date()) return null
  return row.user_id
}

export async function executePasswordReset(db: D1Database, token: string, userId: string, hashed: string): Promise<void> {
  await db.batch([
    db.prepare('UPDATE users SET password = ?, updated_at = datetime(\'now\') WHERE id = ?').bind(hashed, userId),
    db.prepare('UPDATE password_resets SET used_at = datetime(\'now\') WHERE token = ?').bind(token)
  ])
}
