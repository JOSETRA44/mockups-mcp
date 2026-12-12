import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Project } from '../src/core/schema/project'
import { Workspace } from './workspace'

/** 1×1 PNG: enough for probeFile, no renderer needed. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const tempHome = () => mkdtemp(join(tmpdir(), 'unicali-ws-test-'))
const rename = (name: string) => (p: Project) => ({ project: { ...p, name } })
const setDuration = (duration: number) => (p: Project) => ({ project: { ...p, settings: { ...p.settings, duration } } })

describe('Workspace', () => {
  it('keeps both edits when two commands hit a project that is not loaded yet', async () => {
    // Regression: both requests read project.json, each installed its own in-memory copy and
    // the second save silently dropped the first edit (and both reported revision 2).
    const home = await tempHome()
    const { project } = await new Workspace(home).create('race')
    const ws = new Workspace(home) // as after a server restart: nothing cached
    const [a, b] = await Promise.all([ws.exec(project.id, rename('renamed')), ws.exec(project.id, setDuration(9))])
    expect([a.revision, b.revision].sort()).toEqual([2, 3])
    const onDisk = (await new Workspace(home).get(project.id)).project
    expect(onDisk.name).toBe('renamed')
    expect(onDisk.settings.duration).toBe(9)
  })

  it('serialises many concurrent commands on a loaded project', async () => {
    const ws = new Workspace(await tempHome())
    const { project } = await ws.create('busy')
    const bump = (p: Project) => ({ project: { ...p, settings: { ...p.settings, duration: p.settings.duration + 1 } } })
    await Promise.all(Array.from({ length: 10 }, () => ws.exec(project.id, bump)))
    const { project: after, revision } = await ws.get(project.id)
    expect(after.settings.duration).toBe(project.settings.duration + 10)
    expect(revision).toBe(11)
  })

  it('a failing command does not block the next one', async () => {
    const ws = new Workspace(await tempHome())
    const { project } = await ws.create('x')
    await expect(ws.exec(project.id, () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(ws.exec(project.id, rename('ok'))).resolves.toMatchObject({ revision: 2 })
  })

  it('reports an empty undo history as a conflict, not an internal error', async () => {
    const ws = new Workspace(await tempHome())
    const { project } = await ws.create('x')
    await expect(ws.undo(project.id)).rejects.toMatchObject({ code: 'CONFLICT', status: 409 })
    await ws.exec(project.id, rename('y'))
    await expect(ws.undo(project.id)).resolves.toMatchObject({ project: { name: 'x' } })
  })

  it('rejects unsupported files as invalid arguments', async () => {
    const home = await tempHome()
    const ws = new Workspace(home)
    const { project } = await ws.create('x')
    const txt = join(home, 'notes.txt')
    await writeFile(txt, 'hello')
    await expect(ws.storeAsset(project.id, txt)).rejects.toMatchObject({ code: 'INVALID_ARGS', status: 400 })
  })

  it('deleting a project keeps the assets of a project whose id starts the same way', async () => {
    // Regression: a plain startsWith() on the folder path also matched "<id>-2/...".
    const home = await tempHome()
    const ws = new Workspace(home)
    const base = (await ws.create('a')).project
    for (const id of ['abc', 'abc-2']) await ws.put(id, { ...base, id }, 'test')
    const png = join(home, 'shot.png')
    await writeFile(png, PNG)
    const keep = await ws.storeAsset('abc-2', png)
    const gone = await ws.storeAsset('abc', png)
    await ws.delete('abc')
    expect(ws.assetPath(gone.id)).toBeNull()
    expect(ws.assetPath(keep.id)).toContain(join('abc-2', 'assets'))
  })
})
