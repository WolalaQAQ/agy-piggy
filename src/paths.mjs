// @ts-check
/** 插件数据目录、可选配置与官方游戏 work-endpoint 自动发现路径解析。 */
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path'

const MAX_CONFIG_BYTES = 65536
const MAX_DISCOVERY_META_BYTES = 4096

/** @typedef {{platform?:string,env?:NodeJS.ProcessEnv,home?:string}} PlatformOptions */
/** @typedef {{enabled:boolean,directory?:string,gameDirectory?:string}} PluginConfig */

/** 规范化绝对路径，并在 Windows 上剥离 Rust canonicalize 产生的 \\?\ 扩展前缀。
 * @param {unknown} value
 * @param {string} [platform]
 * @returns {string | undefined}
 */
export function normalizeAbsPath(value, platform = process.platform) {
  if (typeof value !== 'string') return undefined
  let candidate = value.trim()
  if (!candidate || candidate.includes('\0')) return undefined
  const pathApi = platform === 'win32' ? win32 : posix
  if (platform === 'win32') {
    if (/^\\\\\?\\UNC\\/i.test(candidate)) {
      candidate = `\\\\${candidate.slice(8)}`
    } else if (/^\\\\\?\\[A-Za-z]:[\\/]/.test(candidate)) {
      candidate = candidate.slice(4)
    } else if (/^\\\\[?.]\\/.test(candidate)) {
      return undefined
    }
  }
  if (!pathApi.isAbsolute(candidate)) return undefined
  return pathApi.resolve(candidate)
}

/** @param {string} filePath @param {number} maxBytes @returns {any} */
function readSmallJsonSync(filePath, maxBytes) {
  try {
    const stat = lstatSync(filePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) return null
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

/** @param {string} name @param {PlatformOptions} options */
function configurationDirectory(name, options) {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), name)
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', name)
  const xdgConfig = normalizeAbsPath(env.XDG_CONFIG_HOME, platform)
  return join(xdgConfig || join(home, '.config'), name)
}

/** @param {string} name @param {PlatformOptions} options */
function localDataDirectory(name, options) {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const base = normalizeAbsPath(env.LOCALAPPDATA, 'win32') || join(home, 'AppData', 'Local')
  return join(base, name)
}

/** @param {string} pluginRoot @returns {PluginConfig} */
export function loadPluginConfig(pluginRoot) {
  const raw = readSmallJsonSync(join(pluginRoot, 'config.json'), MAX_CONFIG_BYTES)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { enabled: true }
  const directory = normalizeAbsPath(raw.directory)
  const gameDirectory = normalizeAbsPath(raw.gameDirectory)
  return {
    enabled: raw.enabled !== false,
    ...(directory ? { directory } : {}),
    ...(gameDirectory ? { gameDirectory } : {}),
  }
}

/** @param {PlatformOptions & {directory?:string}} [options] */
export function resolveDataDirectory(options = {}) {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const explicit = normalizeAbsPath(options.directory, platform) || normalizeAbsPath(env.AGY_PIGGY_DATA_DIR, platform)
  if (explicit) return explicit
  const pluginData = normalizeAbsPath(env.PLUGIN_DATA, platform)
  if (pluginData) return pluginData
  return configurationDirectory('agy-piggy-plugin', options)
}

/**
 * 解析并校验 userData 下的独立完整档选择文件（只读）与默认 work-endpoint。
 * @param {string} userDataDir
 * @param {string} [platform]
 * @returns {string[]}
 */
function expandUserData(userDataDir, platform = process.platform) {
  const resolvedRoot = resolve(userDataDir)
  const result = []
  const selection = readSmallJsonSync(join(resolvedRoot, 'owner-archive-selection.json'), MAX_DISCOVERY_META_BYTES)
  if (selection && typeof selection === 'object' && selection.version === 1 && selection.active && typeof selection.active === 'object') {
    const docPath = normalizeAbsPath(selection.active.ownerDocumentPath, platform)
    if (docPath) {
      const archiveRoot = join(resolvedRoot, 'owner-archives')
      const rel = relative(archiveRoot, docPath)
      const segments = rel.split(sep)
      if (rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) &&
          !segments.includes('..') && segments.at(-1) === 'owner-document.json') {
        result.push(`${docPath}.work-events`)
      }
    }
  }
  result.push(join(resolvedRoot, 'work-endpoint'))
  return result
}

/**
 * 返回按优先级排序且去重后的游戏工作接口目录候选列表。
 * @param {PlatformOptions & {gameDirectory?:string}} [options]
 * @returns {string[]}
 */
export function resolveGameDirectories(options = {}) {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform

  const explicit = normalizeAbsPath(options.gameDirectory, platform) || normalizeAbsPath(env.AGY_PIGGY_GAME_ENDPOINT, platform)
  if (explicit) return [explicit]

  /** @type {string[]} */
  const candidates = []
  const seen = new Set()
  const pushUnique = dir => {
    const resolved = resolve(dir)
    const key = platform === 'win32' ? resolved.toLowerCase() : resolved
    if (!seen.has(key)) {
      seen.add(key)
      candidates.push(resolved)
    }
  }

  const ownerDocCfgPath = normalizeAbsPath(env.PIGGY_OWNER_DOCUMENT_CONFIG, platform)
  if (ownerDocCfgPath) {
    const cfg = readSmallJsonSync(ownerDocCfgPath, MAX_DISCOVERY_META_BYTES)
    const docPath = normalizeAbsPath(cfg?.ownerDocumentPath, platform)
    if (docPath) pushUnique(`${docPath}.work-events`)
  }

  const piggyUserData = normalizeAbsPath(env.PIGGY_USERDATA, platform)
  if (piggyUserData) {
    for (const dir of expandUserData(piggyUserData, platform)) pushUnique(dir)
    return candidates
  }

  const dshHomes = [normalizeAbsPath(env.DSH_HOME, platform), normalizeAbsPath(join(home, '.dsh'), platform)].filter(Boolean)
  for (const dshHome of dshHomes) {
    const marker = readSmallJsonSync(join(/** @type {string} */ (dshHome), 'dsh-piggy', 'desktop-app.json'), MAX_DISCOVERY_META_BYTES)
    if (marker && typeof marker === 'object' && marker.version === 1 && marker.external?.enabled !== false) {
      const workDir = normalizeAbsPath(marker.external?.workEndpointDir, platform)
      if (workDir) pushUnique(workDir)
    }
  }

  if (platform === 'win32') {
    for (const dir of expandUserData(localDataDirectory('Piggy', options), platform)) pushUnique(dir)
  }

  const xdgData = normalizeAbsPath(env.XDG_DATA_HOME, platform)
  const piggyDir = platform === 'linux'
    ? join(xdgData || join(home, '.local', 'share'), 'piggy')
    : configurationDirectory('piggy', options)
  for (const dir of expandUserData(piggyDir, platform)) pushUnique(dir)

  for (const legacyName of ['dsh-piggy', 'dsh-piggy-desktop']) {
    for (const dir of expandUserData(configurationDirectory(legacyName, options), platform)) pushUnique(dir)
  }

  return candidates
}
