import { describe, expect, it } from 'vitest'
import { setLocale } from '@lucky/client-runtime/i18n.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'

describe('localizedError', () => {
  it('maps known backend and transport messages onto the active locale', () => {
    setLocale('zh')
    expect(localizedError(new Error('Invalid request'))).toBe('请求参数无效')
    expect(localizedError('Not found')).toBe('未找到目标资源')
    expect(localizedError('Persona not found')).toBe('未找到该角色')
    expect(localizedError('Session not found')).toBe('未找到该会话')
    expect(localizedError('Provider "openai" not found')).toBe('未找到服务商「openai」')
    expect(localizedError('Model "gpt-4o" not found in provider "openai"')).toBe('在服务商「openai」中未找到模型「gpt-4o」')
    expect(localizedError('HTTP 500')).toBe('服务器错误（HTTP 500）')
    expect(localizedError('HTTP 400: Invalid request')).toBe('请求参数无效（HTTP 400）')
    expect(localizedError('Failed to fetch')).toBe('无法连接后端服务')
    expect(localizedError('The operation was aborted')).toBe('请求超时')
    expect(localizedError('Permission denied')).toBe('权限被拒绝')

    setLocale('en')
    expect(localizedError('Invalid request')).toBe('Invalid request')
    expect(localizedError('Provider "openai" not found')).toBe('Provider “openai” not found')
    expect(localizedError('HTTP 404')).toBe('Not found (HTTP 404)')
    expect(localizedError('Failed to fetch')).toBe('Could not reach the backend service')
    setLocale('zh')
  })

  it('passes unknown detail through and falls back for an empty value', () => {
    setLocale('zh')
    expect(localizedError(new Error('upstream said no'))).toBe('upstream said no')
    expect(localizedError('')).toBe('对话错误')
    setLocale('en')
    expect(localizedError('')).toBe('Conversation error')
    setLocale('zh')
  })
})
