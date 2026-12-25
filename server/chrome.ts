import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Browser } from 'playwright-core'

/** Flags for headless rendering: GPU when there is one, SwiftShader (CPU WebGL) when not. */
export const CHROME_ARGS = ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader']

export type ChromeSource = 'UNICALI_CHROME' | 'chrome' | 'bundled'

export interface ChromeLocation {
  /** Which rule picked it, in the renderer's order: UNICALI_CHROME, Google Chrome, Playwright's Chromium. */
  source: ChromeSource | null
  path: string | null
  /** Why the chosen or required browser cannot be used (null = looks usable). */
  problem: string | null
}

/**
 * Where Playwright looks for the stable "chrome" channel. Mirrors playwright-core's own lookup
 * so the doctor can say which binary the renderer will get without launching anything.
 */
export function chromeChannelPaths(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'linux') return ['/opt/google/chrome/chrome']
  if (platform === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  if (platform === 'win32') {
    return [env.LOCALAPPDATA, env.PROGRAMFILES, env['PROGRAMFILES(X86)']]
      .filter((d): d is string => !!d)
      .map((d) => join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  }
  return []
}

function executableProblem(path: string): string | null {
  if (!existsSync(path)) return `${path} does not exist`
  if (statSync(path).isDirectory()) return `${path} is a directory, not an executable`
  if (process.platform !== 'win32') {
    try {
      accessSync(path, constants.X_OK)
    } catch {
      return `${path} is not executable`
    }
  }
  return null
}

/** The browser the renderer will launch, decided the same way `launchChrome` does, without launching it. */
export function locateChrome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): ChromeLocation {
  const explicit = env.UNICALI_CHROME
  if (explicit) return { source: 'UNICALI_CHROME', path: explicit, problem: executableProblem(explicit) }
  const channel = chromeChannelPaths(platform, env).find((p) => existsSync(p))
  if (channel) return { source: 'chrome', path: channel, problem: executableProblem(channel) }
  const bundled = chromium.executablePath()
  if (bundled && existsSync(bundled)) return { source: 'bundled', path: bundled, problem: executableProblem(bundled) }
  return { source: null, path: null, problem: 'No Google Chrome and no Playwright Chromium found' }
}

/**
 * Launches the headless browser used for render/export: UNICALI_CHROME when set, else the
 * installed Google Chrome, else Playwright's bundled Chromium.
 */
export async function launchChrome(): Promise<Browser> {
  const explicit = process.env.UNICALI_CHROME
  if (explicit) return chromium.launch({ executablePath: explicit, headless: true, args: CHROME_ARGS })
  try {
    // Real Chrome ships the proprietary H.264 encoder that MP4 export needs.
    return await chromium.launch({ channel: 'chrome', headless: true, args: CHROME_ARGS })
  } catch {
    const bundled = chromium.executablePath()
    if (bundled && existsSync(bundled)) return chromium.launch({ headless: true, args: CHROME_ARGS })
    throw new Error('No Chrome found. Install Google Chrome, or set UNICALI_CHROME to a Chromium executable.')
  }
}
