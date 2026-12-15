/**
 * dsh-lan-sync — Host half.
 *
 * Every DSH instance that enables this bundle:
 *  - announces itself over UDP broadcast, and learns the other instances;
 *  - serves a small token-protected HTTP peer API with its plugin inventory
 *    (bundles + rows) and its plugin configuration data (profile overrides);
 *  - exposes a same-origin API on ctx.webServer for the Web UI, which reads
 *    peers, compares snapshots and applies them.
 *
 * All network state is derived from the profile directory; the only durable
 * facts kept there are this node's id, its sync token and its manual peers.
 */
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { createSocket } from 'node:dgram'
import { hostname as osHostname, networkInterfaces, homedir } from 'node:os'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export const name = 'lan-sync'
export const inject = ['webServer', 'pluginManager']

const PLUGIN_ID = 'lan-sync'
const PLUGIN_MODULE = 'dsh-lan-sync'
const SELF_MODULES = new Set([PLUGIN_MODULE, '@local/dsh-lan-sync'])
const API_PREFIX = '/lan-sync/api'
const PEER_PREFIX = '/lan-sync'
const PROTOCOL = 1
const PLUGIN_VERSION = '0.1.0'
const MAX_BODY_BYTES = 256 * 1024
const MAX_JSON_BYTES = 4 * 1024 * 1024
/**
 * Keys that name a secret value rather than a reference to one: `apiKeyEnv`
 * names an environment variable, so it stays shareable.
 */
const SECRET_KEYS = new Set([
  'password', 'passwd', 'passphrase', 'secret', 'clientsecret', 'token', 'accesstoken',
  'refreshtoken', 'authtoken', 'bearertoken', 'sessiontoken', 'sessionkey', 'apikey',
  'authorization', 'cookie', 'cookies', 'credential', 'credentials', 'privatekey',
  'secretkey', 'encryptionkey', 'signingkey', 'webhooksecret',
])

const DEFAULTS = {
  port: 47890,
  discoveryPort: 47891,
  announceMs: 5000,
  peerTtlMs: 25000,
  timeoutMs: 5000,
}

/** Coerce the profile patch's row config into the values this Host uses. */
function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const number = (value, fallback, min, max) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? Math.floor(parsed) : fallback
  }
  const text = (value) => (typeof value === 'string' ? value.trim() : '')
  return {
    port: number(source.port, DEFAULTS.port, 1024, 65535),
    discoveryPort: number(source.discoveryPort, DEFAULTS.discoveryPort, 1024, 65535),
    announceMs: number(source.announceMs, DEFAULTS.announceMs, 1000, 600000),
    peerTtlMs: number(source.peerTtlMs, DEFAULTS.peerTtlMs, 2000, 3600000),
    timeoutMs: number(source.timeoutMs, DEFAULTS.timeoutMs, 500, 60000),
    displayName: text(source.displayName),
    token: text(source.token),
    includeSensitive: source.includeSensitive === true,
  }
}

function messageOf(error) {
  if (error === null || error === undefined) return 'unknown error'
  if (typeof error === 'string') return error
  if (typeof error.message === 'string' && error.message !== '') return error.message
  return String(error)
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cloneJson(value) {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return {}
  }
}

function safeGet(ctx, service) {
  try {
    return ctx.get(service)
  } catch {
    return undefined
  }
}

async function attempt(fn, fallback) {
  try {
    return await fn()
  } catch {
    return fallback
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  try {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
    })
    res.end(body)
  } catch {
    /* the socket is already gone */
  }
}

function sendHead(res, status) {
  try {
    res.writeHead(status, { 'cache-control': 'no-store' })
    res.end()
  } catch {
    /* the socket is already gone */
  }
}

/** Read one JSON request body, refusing anything larger than the UI may send. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', (error) => reject(error))
  })
}

/** Same-origin fence for the UI API: only the served page may call it. */
function sameOriginLocal(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin !== '') {
    try {
      if (new URL(origin).host !== req.headers.host) return false
    } catch {
      return false
    }
  }
  return true
}

function localAddresses() {
  const addresses = []
  let interfaces
  try {
    interfaces = networkInterfaces()
  } catch {
    return addresses
  }
  for (const list of Object.values(interfaces ?? {})) {
    for (const entry of list ?? []) {
      if (entry && entry.family === 'IPv4' && entry.internal !== true) addresses.push(entry.address)
    }
  }
  return addresses
}

function broadcastAddresses() {
  const targets = new Set(['255.255.255.255'])
  let interfaces
  try {
    interfaces = networkInterfaces()
  } catch {
    return [...targets]
  }
  for (const list of Object.values(interfaces ?? {})) {
    for (const entry of list ?? []) {
      if (!entry || entry.family !== 'IPv4' || entry.internal === true) continue
      try {
        const address = entry.address.split('.').map(Number)
        const mask = entry.netmask.split('.').map(Number)
        if (address.length !== 4 || mask.length !== 4) continue
        const broadcast = address.map((part, index) => (part | (~mask[index] & 255)) & 255)
        if (broadcast.some((part) => !Number.isInteger(part))) continue
        targets.add(broadcast.join('.'))
      } catch {
        /* one odd interface must not stop discovery */
      }
    }
  }
  return [...targets]
}

// ---------------------------------------------------------------- state file

function statePaths(ctx) {
  const profile = safeGet(ctx, 'profileContext')
  const base = profile && typeof profile.dir === 'string' && profile.dir !== ''
    ? join(profile.dir, '.lan-sync')
    : join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'lan-sync')
  return { dir: base, file: join(base, 'state.json') }
}

function readState(paths) {
  const empty = { nodeId: '', token: '', peerTokens: {}, manualPeers: [] }
  try {
    if (!existsSync(paths.file)) return empty
    const parsed = JSON.parse(readFileSync(paths.file, 'utf8'))
    if (!isObject(parsed)) return empty
    return {
      nodeId: typeof parsed.nodeId === 'string' ? parsed.nodeId : '',
      token: typeof parsed.token === 'string' ? parsed.token : '',
      peerTokens: isObject(parsed.peerTokens) ? parsed.peerTokens : {},
      manualPeers: Array.isArray(parsed.manualPeers) ? parsed.manualPeers.filter((peer) => isObject(peer)) : [],
    }
  } catch {
    return empty
  }
}

function writeState(paths, state) {
  try {
    mkdirSync(paths.dir, { recursive: true })
    const temporary = `${paths.file}.tmp`
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(temporary, paths.file)
  } catch {
    /* the next write retries; a failed save must not break the UI */
  }
}

// ----------------------------------------------------------------- snapshots

function isSecretKey(key) {
  return SECRET_KEYS.has(String(key).toLowerCase().replace(/[^a-z0-9]/g, ''))
}

function hasSecret(value, depth = 0) {
  if (depth > 8 || value === null || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some((entry) => hasSecret(entry, depth + 1))
  for (const [key, entry] of Object.entries(value)) {
    if (isSecretKey(key)) return true
    if (hasSecret(entry, depth + 1)) return true
  }
  return false
}

function collectData(env) {
  const editor = safeGet(env.ctx, 'configEditor')
  if (!editor || typeof editor.configuration !== 'function') {
    return { available: false, entries: [], error: 'configEditor unavailable' }
  }
  let rows
  try {
    rows = editor.configuration()
  } catch (error) {
    return { available: false, entries: [], error: messageOf(error) }
  }
  const entries = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const entryId = row?.entry?.options?.id
    if (typeof entryId !== 'string' || entryId === PLUGIN_ID) continue
    const override = row?.override
    if (!isObject(override) || Object.keys(override).length === 0) continue
    const sensitive = hasSecret(override)
    const shareable = !sensitive || env.config.includeSensitive === true
    entries.push({
      entryId,
      moduleName: typeof row?.entry?.options?.name === 'string' ? row.entry.options.name : null,
      sensitive,
      config: shareable ? cloneJson(override) : null,
    })
  }
  return { available: true, entries }
}

async function collectInventory(env) {
  const bundles = await attempt(() => env.ctx.pluginManager.listBundles(), [])
  const entries = await attempt(() => env.ctx.pluginManager.listPlugins(), [])
  return {
    bundles: (Array.isArray(bundles) ? bundles : []).map((bundle) => ({
      name: String(bundle.name ?? ''),
      version: typeof bundle.version === 'string' ? bundle.version : null,
      enabled: bundle.enabled === true,
      installed: bundle.installed === true,
      official: bundle.official === true,
      availability: typeof bundle.availability === 'string' ? bundle.availability : null,
      source: typeof bundle.source === 'string' ? bundle.source : null,
      update: typeof bundle.update === 'string' ? bundle.update : null,
    })),
    entries: (Array.isArray(entries) ? entries : []).map((entry) => ({
      moduleName: String(entry.moduleName ?? ''),
      entryId: String(entry.entryId ?? ''),
      patchId: typeof entry.patchId === 'string' ? entry.patchId : null,
      enabled: entry.enabled === true,
      fiberPhase: typeof entry.fiberPhase === 'string' ? entry.fiberPhase : null,
      diagnostic: typeof entry.diagnostic === 'string' ? entry.diagnostic : null,
    })),
  }
}

async function collectSnapshot(env) {
  const inventory = await collectInventory(env)
  return {
    node: nodeInfo(env),
    generatedAt: Date.now(),
    inventory,
    data: collectData(env),
  }
}

function nodeInfo(env) {
  return {
    id: env.identity.id,
    name: env.identity.name,
    hostname: env.identity.hostname,
    profile: env.identity.profile,
    platform: process.platform,
    arch: process.arch,
    pluginVersion: PLUGIN_VERSION,
    peerPort: env.config.port,
    startedAt: env.startedAt,
    addresses: localAddresses(),
  }
}

// --------------------------------------------------------------------- diff

function pairByKey(list, key) {
  const map = new Map()
  for (const item of list) {
    const value = typeof item?.[key] === 'string' ? item[key] : ''
    if (value === '') continue
    const bucket = map.get(value)
    if (bucket === undefined) map.set(value, [item])
    else bucket.push(item)
  }
  return map
}

function diffSnapshots(local, remote) {
  const bundleRows = []
  const localBundles = pairByKey(local.inventory.bundles, 'name')
  const remoteBundles = pairByKey(remote.inventory.bundles, 'name')
  for (const [name, bucket] of remoteBundles) {
    const remoteBundle = bucket[0]
    const localBucket = localBundles.get(name)
    if (localBucket === undefined) {
      bundleRows.push({ kind: 'only-remote', name, version: remoteBundle.version, enabled: remoteBundle.enabled })
      continue
    }
    const localBundle = localBucket[0]
    if ((localBundle.version ?? '') !== (remoteBundle.version ?? '')) {
      bundleRows.push({ kind: 'version', name, localVersion: localBundle.version, remoteVersion: remoteBundle.version })
    }
    if (localBundle.enabled !== remoteBundle.enabled) {
      bundleRows.push({ kind: 'enablement', name, localEnabled: localBundle.enabled, remoteEnabled: remoteBundle.enabled })
    }
  }
  for (const [name, bucket] of localBundles) {
    if (remoteBundles.has(name)) continue
    bundleRows.push({ kind: 'only-local', name, version: bucket[0].version, enabled: bucket[0].enabled })
  }

  const entryRows = []
  const localEntries = pairByKey(local.inventory.entries, 'moduleName')
  const remoteEntries = pairByKey(remote.inventory.entries, 'moduleName')
  for (const [moduleName, bucket] of remoteEntries) {
    if (SELF_MODULES.has(moduleName)) continue
    const localBucket = localEntries.get(moduleName)
    if (localBucket === undefined) {
      entryRows.push({ kind: 'only-remote', moduleName, enabled: bucket[0].enabled })
      continue
    }
    if (bucket.length !== 1 || localBucket.length !== 1) {
      entryRows.push({ kind: 'ambiguous', moduleName, localRows: localBucket.length, remoteRows: bucket.length })
      continue
    }
    if (localBucket[0].enabled !== bucket[0].enabled) {
      entryRows.push({
        kind: 'enablement',
        moduleName,
        entryId: localBucket[0].entryId,
        localEnabled: localBucket[0].enabled,
        remoteEnabled: bucket[0].enabled,
        readOnly: localBucket[0].patchId === null,
      })
    }
  }
  for (const [moduleName, bucket] of localEntries) {
    if (SELF_MODULES.has(moduleName) || remoteEntries.has(moduleName)) continue
    entryRows.push({ kind: 'only-local', moduleName, enabled: bucket[0].enabled })
  }

  const dataRows = []
  const localData = new Map((local.data.entries ?? []).filter((row) => typeof row.entryId === 'string').map((row) => [row.entryId, row]))
  const remoteData = new Map((remote.data.entries ?? []).filter((row) => typeof row.entryId === 'string').map((row) => [row.entryId, row]))
  for (const [entryId, row] of remoteData) {
    if (entryId === PLUGIN_ID) continue
    const localRow = localData.get(entryId)
    if (localRow === undefined) {
      dataRows.push({
        entryId,
        status: 'only-remote',
        moduleName: row.moduleName ?? null,
        remoteSensitive: row.sensitive === true,
        remoteConfig: row.sensitive === true ? null : row.config,
      })
      continue
    }
    if (localRow.sensitive === true || row.sensitive === true) {
      dataRows.push({ entryId, status: 'sensitive', moduleName: localRow.moduleName ?? row.moduleName ?? null })
      continue
    }
    const localConfig = localRow.config ?? {}
    const remoteConfig = row.config ?? {}
    if (isDeepStrictEqual(localConfig, remoteConfig)) continue
    dataRows.push({ entryId, status: 'changed', moduleName: localRow.moduleName ?? row.moduleName ?? null, localConfig, remoteConfig })
  }
  for (const [entryId, row] of localData) {
    if (entryId === PLUGIN_ID || remoteData.has(entryId)) continue
    dataRows.push({ entryId, status: 'only-local', moduleName: row.moduleName ?? null, localSensitive: row.sensitive === true })
  }

  return {
    bundles: bundleRows,
    entries: entryRows,
    data: dataRows,
    summary: {
      bundles: bundleRows.length,
      entries: entryRows.length,
      data: dataRows.filter((row) => row.status === 'changed' || row.status === 'only-remote').length,
      localOnlyBundles: bundleRows.filter((row) => row.kind === 'only-local').length,
      missingLocalBundles: bundleRows.filter((row) => row.kind === 'only-remote').length,
    },
  }
}

function activeDiffSummary(diff) {
  return {
    bundles: diff.bundles.filter((row) => row.kind === 'enablement' || row.kind === 'version').length,
    entries: diff.entries.filter((row) => row.kind === 'enablement').length,
    data: diff.data.filter((row) => row.status === 'changed').length,
    missingLocalBundles: diff.bundles.filter((row) => row.kind === 'only-remote').length,
  }
}

// -------------------------------------------------------------------- apply

async function applyInventory(env, remote) {
  const report = { ok: true, kind: 'inventory', changed: [], skipped: [], missing: [] }
  const manager = env.ctx.pluginManager

  const before = await collectInventory(env)
  const localBundles = pairByKey(before.bundles, 'name')
  for (const remoteBundle of remote.inventory.bundles) {
    const name = remoteBundle.name
    if (name === '' || name === PLUGIN_MODULE || name === '@local/dsh-lan-sync') continue
    const localBucket = localBundles.get(name)
    if (localBucket === undefined) {
      report.missing.push({ kind: 'bundle', name })
      continue
    }
    const localBundle = localBucket[0]
    if (localBundle.enabled === remoteBundle.enabled) continue
    const result = await attempt(
      () => manager.setBundleEnabled(name, remoteBundle.enabled),
      null,
    )
    if (result === null) {
      report.skipped.push({ kind: 'bundle', name, reason: 'enable request failed' })
      continue
    }
    report.changed.push({
      kind: 'bundle',
      name,
      from: localBundle.enabled,
      to: remoteBundle.enabled,
      application: result.application ?? 'unknown',
      restartReason: result.restartReason ?? null,
      error: result.error?.code ?? null,
    })
  }

  // Rows may shift when a bundle toggles, so re-read them before the row pass.
  const after = await collectInventory(env)
  const localEntries = pairByKey(after.entries, 'moduleName')
  const remoteEntries = pairByKey(remote.inventory.entries, 'moduleName')
  for (const [moduleName, remoteBucket] of remoteEntries) {
    if (SELF_MODULES.has(moduleName) || remoteBucket.length !== 1) continue
    const localBucket = localEntries.get(moduleName)
    if (localBucket === undefined) {
      report.missing.push({ kind: 'row', name: moduleName })
      continue
    }
    if (localBucket.length !== 1) {
      report.skipped.push({ kind: 'row', name: moduleName, reason: 'ambiguous local rows' })
      continue
    }
    const localEntry = localBucket[0]
    const remoteEntry = remoteBucket[0]
    if (localEntry.enabled === remoteEntry.enabled) continue
    if (localEntry.patchId === null) {
      report.skipped.push({ kind: 'row', name: moduleName, reason: 'read-only' })
      continue
    }
    const result = await attempt(
      () => manager.setPluginEnabled(localEntry.entryId, remoteEntry.enabled),
      null,
    )
    if (result === null) {
      report.skipped.push({ kind: 'row', name: moduleName, reason: 'enable request failed' })
      continue
    }
    report.changed.push({
      kind: 'row',
      name: moduleName,
      from: localEntry.enabled,
      to: remoteEntry.enabled,
      application: result.application ?? 'unknown',
      restartReason: result.restartReason ?? null,
      error: result.error?.code ?? null,
    })
  }
  return report
}

async function applyData(env, remote) {
  const report = { ok: true, kind: 'data', changed: [], skipped: [], missing: [] }
  const editor = safeGet(env.ctx, 'configEditor')
  if (!editor || typeof editor.edit !== 'function') {
    report.ok = false
    report.error = 'configEditor unavailable'
    return report
  }
  for (const item of remote.data.entries ?? []) {
    const entryId = item.entryId
    if (typeof entryId !== 'string' || entryId === PLUGIN_ID) continue
    if (item.config === null || item.config === undefined) {
      report.skipped.push({ entryId, reason: item.sensitive === true ? 'sensitive entry on the peer' : 'no configuration' })
      continue
    }
    if (hasSecret(item.config)) {
      report.skipped.push({ entryId, reason: 'sensitive configuration' })
      continue
    }
    let configured
    try {
      configured = editor.configuration()
    } catch (error) {
      report.ok = false
      report.error = messageOf(error)
      return report
    }
    const row = (Array.isArray(configured) ? configured : []).find((candidate) => candidate?.entry?.options?.id === entryId)
    if (row === undefined) {
      report.missing.push({ entryId })
      continue
    }
    if (isDeepStrictEqual(row.override ?? {}, item.config)) {
      report.skipped.push({ entryId, reason: 'unchanged' })
      continue
    }
    try {
      await editor.edit(row.entry, () => cloneJson(item.config))
      report.changed.push({ entryId })
    } catch (error) {
      report.skipped.push({ entryId, reason: messageOf(error) })
    }
  }
  return report
}

// ------------------------------------------------------- peer HTTP transport

function tokenForPeer(env, peer) {
  if (env.config.token !== '') return env.config.token
  const key = typeof peer.id === 'string' && peer.id !== '' ? peer.id : peer.key
  const saved = env.state.peerTokens[key]
  return typeof saved === 'string' && saved !== '' ? saved : ''
}

function authorizedPeer(env, req, url) {
  const header = req.headers['x-lan-sync-token']
  const supplied = typeof header === 'string' && header !== '' ? header : url.searchParams.get('token') || ''
  const expected = env.token
  if (supplied === '' || expected === '') return false
  const suppliedBytes = Buffer.from(supplied, 'utf8')
  const expectedBytes = Buffer.from(expected, 'utf8')
  if (suppliedBytes.length !== expectedBytes.length) return false
  try {
    return timingSafeEqual(suppliedBytes, expectedBytes)
  } catch {
    return false
  }
}

function handlePeerRequest(env, req, res) {
  const url = new URL(req.url ?? '/', 'http://peer')
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return
  }
  if (url.pathname === `${PEER_PREFIX}/hello`) {
    if (req.method === 'HEAD') sendHead(res, 200)
    else sendJson(res, 200, { ok: true, api: PROTOCOL, node: nodeInfo(env) })
    return
  }
  if (url.pathname === `${PEER_PREFIX}/snapshot`) {
    if (!authorizedPeer(env, req, url)) {
      sendJson(res, 401, { ok: false, error: 'sync token required' })
      return
    }
    collectSnapshot(env).then(
      (snapshot) => sendJson(res, 200, { ok: true, api: PROTOCOL, ...snapshot }),
      (error) => sendJson(res, 500, { ok: false, error: messageOf(error) }),
    )
    return
  }
  sendJson(res, 404, { ok: false, error: 'not found' })
}

function httpGetJson(env, urlText, headers) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    let url
    try {
      url = new URL(urlText)
    } catch {
      finish({ ok: false, status: 0, error: 'invalid peer address' })
      return
    }
    let request
    try {
      request = httpRequest(
        {
          hostname: url.hostname.replace(/^\[(.*)\]$/, '$1'),
          port: url.port === '' ? 80 : Number(url.port),
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers: { accept: 'application/json', ...headers },
          timeout: env.config.timeoutMs,
        },
        (response) => {
          const chunks = []
          let size = 0
          response.on('data', (chunk) => {
            size += chunk.length
            if (size <= MAX_JSON_BYTES) chunks.push(chunk)
          })
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            let body
            try {
              body = text === '' ? undefined : JSON.parse(text)
            } catch {
              body = undefined
            }
            const status = response.statusCode ?? 0
            finish({
              ok: status >= 200 && status < 300 && body !== undefined,
              status,
              body,
              error: isObject(body) && typeof body.error === 'string' ? body.error : (status >= 200 && status < 300 ? 'invalid response' : `HTTP ${status}`),
            })
          })
          response.on('error', (error) => finish({ ok: false, status: 0, error: messageOf(error) }))
        },
      )
    } catch (error) {
      finish({ ok: false, status: 0, error: messageOf(error) })
      return
    }
    request.on('timeout', () => request.destroy(new Error('peer timed out')))
    request.on('error', (error) => finish({ ok: false, status: 0, error: messageOf(error) }))
    request.end()
  })
}

async function probePeer(env, peer) {
  const hello = await httpGetJson(env, `http://${peer.host}:${peer.port}${PEER_PREFIX}/hello`, {})
  if (!hello.ok || !isObject(hello.body?.node)) {
    peer.lastError = hello.error ?? 'unreachable'
    return false
  }
  adoptPeer(env, peer, hello.body.node)
  peer.lastSeen = Date.now()
  peer.lastError = null
  return true
}

function adoptPeer(env, peer, node) {
  if (!isObject(node)) return
  const id = typeof node.id === 'string' ? node.id : ''
  if (id !== '' && id === env.identity.id) {
    // A peer pointing back at this instance: drop it instead of showing self.
    env.peers.delete(peer.key)
    return
  }
  if (id !== '' && peer.id !== id) {
    for (const other of [...env.peers.values()]) {
      if (other !== peer && other.id === id) env.peers.delete(other.key)
    }
    env.peers.delete(peer.key)
    peer.key = id
    peer.id = id
    env.peers.set(peer.key, peer)
  }
  if (typeof node.name === 'string' && node.name !== '') peer.name = node.name
  if (typeof node.profile === 'string' && node.profile !== '') peer.profile = node.profile
  if (typeof node.hostname === 'string' && node.hostname !== '') peer.hostname = node.hostname
}

async function fetchPeerSnapshot(env, peer) {
  const token = tokenForPeer(env, peer)
  const headers = token === '' ? {} : { 'x-lan-sync-token': token }
  const response = await httpGetJson(env, `http://${peer.host}:${peer.port}${PEER_PREFIX}/snapshot`, headers)
  if (response.status === 401) {
    return { ok: false, code: 'token-required', error: 'sync token required' }
  }
  if (!response.ok || !isObject(response.body)) {
    peer.lastError = response.error ?? 'unreachable'
    return { ok: false, code: 'unreachable', error: peer.lastError }
  }
  peer.lastSeen = Date.now()
  peer.lastError = null
  if (isObject(response.body.node)) adoptPeer(env, peer, response.body.node)
  const snapshot = response.body
  if (!isObject(snapshot.inventory) || !Array.isArray(snapshot.inventory.bundles) || !Array.isArray(snapshot.inventory.entries)) {
    return { ok: false, code: 'unreachable', error: 'peer returned an incompatible snapshot' }
  }
  return {
    ok: true,
    snapshot: {
      node: isObject(snapshot.node) ? snapshot.node : nodeInfoFromPeer(peer),
      generatedAt: typeof snapshot.generatedAt === 'number' ? snapshot.generatedAt : Date.now(),
      inventory: snapshot.inventory,
      data: isObject(snapshot.data) ? snapshot.data : { available: false, entries: [] },
    },
  }
}

function nodeInfoFromPeer(peer) {
  return { id: peer.id ?? '', name: peer.name ?? `${peer.host}:${peer.port}`, profile: peer.profile ?? null }
}

// ---------------------------------------------------------------- discovery

function startDiscovery(env) {
  const socket = createSocket({ type: 'udp4', reuseAddr: true })
  let timer = null
  let closed = false

  const announce = (host, port) => {
    if (closed) return
    const payload = Buffer.from(JSON.stringify({
      t: 'lan-sync/announce',
      v: PROTOCOL,
      id: env.identity.id,
      name: env.identity.name,
      profile: env.identity.profile,
      port: env.config.port,
      host: env.identity.hostname,
      ts: Date.now(),
    }), 'utf8')
    try {
      socket.send(payload, port ?? env.config.discoveryPort, host ?? '255.255.255.255')
    } catch {
      /* a network without broadcast support still works with manual peers */
    }
  }

  const announceEverywhere = () => {
    for (const address of broadcastAddresses()) announce(address)
    for (const peer of env.peers.values()) {
      if (typeof peer.host === 'string' && peer.host !== '') announce(peer.host)
    }
  }

  socket.on('error', (error) => {
    env.discovery.listening = false
    env.discovery.error = messageOf(error)
  })
  socket.on('message', (buffer, rinfo) => {
    let message
    try {
      message = JSON.parse(buffer.toString('utf8'))
    } catch {
      return
    }
    if (!isObject(message) || message.v !== PROTOCOL) return
    if (message.t === 'lan-sync/probe') {
      announce(rinfo.address, rinfo.port)
      return
    }
    if (message.t !== 'lan-sync/announce') return
    if (typeof message.id !== 'string' || message.id === '' || message.id === env.identity.id) return
    const port = Number(message.port)
    if (!Number.isFinite(port) || port < 1 || port > 65535) return
    const peer = upsertPeer(env, {
      id: message.id,
      host: rinfo.address,
      port,
      name: typeof message.name === 'string' ? message.name : undefined,
      profile: typeof message.profile === 'string' ? message.profile : undefined,
      hostname: typeof message.host === 'string' ? message.host : undefined,
      source: 'discovered',
    })
    if (peer !== null) peer.lastSeen = Date.now()
  })
  socket.bind(env.config.discoveryPort, () => {
    if (closed) return
    env.discovery.listening = true
    env.discovery.error = null
    try {
      socket.setBroadcast(true)
    } catch (error) {
      env.discovery.error = messageOf(error)
    }
    announceEverywhere()
    timer = setInterval(announceEverywhere, env.config.announceMs)
    if (typeof timer.unref === 'function') timer.unref()
  })

  return () => {
    closed = true
    if (timer !== null) clearInterval(timer)
    try {
      socket.close()
    } catch {
      /* already closed */
    }
  }
}

function upsertPeer(env, info) {
  const id = typeof info.id === 'string' && info.id !== '' ? info.id : ''
  let peer = id !== '' ? env.peers.get(id) : undefined
  if (peer === undefined) {
    for (const candidate of env.peers.values()) {
      if (candidate.host === info.host && candidate.port === info.port) {
        peer = candidate
        break
      }
    }
  }
  if (peer === undefined) {
    const key = id !== '' ? id : `${info.host}:${info.port}`
    peer = {
      key,
      id: id === '' ? null : id,
      name: info.name ?? `${info.host}:${info.port}`,
      host: info.host,
      port: info.port,
      profile: info.profile ?? null,
      hostname: info.hostname ?? null,
      source: info.source ?? 'discovered',
      lastSeen: 0,
      lastError: null,
    }
    env.peers.set(key, peer)
  }
  if (id !== '' && peer.key !== id) {
    env.peers.delete(peer.key)
    peer.key = id
    peer.id = id
    env.peers.set(id, peer)
  }
  peer.host = info.host
  peer.port = info.port
  if (typeof info.name === 'string' && info.name !== '') peer.name = info.name
  if (typeof info.profile === 'string' && info.profile !== '') peer.profile = info.profile
  if (typeof info.hostname === 'string' && info.hostname !== '') peer.hostname = info.hostname
  if (info.source === 'manual') peer.source = 'manual'
  if (typeof info.lastSeen === 'number') peer.lastSeen = info.lastSeen
  return peer
}

function listPeers(env) {
  const now = Date.now()
  return [...env.peers.values()]
    .filter((peer) => typeof peer.host === 'string' && peer.host !== '' && Number.isFinite(peer.port))
    .map((peer) => ({
      key: peer.key,
      id: peer.id ?? null,
      name: peer.name ?? `${peer.host}:${peer.port}`,
      hostname: peer.hostname ?? null,
      host: peer.host,
      port: peer.port,
      profile: peer.profile ?? null,
      source: peer.source,
      lastSeen: peer.lastSeen ?? 0,
      online: (peer.lastSeen ?? 0) > 0 && now - (peer.lastSeen ?? 0) < env.config.peerTtlMs,
      tokenSet: tokenForPeer(env, peer) !== '',
      lastError: peer.lastError ?? null,
    }))
    .sort((left, right) => Number(right.online) - Number(left.online) || left.name.localeCompare(right.name))
}

function rememberManualPeers(env) {
  env.state.manualPeers = [...env.peers.values()]
    .filter((peer) => peer.source === 'manual')
    .map((peer) => ({ host: peer.host, port: peer.port }))
  env.persist()
}

// ------------------------------------------------------------------ UI API

function registerUiApi(env) {
  const route = {
    kind: 'prefix',
    path: API_PREFIX,
    handler: (req, res) => {
      handleUiRequest(env, req, res).catch((error) => {
        sendJson(res, 500, { ok: false, error: messageOf(error) })
      })
    },
  }
  const dispose = env.ctx.webServer.register(route)
  return typeof dispose === 'function' ? dispose : () => {}
}

async function handleUiRequest(env, req, res) {
  if (!sameOriginLocal(req)) {
    sendJson(res, 403, { ok: false, error: 'forbidden origin' })
    return
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const action = url.pathname.slice(API_PREFIX.length).replace(/^\/+/, '')
  const method = req.method ?? 'GET'

  if (action === 'status' && method === 'GET') {
    // The page polls with light=1: peers and service state only, no snapshot
    // collection (which reads the profile and every bundle manifest).
    const light = url.searchParams.get('light') === '1'
    const snapshot = light ? null : await collectSnapshot(env)
    sendJson(res, 200, statusPayload(env, snapshot))
    return
  }
  if (action === 'scan' && method === 'POST') {
    for (const peer of env.peers.values()) {
      if (peer.source === 'manual' || (peer.lastSeen ?? 0) === 0) await probePeer(env, peer)
    }
    sendJson(res, 200, { ok: true, peers: listPeers(env) })
    return
  }
  if (action === 'peers' && method === 'POST') {
    const body = await readJsonBody(req).catch(() => null)
    if (!isObject(body)) {
      sendJson(res, 400, { ok: false, error: 'invalid body' })
      return
    }
    await handlePeerAction(env, body, res)
    return
  }
  if (action === 'compare' && method === 'POST') {
    const body = await readJsonBody(req).catch(() => null)
    const peer = isObject(body) ? findPeer(env, body.key) : undefined
    if (!isObject(body) || peer === undefined) {
      sendJson(res, 404, { ok: false, error: 'unknown peer' })
      return
    }
    const fetched = await fetchPeerSnapshot(env, peer)
    if (!fetched.ok) {
      sendJson(res, 200, { ok: false, code: fetched.code, error: fetched.error, peers: listPeers(env) })
      return
    }
    const local = await collectSnapshot(env)
    const diff = diffSnapshots(local, fetched.snapshot)
    sendJson(res, 200, {
      ok: true,
      peer: listPeers(env).find((candidate) => candidate.key === peer.key) ?? null,
      remote: {
        node: fetched.snapshot.node,
        generatedAt: fetched.snapshot.generatedAt,
        counts: {
          bundles: fetched.snapshot.inventory.bundles.length,
          entries: fetched.snapshot.inventory.entries.length,
          dataEntries: fetched.snapshot.data.entries.length,
          dataAvailable: fetched.snapshot.data.available === true,
        },
      },
      diff,
      actionable: activeDiffSummary(diff),
    })
    return
  }
  if (action === 'apply' && method === 'POST') {
    const body = await readJsonBody(req).catch(() => null)
    const peer = isObject(body) ? findPeer(env, body.key) : undefined
    const target = isObject(body) ? body.target : undefined
    if (!isObject(body) || peer === undefined) {
      sendJson(res, 404, { ok: false, error: 'unknown peer' })
      return
    }
    if (target !== 'inventory' && target !== 'data') {
      sendJson(res, 400, { ok: false, error: 'unknown target' })
      return
    }
    const fetched = await fetchPeerSnapshot(env, peer)
    if (!fetched.ok) {
      sendJson(res, 200, { ok: false, code: fetched.code, error: fetched.error, peers: listPeers(env) })
      return
    }
    const report = target === 'inventory'
      ? await applyInventory(env, fetched.snapshot)
      : await applyData(env, fetched.snapshot)
    const local = await collectSnapshot(env)
    sendJson(res, 200, {
      ok: true,
      target,
      report,
      peers: listPeers(env),
      local: statusPayload(env, local).local,
    })
    return
  }
  sendJson(res, 404, { ok: false, error: 'unknown action' })
}

async function handlePeerAction(env, body, res) {
  const op = body.op
  if (op === 'add') {
    const host = typeof body.host === 'string' ? body.host.trim() : ''
    const port = Number(body.port)
    if (host === '' || !/^[A-Za-z0-9_.:\-\[\]]+$/.test(host)) {
      sendJson(res, 400, { ok: false, error: 'invalid host' })
      return
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      sendJson(res, 400, { ok: false, error: 'invalid port' })
      return
    }
    const peer = upsertPeer(env, { host, port, name: `${host}:${port}`, source: 'manual', lastSeen: 0 })
    rememberManualPeers(env)
    await probePeer(env, peer)
    sendJson(res, 200, { ok: true, peers: listPeers(env) })
    return
  }
  if (op === 'remove') {
    const key = typeof body.key === 'string' ? body.key : ''
    if (env.peers.delete(key)) rememberManualPeers(env)
    sendJson(res, 200, { ok: true, peers: listPeers(env) })
    return
  }
  if (op === 'token') {
    const peer = findPeer(env, body.key)
    const token = typeof body.token === 'string' ? body.token.trim() : ''
    if (peer === undefined) {
      sendJson(res, 404, { ok: false, error: 'unknown peer' })
      return
    }
    const id = peer.id ?? peer.key
    if (token === '') delete env.state.peerTokens[id]
    else env.state.peerTokens[id] = token
    env.persist()
    sendJson(res, 200, { ok: true, peers: listPeers(env) })
    return
  }
  sendJson(res, 400, { ok: false, error: 'unknown operation' })
}

function findPeer(env, key) {
  if (typeof key !== 'string' || key === '') return undefined
  return env.peers.get(key)
}

function statusPayload(env, snapshot) {
  return {
    ok: true,
    api: PROTOCOL,
    plugin: { name: PLUGIN_MODULE, version: PLUGIN_VERSION },
    node: nodeInfo(env),
    config: {
      port: env.config.port,
      discoveryPort: env.config.discoveryPort,
      announceMs: env.config.announceMs,
      peerTtlMs: env.config.peerTtlMs,
      includeSensitive: env.config.includeSensitive,
      tokenConfigured: env.config.token !== '',
    },
    token: env.token,
    bridge: { ...env.bridge },
    discovery: { ...env.discovery },
    peers: listPeers(env),
    local: snapshot === null ? null : {
      bundles: snapshot.inventory.bundles.length,
      entries: snapshot.inventory.entries.length,
      dataEntries: snapshot.data.entries.length,
      dataAvailable: snapshot.data.available === true,
      generatedAt: snapshot.generatedAt,
    },
  }
}

// -------------------------------------------------------------------- apply

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const paths = statePaths(ctx)
  const state = readState(paths)
  const profile = safeGet(ctx, 'profileContext')
  const profileName = profile && typeof profile.dir === 'string' ? basename(profile.dir) : 'default'
  const log = (level, message) => {
    try {
      ctx.logger?.[level]?.(`lan-sync: ${message}`)
    } catch {
      /* logging is best-effort */
    }
  }

  if (state.nodeId === '') {
    state.nodeId = randomBytes(8).toString('hex')
    writeState(paths, state)
  }
  if (state.token === '') {
    state.token = randomBytes(18).toString('hex')
    writeState(paths, state)
  }

  const env = {
    ctx,
    config,
    state,
    paths,
    token: config.token !== '' ? config.token : state.token,
    identity: {
      id: state.nodeId,
      name: config.displayName !== '' ? config.displayName : osHostname(),
      hostname: osHostname(),
      profile: profileName,
    },
    peers: new Map(),
    bridge: { listening: false, port: config.port, error: null },
    discovery: { listening: false, port: config.discoveryPort, error: null },
    startedAt: Date.now(),
    persistTimer: null,
  }
  env.persist = () => {
    if (env.persistTimer !== null) clearTimeout(env.persistTimer)
    env.persistTimer = setTimeout(() => {
      env.persistTimer = null
      writeState(paths, { ...state, manualPeers: state.manualPeers })
    }, 250)
    if (typeof env.persistTimer.unref === 'function') env.persistTimer.unref()
  }

  for (const saved of state.manualPeers) {
    const host = typeof saved.host === 'string' ? saved.host : ''
    const port = Number(saved.port)
    if (host === '' || !Number.isInteger(port)) continue
    upsertPeer(env, { host, port, name: `${host}:${port}`, source: 'manual', lastSeen: 0 })
  }

  ctx.effect(() => {
    const disposers = []

    disposers.push(registerUiApi(env))

    const server = createHttpServer((req, res) => {
      try {
        handlePeerRequest(env, req, res)
      } catch (error) {
        sendJson(res, 500, { ok: false, error: messageOf(error) })
      }
    })
    server.on('error', (error) => {
      env.bridge.listening = false
      env.bridge.error = messageOf(error)
      log('warn', `peer API failed on port ${config.port}: ${messageOf(error)}`)
    })
    server.listen(config.port, '0.0.0.0', () => {
      env.bridge.listening = true
      env.bridge.error = null
      log('info', `peer API listening on 0.0.0.0:${config.port}`)
    })
    disposers.push(() => {
      try {
        server.close()
      } catch {
        /* already closed */
      }
    })

    disposers.push(startDiscovery(env))

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          log('warn', `cleanup failed: ${messageOf(error)}`)
        }
      }
      if (env.persistTimer !== null) {
        clearTimeout(env.persistTimer)
        env.persistTimer = null
        try {
          writeState(paths, state)
        } catch {
          /* best effort on shutdown */
        }
      }
    }
  })

  log('info', `node "${env.identity.name}" (${env.identity.id}) ready on port ${config.port}, discovery ${config.discoveryPort}`)
}

export default { name, inject, apply }