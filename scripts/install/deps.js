import { exec as execCb, spawnSync } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'

export function isChromiumInstalled() {
  // Playwright does not expose a cheap local probe; treat skip env as "handled".
  if (
    process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD === '1' ||
    process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD === 'true'
  ) {
    return true
  }
  return false
}

function execCommand(command, opts = {}) {
  return new Promise((res) => {
    execCb(command, { timeout: 300_000, ...opts }, (error, stdout, stderr) => {
      res({ ok: !error, stdout: stdout || '', stderr: stderr || '', error })
    })
  })
}

/**
 * npm install -g --ignore-scripts leaves empty node_modules/* placeholders for
 * hoisted deps (openai, @anthropic-ai/sdk, …). Run npm install in packageRoot
 * to materialize the real packages without re-running lifecycle scripts.
 */
export async function repairPackageDependencies(packageRoot, { ui, quiet = false } = {}) {
  if (
    process.env.GSD_SKIP_DEP_REPAIR === '1' ||
    process.env.GSD_SKIP_DEP_REPAIR === 'true'
  ) {
    if (!quiet) {
      ui?.skip?.('Dependencies', 'skipped by GSD_SKIP_DEP_REPAIR')
    }
    return
  }

  const pkgJson = join(packageRoot, 'package.json')
  if (!existsSync(pkgJson)) return

  const stop = quiet ? undefined : ui?.start?.('Installing dependencies...')
  const result = await execCommand('npm install --ignore-scripts', { cwd: packageRoot })
  stop?.()

  if (!result.ok) {
    const output = (result.stderr + '\n' + result.stdout).trim()
    const meaningful = output.split('\n')
      .filter((line) => !line.includes('npm warn') && !line.includes('npm WARN') && line.trim())
      .slice(-3)
      .join('; ')
    ui?.warn?.('Dependencies', meaningful || 'npm install failed')
    // On the postinstall path `ui` is null, so the line above is a no-op and the
    // failure would be completely silent — the package then crashes on first run
    // with ERR_MODULE_NOT_FOUND. Always emit an unconditional warning to stderr
    // so an offline/proxy/cert failure is visible at install time.
    if (!ui) {
      console.warn(
        `[gsd] WARNING: failed to materialize runtime dependencies (${meaningful || 'npm install failed'}).\n` +
        `[gsd] The CLI may fail to start. Re-run with network access, or run \`npm install --ignore-scripts\` inside the gsd-pi package directory.`,
      )
    }
    return
  }

  if (!quiet) {
    ui?.step?.('Dependencies', 'installed')
  }
}

export function linkWorkspacePackages(packageRoot, ui) {
  const scriptPath = join(packageRoot, 'scripts', 'link-workspace-packages.cjs')
  if (!existsSync(scriptPath)) return

  try {
    const result = spawnSync(process.execPath, [scriptPath], {
      cwd: packageRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    })

    if (result.status === 0 && ui) {
      const stderr = (result.stderr || '').toString()
      const linked = stderr.match(/Linked (\d+)/)?.[1]
      const copied = stderr.match(/Copied (\d+)/)?.[1]
      if (linked || copied) {
        const parts = []
        if (linked) parts.push(`${linked} linked`)
        if (copied) parts.push(`${copied} copied`)
        ui.step('Workspace packages', parts.join(', '))
      } else {
        ui.step('Workspace packages', 'up to date')
      }
    }
  } catch { /* non-fatal */ }
}

export async function installChromium({ skip, ui, verifyOnly = false }) {
  if (skip) {
    ui?.skip('Chromium', 'skipped')
    return
  }

  if (verifyOnly && isChromiumInstalled()) {
    ui?.step('Chromium', 'up to date')
    return
  }

  const stop = ui?.start('Installing Chromium...')
  try {
    const result = await execCommand('npx playwright install chromium')
    stop?.()

    if (!result.ok) {
      const output = (result.stderr + '\n' + result.stdout).trim()
      const meaningful = output.split('\n')
        .filter(l => !l.includes('npm warn') && !l.includes('npm WARN') && l.trim())
        .slice(-3)
        .join('; ')
      ui?.warn('Chromium', meaningful || 'install failed — run npx playwright install chromium')
      return
    }

    ui?.step('Chromium installed', 'Playwright')
  } catch (err) {
    stop?.()
    ui?.warn('Chromium', err.message)
  }
}

export async function runPostinstallDeps(packageRoot, { skipChromium, quiet = true }) {
  const ui = quiet ? null : createPlainUi()
  await repairPackageDependencies(packageRoot, { ui, quiet })
  linkWorkspacePackages(packageRoot, ui)
  await installChromium({ skip: skipChromium, ui })
}

export async function runInteractiveDeps(packageRoot, {
  skipChromium,
  ui,
  verifyOnly = false,
  promptChromium,
}) {
  await repairPackageDependencies(packageRoot, { ui, quiet: false })
  linkWorkspacePackages(packageRoot, ui)

  let installChromiumFlag = skipChromium
  if (!skipChromium && promptChromium) {
    installChromiumFlag = !(await promptChromium())
  }

  await installChromium({ skip: installChromiumFlag, ui, verifyOnly: verifyOnly && !installChromiumFlag })
}

/** Plain stdout UI for postinstall when not quiet. */
export function createPlainUi() {
  const supportsColor = process.stdout.isTTY && !process.env.NO_COLOR
  const c = supportsColor
    ? { cyan: '\x1b[36m', green: '\x1b[32m', yellow: '\x1b[33m', dim: '\x1b[2m', reset: '\x1b[0m' }
    : { cyan: '', green: '', yellow: '', dim: '', reset: '' }

  return {
    step(label, detail) {
      const detailStr = detail ? ` ${c.dim}${detail}${c.reset}` : ''
      process.stdout.write(`  ${c.green}✓${c.reset} ${label}${detailStr}\n`)
    },
    skip(label, reason) {
      process.stdout.write(`  ${c.dim}–${c.reset} ${label} ${c.dim}(${reason})${c.reset}\n`)
    },
    warn(label, detail) {
      const detailStr = detail ? `: ${detail}` : ''
      process.stdout.write(`  ${c.yellow}⚠${c.reset} ${label}${detailStr}\n`)
    },
    start(label) {
      if (!process.stdout.isTTY) {
        process.stdout.write(`  … ${label}\n`)
        return () => {}
      }
      const frames = ['◐', '◓', '◑', '◒']
      let frame = 0
      process.stdout.write(`  ${c.cyan}${frames[0]}${c.reset} ${label}`)
      const interval = setInterval(() => {
        frame = (frame + 1) % frames.length
        process.stdout.write(`\r  ${c.cyan}${frames[frame]}${c.reset} ${label}`)
      }, 100)
      return () => {
        clearInterval(interval)
        if (process.stdout.isTTY) process.stdout.write('\r\x1b[2K')
      }
    },
  }
}

export function createClackUi(p) {
  return {
    step(label, detail) {
      p.log.success(detail ? `${label} ${detail}` : label)
    },
    skip(label, reason) {
      p.log.info(`${label} (${reason})`)
    },
    warn(label, detail) {
      p.log.warn(detail ? `${label}: ${detail}` : label)
    },
    start(label) {
      const s = p.spinner()
      s.start(label)
      return () => s.stop()
    },
  }
}
