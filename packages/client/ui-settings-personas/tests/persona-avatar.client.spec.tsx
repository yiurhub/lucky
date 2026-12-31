// @vitest-environment jsdom
// Persona editor avatar flow: resting avatar is an image (never a model),
// click routes to upload (no matched model) or the preview studio (matched
// model), and save follows the DIY / existing / auto-capture plan.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Persona } from '@lucky/contracts/types.js'

const MODEL_URL = 'http://127.0.0.1:14521/media/live2d/files/mioi/model3.json'
const SHOT_PNG = 'data:image/png;base64,U0hPVA=='
const UPLOAD_PNG = 'data:image/png;base64,VVBMT0FE'
const CAPTURE_PNG = 'data:image/png;base64,Q0FQVFVSRQ=='
const EXISTING_AVATAR = 'http://127.0.0.1:14521/media/personas/mioi/avatar'

// jsdom has no canvas rasteriser or layout: give the crop path a measurable
// frame and a no-op 2D context so the fullscreen shot reads its PNG.
Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
  configurable: true,
  value: () => ({ drawImage: () => undefined }),
})
Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
  configurable: true,
  value: () => SHOT_PNG,
})
Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
  configurable: true,
  value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, toJSON: () => ({}) }),
})

const RESOURCES = {
  motions: [
    { group: 'idle', index: 0, label: '待机' },
    { group: '', index: 1, label: '挥手' },
  ],
  expressions: [
    { name: 'smile', file: 'Expressions/Smile.exp3.json' },
    { name: 'wink', file: 'wink.exp3.json' },
  ],
  parts: [],
}

const api = vi.hoisted(() => ({
  personas: {
    createPersona: vi.fn(),
    updatePersona: vi.fn(),
    setPersonaAvatar: vi.fn(),
  },
  live2d: {
    live2dModel: vi.fn(),
    listLive2dModels: vi.fn(),
  },
  tts: {
    ttsEngines: vi.fn(),
    ttsVoices: vi.fn(),
  },
  avatar: {
    captureModelAvatar: vi.fn(),
    fileToPngDataUrl: vi.fn(),
  },
  stage: {
    createStage: vi.fn(),
  },
  controller: {
    setLive2DConfig: vi.fn(),
    loadModel: vi.fn(),
    playMotion: vi.fn(() => true),
    setExpression: vi.fn(),
    renderNow: vi.fn(),
    destroy: vi.fn(),
  },
}))

vi.mock('@lucky/client-runtime/apis/personas.js', () => api.personas)
vi.mock('@lucky/client-runtime/apis/live2d.js', () => ({ live2dModel: api.live2d.live2dModel }))
vi.mock('@lucky/client-runtime/core/api-client.js', () => ({ listLive2dModels: api.live2d.listLive2dModels }))
vi.mock('@lucky/client-runtime/apis/tts.js', () => api.tts)
vi.mock('@lucky/ui-primitives/code-editor.js', () => ({ CodeEditor: () => null }))
vi.mock('@lucky/ui-settings-personas/avatar.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lucky/ui-settings-personas/avatar.js')>()
  return {
    ...actual,
    captureModelAvatar: api.avatar.captureModelAvatar,
    fileToPngDataUrl: api.avatar.fileToPngDataUrl,
  }
})
vi.mock('@lucky/live2d-stage/stage.js', () => ({ createStage: api.stage.createStage }))

const { PersonaCreateModal } = await import('@lucky/ui-settings-personas/persona-create-modal.js')

function makeModel() {
  return {
    width: 1024,
    height: 2048,
    scale: { set: vi.fn() },
    anchor: { set: vi.fn() },
    x: 0,
    y: 0,
    getLocalBounds: () => ({ width: 1000, height: 2000 }),
  }
}

function setupDefaults() {
  api.live2d.listLive2dModels.mockResolvedValue([{ id: 'mioi', name: 'mioi' }])
  api.tts.ttsEngines.mockResolvedValue({ active: '', engines: [] })
  api.tts.ttsVoices.mockResolvedValue({})
  api.stage.createStage.mockImplementation(async (container: HTMLElement) => {
    const canvas = document.createElement('canvas')
    Object.defineProperty(canvas, 'toDataURL', { configurable: true, value: () => SHOT_PNG })
    container.appendChild(canvas)
    api.controller.loadModel.mockResolvedValue(makeModel())
    return api.controller
  })
  api.avatar.captureModelAvatar.mockResolvedValue(CAPTURE_PNG)
  api.avatar.fileToPngDataUrl.mockResolvedValue(UPLOAD_PNG)
  api.personas.createPersona.mockImplementation(async (body: { id: string; name: string }) => ({
    ok: true,
    data: { ok: true, id: body.id, persona: { id: body.id, name: body.name } },
  }))
  api.personas.updatePersona.mockImplementation(async (id: string, body: { name: string }) => ({
    ok: true,
    data: { ok: true, id, persona: { id, name: body.name } },
  }))
  api.personas.setPersonaAvatar.mockImplementation(async (id: string) => ({
    ok: true,
    data: { ok: true, id, persona: { id, name: 'Mioi', avatar: EXISTING_AVATAR } },
  }))
}

function renderModal(editing: Persona | null = null) {
  return render(
    <PersonaCreateModal
      open
      editing={editing}
      onClose={vi.fn()}
      onCreated={vi.fn()}
      onUpdated={vi.fn()}
    />,
  )
}

async function goToSave(label: string): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
  fireEvent.click(await screen.findByRole('button', { name: label }))
}

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('PersonaCreateModal avatar flow', () => {
  it('uploads an image when no Live2D model matches and persists it on save', async () => {
    setupDefaults()
    api.live2d.live2dModel.mockResolvedValue(null)
    renderModal()

    const uploadButton = await screen.findByRole('button', { name: '上传头像' })
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {})
    fireEvent.click(uploadButton)
    expect(clickSpy).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog', { name: 'Live2D 头像预览与拍摄' })).toBeNull()

    const file = new File(['img'], 'face.jpg', { type: 'image/jpeg' })
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    fireEvent.change(fileInput)
    await waitFor(() => {
      expect(document.querySelector(`img[src="${UPLOAD_PNG}"]`)).toBeTruthy()
    })

    fireEvent.change(screen.getByPlaceholderText('例：Mioi'), { target: { value: 'Mioi' } })
    await waitFor(() => {
      expect((screen.getByPlaceholderText('不指定自动派生') as HTMLInputElement).value).toBe('mioi')
    })
    await goToSave('创建')
    await waitFor(() => {
      expect(api.personas.setPersonaAvatar).toHaveBeenCalledWith('mioi', UPLOAD_PNG)
    })
    expect(api.personas.createPersona).toHaveBeenCalledWith(expect.objectContaining({ id: 'mioi', name: 'Mioi' }))
    expect(api.avatar.captureModelAvatar).not.toHaveBeenCalled()
  })

  it('opens the preview studio for a matched model, previews expressions and saves the DIY shot', async () => {
    setupDefaults()
    api.live2d.live2dModel.mockResolvedValue({ url: MODEL_URL, resources: RESOURCES })
    const editing = { id: 'mioi', name: 'Mioi', live2d_model: 'mioi' } as Persona
    renderModal(editing)

    const previewButton = await screen.findByRole('button', { name: '预览 Live2D 模型并拍摄头像' })
    await waitFor(() => { expect((previewButton as HTMLButtonElement).disabled).toBe(false) })
    // Resting avatar is an initial glyph — the model is never mounted there.
    expect(document.querySelector('canvas')).toBeNull()

    fireEvent.click(previewButton)
    expect(await screen.findByRole('dialog', { name: 'Live2D 头像预览与拍摄' })).toBeTruthy()
    const shoot = await screen.findByRole('button', { name: '拍摄头像' })
    await waitFor(() => { expect((shoot as HTMLButtonElement).disabled).toBe(false) })

    // Exact expression definitions from the model resources reach the stage.
    expect(api.controller.setLive2DConfig).toHaveBeenCalledWith({
      lipSyncParam: '',
      idleMotionGroups: [],
      expressionNames: ['smile', 'wink'],
      expressions: [
        { name: 'smile', file: 'Expressions/Smile.exp3.json' },
        { name: 'wink', file: 'wink.exp3.json' },
      ],
    })
    fireEvent.click(screen.getByRole('menuitem', { name: 'smile' }))
    expect(api.controller.setExpression).toHaveBeenCalledWith('smile', { mode: 'replace', file: 'Expressions/Smile.exp3.json' })
    fireEvent.click(screen.getByRole('button', { name: '叠加表情 smile' }))
    expect(api.controller.setExpression).toHaveBeenCalledWith('smile', { mode: 'stack', file: 'Expressions/Smile.exp3.json' })
    fireEvent.click(screen.getByRole('menuitem', { name: '待机' }))
    expect(api.controller.playMotion).toHaveBeenCalledWith('idle', 0)
    fireEvent.click(screen.getByRole('menuitem', { name: '挥手' }))
    expect(api.controller.playMotion).toHaveBeenCalledWith('', 1)

    fireEvent.click(shoot)
    expect(api.controller.renderNow).toHaveBeenCalled()
    await waitFor(() => {
      expect(document.querySelector(`img[src="${SHOT_PNG}"]`)).toBeTruthy()
    })
    expect(screen.getByRole('button', { name: '重新拍摄' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '清除拍摄' }))
    await waitFor(() => {
      expect(document.querySelector(`img[src="${SHOT_PNG}"]`)).toBeNull()
    })
    fireEvent.click(screen.getByRole('button', { name: '拍摄头像' }))

    fireEvent.click(screen.getByRole('button', { name: '关闭预览' }))
    await goToSave('保存')
    await waitFor(() => {
      expect(api.personas.setPersonaAvatar).toHaveBeenCalledWith('mioi', SHOT_PNG)
    })
    expect(api.personas.updatePersona).toHaveBeenCalledOnce()
    expect(api.avatar.captureModelAvatar).not.toHaveBeenCalled()
  })

  it('keeps an existing avatar instead of auto-capturing when no DIY shot is taken', async () => {
    setupDefaults()
    api.live2d.live2dModel.mockResolvedValue({ url: MODEL_URL, resources: RESOURCES })
    const editing = { id: 'mioi', name: 'Mioi', live2d_model: 'mioi', avatar: EXISTING_AVATAR } as Persona
    renderModal(editing)

    const previewButton = await screen.findByRole('button', { name: '预览 Live2D 模型并拍摄头像' })
    await waitFor(() => { expect((previewButton as HTMLButtonElement).disabled).toBe(false) })
    expect(document.querySelector(`img[src="${EXISTING_AVATAR}"]`)).toBeTruthy()
    fireEvent.click(previewButton)
    expect(await screen.findByRole('dialog', { name: 'Live2D 头像预览与拍摄' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭预览' }))

    await goToSave('保存')
    await waitFor(() => { expect(api.personas.updatePersona).toHaveBeenCalledOnce() })
    expect(api.personas.setPersonaAvatar).not.toHaveBeenCalled()
    expect(api.avatar.captureModelAvatar).not.toHaveBeenCalled()
  })

  it('falls back to the head-close-up capture when a matched model has no avatar yet', async () => {
    setupDefaults()
    api.live2d.live2dModel.mockResolvedValue({ url: MODEL_URL, resources: RESOURCES })
    const editing = { id: 'mioi', name: 'Mioi', live2d_model: 'mioi' } as Persona
    renderModal(editing)

    const previewButton = await screen.findByRole('button', { name: '预览 Live2D 模型并拍摄头像' })
    await waitFor(() => { expect((previewButton as HTMLButtonElement).disabled).toBe(false) })

    await goToSave('保存')
    await waitFor(() => {
      expect(api.personas.setPersonaAvatar).toHaveBeenCalledWith('mioi', CAPTURE_PNG)
    })
    expect(api.avatar.captureModelAvatar).toHaveBeenCalledWith(MODEL_URL)
  })

  it('does not capture or persist an avatar when a persona has neither model nor avatar', async () => {
    setupDefaults()
    api.live2d.live2dModel.mockResolvedValue(null)
    const editing = { id: 'mioi', name: 'Mioi' } as Persona
    renderModal(editing)

    await screen.findByRole('button', { name: '上传头像' })
    await goToSave('保存')
    await waitFor(() => { expect(api.personas.updatePersona).toHaveBeenCalledOnce() })
    expect(api.avatar.captureModelAvatar).not.toHaveBeenCalled()
    expect(api.personas.setPersonaAvatar).not.toHaveBeenCalled()
  })

  it('renders the corner avatar action as a system Button that triggers upload', async () => {
    setupDefaults()
    api.live2d.live2dModel.mockResolvedValue(null)
    renderModal()

    const main = await screen.findByRole('button', { name: '上传头像' })
    const corner = screen.getByRole('button', { name: '更换头像' })
    expect(corner.className).toContain('ui-btn')
    expect(corner.className).toContain('icon-only')
    expect(main.contains(corner)).toBe(false)
    expect(corner.contains(main)).toBe(false)

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {})
    fireEvent.click(corner)
    expect(clickSpy).toHaveBeenCalledOnce()
  })

  it('renders the corner avatar action as a system Button that opens the model preview', async () => {
    setupDefaults()
    api.live2d.live2dModel.mockResolvedValue({ url: MODEL_URL, resources: RESOURCES })
    renderModal({ id: 'mioi', name: 'Mioi', live2d_model: 'mioi' } as Persona)

    const corner = await screen.findByRole('button', { name: '预览模型' })
    await waitFor(() => { expect((corner as HTMLButtonElement).disabled).toBe(false) })
    expect(corner.className).toContain('ui-btn')
    fireEvent.click(corner)
    expect(await screen.findByRole('dialog', { name: 'Live2D 头像预览与拍摄' })).toBeTruthy()
  })

  it('disables the corner avatar action while the model is being resolved', async () => {
    setupDefaults()
    let resolveModel: (value: unknown) => void = () => {}
    api.live2d.live2dModel.mockReturnValue(new Promise((resolve) => { resolveModel = resolve }))
    renderModal({ id: 'mioi', name: 'Mioi', live2d_model: 'mioi' } as Persona)

    const corner = await screen.findByRole('button', { name: '更换头像' })
    expect((corner as HTMLButtonElement).disabled).toBe(true)
    resolveModel(null)
    await waitFor(() => { expect((corner as HTMLButtonElement).disabled).toBe(false) })
  })
})
