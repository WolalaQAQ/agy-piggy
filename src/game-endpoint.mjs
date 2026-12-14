// @ts-check
/** 官方 dsh-piggy 本机工作事件 HTTP 客户端。 */
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { Agent, request } from 'node:http'
import { join } from 'node:path'
import { WORK_EVENT_SOURCE } from './protocol.mjs'
import { verifyPrivateWorkFileAsync } from './work-files.mjs'

const JSON_LIMIT = 1024
const BATCH_RESPONSE_LIMIT = 262144
const DEFAULT_REQUEST_MS = 10000
const DEFAULT_HEALTH_MS = 5000

const sharedAgent = new Agent({ keepAlive: true, maxSockets: 2, keepAliveMsecs: 5000 })

/** 释放空闲回环连接，确保短生命周期 --flush 进程立刻退出。 */
export function closeEndpointAgent() {
  sharedAgent.destroy()
}

/** @typedef {{directory: string, port: number, token: string}} GameEndpoint */

/** @param {string} directory @param {Record<string, string>} [verifiedCache] @returns {Promise<GameEndpoint>} */
async function readEndpointFile(directory, verifiedCache) {
  const filePath = join(directory, 'endpoint.json')
  const stat = await lstat(filePath)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > JSON_LIMIT) {
    throw new Error('invalid game endpoint discovery')
  }
  await verifyPrivateWorkFileAsync(filePath, verifiedCache)
  const file = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  let value
  try {
    const data = Buffer.alloc(JSON_LIMIT + 1)
    const { bytesRead } = await file.read(data, 0, data.length, 0)
    if (bytesRead > JSON_LIMIT) throw new Error('invalid game endpoint discovery')
    value = JSON.parse(data.subarray(0, bytesRead).toString('utf8'))
  } finally {
    await file.close()
  }
  if (!value || value.version !== 1 || value.role !== 'piggy-work-events' || !Number.isInteger(value.port) ||
      value.port < 1 || value.port > 65535 || typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token)) {
    throw new Error('invalid game endpoint discovery')
  }
  return { directory, port: value.port, token: value.token }
}

/**
 * 按候选顺序发现有效的游戏工作接口；目录不存在时继续查下一候选，若均未就绪返回 null。
 * @param {string[]} directories
 * @param {Record<string, string>} [verifiedCache]
 * @returns {Promise<GameEndpoint | null>}
 */
export async function discoverEndpoint(directories, verifiedCache) {
  for (const directory of directories) {
    try {
      return await readEndpointFile(directory, verifiedCache)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue
      throw error
    }
  }
  return null
}

/** @param {string | string[] | undefined} headerValue */
function parseRetryAfterMs(headerValue) {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue
  const parsed = Number.parseInt(String(raw ?? '').trim(), 10)
  const seconds = Number.isFinite(parsed) && parsed > 0 ? Math.min(3600, parsed) : 60
  return seconds * 1000
}

/**
 * @param {GameEndpoint} endpoint
 * @param {'GET'|'POST'} method
 * @param {string} path
 * @param {string | null} payload
 * @param {number} responseLimit
 * @param {number} timeoutMs
 */
function requestJson(endpoint, method, path, payload, responseLimit, timeoutMs) {
  /** @type {Record<string, string | number>} */
  const headers = { authorization: `Bearer ${endpoint.token}` }
  if (payload !== null) {
    headers['content-type'] = 'application/json'
    headers['content-length'] = Buffer.byteLength(payload)
  }
  let deadline
  return new Promise((resolvePromise, reject) => {
    const req = request({
      hostname: '127.0.0.1',
      port: endpoint.port,
      path,
      method,
      agent: sharedAgent,
      maxHeaderSize: 4096,
      headers,
    }, response => {
      const chunks = []
      let size = 0
      response.on('data', chunk => {
        size += chunk.length
        if (size > responseLimit) { req.destroy(new Error('invalid game response')); return }
        chunks.push(chunk)
      })
      response.on('error', reject)
      response.on('end', () => {
        const status = response.statusCode ?? 0
        if (status === 429) {
          const retryAfterMs = parseRetryAfterMs(response.headers['retry-after'])
          return reject(Object.assign(new Error('game rate limited'), { status: 429, retryAfterMs }))
        }
        if (status !== 200) {
          return reject(Object.assign(new Error(`game status ${status}`), { status }))
        }
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers['content-type'] ?? '') || !value) {
            throw new Error('invalid game response')
          }
          resolvePromise(value)
        } catch {
          reject(new Error('invalid game response'))
        }
      })
    })
    deadline = setTimeout(() => req.destroy(new Error('game timeout')), timeoutMs)
    req.once('close', () => clearTimeout(deadline))
    req.on('error', reject)
    if (payload !== null) req.end(payload)
    else req.end()
  }).finally(() => clearTimeout(deadline))
}

/**
 * 只读健康检查。
 * @param {GameEndpoint} endpoint
 * @param {number} [timeoutMs]
 */
export async function checkHealth(endpoint, timeoutMs = DEFAULT_HEALTH_MS) {
  const value = await requestJson(endpoint, 'GET', '/health', null, JSON_LIMIT, timeoutMs)
  if (value.ok !== true || value.role !== 'piggy-work-events') {
    throw new Error('invalid game response')
  }
  return value
}

/**
 * 兼容旧版 dsh-piggy（status 字段）与新版 Rust piggy（accepted/duplicate 字段）。
 * @param {any} value
 */
function normalizeSuccess(value) {
  if (!value || value.ok !== true) {
    throw new Error('invalid game response')
  }
  if (['applied', 'duplicate', 'ignored'].includes(value.status)) {
    return {
      ...value,
      disposition: value.disposition === 'ignored' ? 'ignored' : 'applied',
    }
  }
  if (typeof value.accepted === 'boolean' && typeof value.duplicate === 'boolean') {
    return {
      ...value,
      status: value.duplicate ? 'duplicate' : 'applied',
      disposition: 'applied',
    }
  }
  throw new Error('invalid game response')
}

/**
 * 向游戏提交单条工作事件。
 * @param {GameEndpoint} endpoint
 * @param {import('./protocol.mjs').WorkEvent} event
 * @param {{timeoutMs?: number}} [options]
 */
export async function postWorkEvent(endpoint, event, options = {}) {
  const payload = JSON.stringify({
    version: 1,
    source: WORK_EVENT_SOURCE,
    id: event.id,
    type: event.type,
    at: event.at,
  })
  const value = await requestJson(endpoint, 'POST', '/events', payload, JSON_LIMIT, options.timeoutMs ?? DEFAULT_REQUEST_MS)
  return normalizeSuccess(value)
}

/**
 * 向支持批量协议的游戏一次提交多条工作事件，返回逐条确认结果数组。
 * @param {GameEndpoint} endpoint
 * @param {import('./protocol.mjs').WorkEvent[]} events
 * @param {{timeoutMs?: number}} [options]
 */
export async function postWorkEventsBatch(endpoint, events, options = {}) {
  const payload = JSON.stringify({
    version: 1,
    events: events.map(event => ({
      version: 1,
      source: WORK_EVENT_SOURCE,
      id: event.id,
      type: event.type,
      at: event.at,
    })),
  })
  const value = await requestJson(endpoint, 'POST', '/events/batch', payload, BATCH_RESPONSE_LIMIT, options.timeoutMs ?? DEFAULT_REQUEST_MS)
  if (value.ok !== true || !Array.isArray(value.results) || value.results.length !== events.length) {
    throw new Error('invalid game response')
  }
  return value.results.map(item => (item && item.ok === true ? normalizeSuccess(item) : item))
}
