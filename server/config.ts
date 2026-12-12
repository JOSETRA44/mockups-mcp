import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Repository root (server/ lives one level below it). */
export const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** package.json is the single source of the version reported by /api/health and the MCP server. */
export const VERSION: string = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')).version

export interface ServerConfig {
  host: string
  port: number
  /** Where projects, assets and renders are stored. */
  home: string
  /** Serve the editor through Vite (HMR, always fresh) instead of the built dist/. */
  dev: boolean
}

export function loadConfig(overrides: Partial<Omit<ServerConfig, 'host'>> = {}): ServerConfig {
  return {
    port: Number(process.env.UNICALI_PORT ?? 5299),
    home: resolve(process.env.UNICALI_HOME ?? join(homedir(), 'UnicaliMockups')),
    dev: process.env.UNICALI_DEV === '1',
    // Ignore explicit `undefined`s so optional CLI flags fall back to the defaults.
    ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)),
    // Loopback only, and last so no override can change it: the API reads and writes local
    // files and drives devices, so it must never be reachable from another machine.
    host: '127.0.0.1',
  }
}

export const baseUrl = (c: Pick<ServerConfig, 'host' | 'port'>) => `http://${c.host}:${c.port}`
