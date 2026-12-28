import { describe, expect, it } from 'vitest'
import { capture, pnpmCommand } from './process.js'

describe('release process helpers', () => {
  it('runs pnpm through a spawnable entry, which spawnSync can start on Windows', () => {
    const [command, ...args] = pnpmCommand()
    expect(command === 'pnpm' || /node(?:\.exe)?$/iu.test(command) || /\.exe$/iu.test(command)).toBe(true)
    if (command !== 'pnpm' && !/\.exe$/iu.test(command)) expect(args[0]).toMatch(/pnpm/u)
    expect(capture(command, [...args, '--version'])).toMatch(/^\d+\.\d+\.\d+/u)
  })
})
