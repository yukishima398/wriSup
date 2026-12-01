import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { db } from '@/db'
import { buildBackupData, parseBackupText, buildImportPlan, importBackup } from '@/utils/backup'

// 固有名詞の置き場(localStorage)はNodeに無いので、メモリ上の簡易版に差し替える
const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
  clear: () => storage.clear(),
})

function makeBlob(text: string, type = 'image/png'): Blob {
  return new Blob([text], { type })
}

async function clearAll() {
  await Promise.all([
    db.works.clear(),
    db.scenes.clear(),
    db.chapters.clear(),
    db.characters.clear(),
    db.sceneCharacters.clear(),
    db.foreshadows.clear(),
  ])
}

// 実際のファイルと同じく、JSON文字列を経由して取り込む(日時は文字列で届く)
async function importData(data: unknown) {
  await importBackup(buildImportPlan(parseBackupText(JSON.stringify(data))))
}

beforeEach(async () => {
  await clearAll()
  storage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('buildBackupData / importBackup', () => {
  it('全テーブルのデータをバックアップし、空の状態に取り込むと同じ構成に戻る(ラウンドトリップ)', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z')

    const workId = await db.works.add({
      title: '作品A',
      goal: 'ゴール',
      theme: 'テーマ',
      thumbnail: makeBlob('thumb-data'),
      createdAt: now,
      updatedAt: now,
    })

    const chapterId = await db.chapters.add({
      workId,
      title: '第一章',
      order: 0,
      createdAt: now,
      updatedAt: now,
    })

    const sceneId = await db.scenes.add({
      workId,
      chapterId,
      title: 'シーン1',
      summary: '｜本文《ほんぶん》',
      worldDateTime: '',
      worldState: '',
      todoNotes: '',
      customFields: [],
      summaryHistory: [{ value: '過去の本文', savedAt: now }],
      order: 0,
      createdAt: now,
      updatedAt: now,
    })

    const characterId = await db.characters.add({
      workId,
      name: 'キャラA',
      customFields: [{ id: 'f1', name: '年齢', value: '17' }],
      photo: makeBlob('photo-data'),
      order: 0,
      createdAt: now,
      updatedAt: now,
    })

    await db.sceneCharacters.add({
      sceneId,
      characterId,
      intent: '行動メモ',
      createdAt: now,
      updatedAt: now,
    })

    await db.foreshadows.add({
      workId,
      title: '伏線1',
      description: '説明',
      status: 'placed',
      placedSceneId: sceneId,
      createdAt: now,
      updatedAt: now,
    })

    const backup = await buildBackupData()

    // 全テーブルが空になった状態に取り込む
    await clearAll()
    await importData(backup)

    const works = await db.works.toArray()
    expect(works).toHaveLength(1)
    expect(works[0].title).toBe('作品A')
    // 作成日時はファイルのものがそのまま残る
    expect(works[0].createdAt).toEqual(now)
    expect(works[0].thumbnail).toBeInstanceOf(Blob)
    expect(await works[0].thumbnail?.text()).toBe('thumb-data')

    const chapters = await db.chapters.toArray()
    expect(chapters).toHaveLength(1)
    expect(chapters[0].title).toBe('第一章')
    expect(chapters[0].workId).toBe(works[0].id)

    // IDは振り直されるので、参照は「新しいID同士でつながっているか」で確かめる
    const scenes = await db.scenes.toArray()
    expect(scenes).toHaveLength(1)
    expect(scenes[0].summary).toBe('｜本文《ほんぶん》')
    expect(scenes[0].workId).toBe(works[0].id)
    expect(scenes[0].chapterId).toBe(chapters[0].id)
    expect(scenes[0].summaryHistory[0].savedAt).toEqual(now)

    const characters = await db.characters.toArray()
    expect(characters).toHaveLength(1)
    expect(characters[0].photo).toBeInstanceOf(Blob)
    expect(await characters[0].photo?.text()).toBe('photo-data')
    expect(characters[0].customFields).toEqual([{ id: 'f1', name: '年齢', value: '17' }])

    const sceneCharacters = await db.sceneCharacters.toArray()
    expect(sceneCharacters).toHaveLength(1)
    expect(sceneCharacters[0].sceneId).toBe(scenes[0].id)
    expect(sceneCharacters[0].characterId).toBe(characters[0].id)
    expect(sceneCharacters[0].intent).toBe('行動メモ')

    const foreshadows = await db.foreshadows.toArray()
    expect(foreshadows).toHaveLength(1)
    expect(foreshadows[0].placedSceneId).toBe(scenes[0].id)
  })

  it('取り込みは今ある作品を残したまま追加する(IDがぶつかっても混ざらない)', async () => {
    const now = new Date()
    const existingWorkId = await db.works.add({ title: '既存の作品', goal: '', theme: '', createdAt: now, updatedAt: now })
    const existingSceneId = await db.scenes.add({
      workId: existingWorkId,
      title: '既存のシーン',
      summary: '',
      worldDateTime: '',
      worldState: '',
      todoNotes: '',
      customFields: [],
      summaryHistory: [],
      order: 0,
      createdAt: now,
      updatedAt: now,
    })

    // 別の端末で作られた、IDが今の作品・シーンとまったく同じファイル
    await importData({
      version: 1,
      works: [{ id: existingWorkId, title: '取り込んだ作品', goal: '', theme: '', createdAt: now }],
      scenes: [{ id: existingSceneId, workId: existingWorkId, title: '取り込んだシーン', order: 0 }],
    })

    const works = await db.works.toArray()
    expect(works.map((w) => w.title).sort()).toEqual(['取り込んだ作品', '既存の作品'].sort())

    // 既存の作品のシーンは1件のまま、取り込んだシーンは新しい作品に付く
    expect((await db.scenes.where('workId').equals(existingWorkId).toArray()).map((s) => s.title)).toEqual([
      '既存のシーン',
    ])
    const importedWork = works.find((w) => w.title === '取り込んだ作品')!
    expect(importedWork.id).not.toBe(existingWorkId)
    expect((await db.scenes.where('workId').equals(importedWork.id!).toArray()).map((s) => s.title)).toEqual([
      '取り込んだシーン',
    ])
  })

  it('壊れた参照・重複・別作品との紐付けを整理して取り込む', async () => {
    const data = {
      version: 1,
      works: [
        { id: 1, title: '作品1', createdAt: '2026-02-01T00:00:00.000Z' },
        { id: 2, title: '作品2', createdAt: '2026-01-01T00:00:00.000Z' },
      ],
      chapters: [
        { id: 10, workId: 1, title: '第二章', order: 1 },
        { id: 11, workId: 1, title: '第一章', order: 0 },
      ],
      scenes: [
        { id: 20, workId: 1, chapterId: 10, title: 'シーンB', order: 1 },
        { id: 21, workId: 1, chapterId: 11, title: 'シーンA', order: 0 },
        // 消えた章を指している
        { id: 22, workId: 1, chapterId: 99, title: 'シーンC', order: 2 },
      ],
      characters: [
        { id: 30, workId: 1, name: 'キャラ', customFields: [] },
        { id: 40, workId: 2, name: '別作品のキャラ', customFields: [] },
      ],
      sceneCharacters: [
        { sceneId: 20, characterId: 30, intent: '行動' },
        // 重複・消えたシーン・別作品のキャラとの紐付け
        { sceneId: 20, characterId: 30, intent: '重複' },
        { sceneId: 999, characterId: 30, intent: '' },
        { sceneId: 20, characterId: 40, intent: '' },
      ],
      foreshadows: [
        // 回収シーンは消えている・statusが不正
        { id: 50, workId: 1, title: '伏線', status: 'weird', placedSceneId: 21, resolvedSceneId: 555 },
      ],
    }

    expect(buildImportPlan(parseBackupText(JSON.stringify(data))).counts).toEqual({
      works: 2,
      chapters: 2,
      scenes: 3,
      characters: 2,
      sceneCharacters: 1,
      foreshadows: 1,
      properNouns: 0,
    })
    await importData(data)

    const work1 = (await db.works.toArray()).find((w) => w.title === '作品1')!
    const chapters = await db.chapters.where('workId').equals(work1.id!).sortBy('order')
    const scenes = await db.scenes.where('workId').equals(work1.id!).sortBy('order')
    const chapterTitle = new Map(chapters.map((c) => [c.id, c.title]))

    expect(chapters.map((c) => c.title)).toEqual(['第一章', '第二章'])
    expect(scenes.map((s) => [s.title, s.chapterId === undefined ? undefined : chapterTitle.get(s.chapterId)])).toEqual([
      ['シーンA', '第一章'],
      ['シーンB', '第二章'],
      ['シーンC', undefined],
    ])

    const sceneCharacters = await db.sceneCharacters.toArray()
    expect(sceneCharacters).toHaveLength(1)
    expect(sceneCharacters[0].sceneId).toBe(scenes[1].id)
    expect(sceneCharacters[0].intent).toBe('行動')

    const [foreshadow] = await db.foreshadows.toArray()
    expect(foreshadow.placedSceneId).toBe(scenes[0].id)
    expect(foreshadow.resolvedSceneId).toBeUndefined()
    expect(foreshadow.status).toBe('planned')
  })

  it('キャラは並び順(order)どおりに、order の無い古いファイルは作成日時順に、0から振り直して取り込む', async () => {
    await importData({
      version: 1,
      works: [
        { id: 1, title: '新しい形式', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 2, title: '古い形式', createdAt: '2026-01-02T00:00:00.000Z' },
      ],
      scenes: [],
      characters: [
        { id: 10, workId: 1, name: '古いが2番目', order: 5, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 11, workId: 1, name: '新しいが1番目', order: 3, createdAt: '2026-01-02T00:00:00.000Z' },
        { id: 20, workId: 2, name: '後に作った', createdAt: '2026-01-02T00:00:00.000Z' },
        { id: 21, workId: 2, name: '先に作った', createdAt: '2026-01-01T00:00:00.000Z' },
      ],
    })

    const works = await db.works.toArray()
    const charactersOf = async (title: string) => {
      const workId = works.find((w) => w.title === title)!.id!
      const characters = await db.characters.where('workId').equals(workId).sortBy('order')
      return characters.map((c) => [c.name, c.order])
    }
    expect(await charactersOf('新しい形式')).toEqual([['新しいが1番目', 0], ['古いが2番目', 1]])
    expect(await charactersOf('古い形式')).toEqual([['先に作った', 0], ['後に作った', 1]])
  })

  it('途中で失敗したら何も追加されない(今あるデータもそのまま)', async () => {
    const now = new Date()
    await db.works.add({ title: '既存の作品', goal: '', theme: '', createdAt: now, updatedAt: now })
    vi.spyOn(db.scenes, 'add').mockRejectedValueOnce(new Error('書き込み失敗'))

    await expect(
      importData({
        version: 1,
        works: [{ id: 1, title: '取り込む作品', createdAt: now }],
        chapters: [{ id: 2, workId: 1, title: '章', order: 0 }],
        scenes: [{ id: 3, workId: 1, title: 'シーン', order: 0 }],
        properNouns: [{ workId: 1, name: '固有名詞', reading: '' }],
      })
    ).rejects.toThrow('書き込み失敗')

    expect((await db.works.toArray()).map((w) => w.title)).toEqual(['既存の作品'])
    expect(await db.chapters.count()).toBe(0)
    expect(storage.size).toBe(0)
  })

  it('オンライン版のファイルに入っている固有名詞を、新しい作品IDで取り込む', async () => {
    await importData({
      version: 1,
      works: [{ id: 7, title: 'オンライン版の作品', createdAt: '2026-01-01T00:00:00.000Z' }],
      scenes: [],
      properNouns: [
        { workId: 7, name: '固有名詞', reading: 'こゆうめいし' },
        { workId: 7, name: '  ', reading: '' },
      ],
    })

    const [work] = await db.works.toArray()
    const saved = JSON.parse(storage.get(`properNouns:${work.id}`) ?? '[]')
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ name: '固有名詞', reading: 'こゆうめいし' })
    expect(typeof saved[0].id).toBe('string')
  })
})

describe('parseBackupText', () => {
  it('JSONでなければエラーにする', () => {
    expect(() => parseBackupText('{')).toThrow('JSONとして読み込めません')
  })

  it('works/scenes が無ければエラーにする', () => {
    expect(() => parseBackupText(JSON.stringify({ works: [] }))).toThrow('形式が正しくありません')
  })

  it('新しい版のファイルはエラーにする', () => {
    expect(() => parseBackupText(JSON.stringify({ version: 2, works: [], scenes: [] }))).toThrow(
      '新しい形式'
    )
  })

  it('後から増えたキーが無い古いファイルも、空として読み込む', () => {
    const data = parseBackupText(JSON.stringify({ version: 1, works: [], scenes: [] }))
    expect(data.chapters).toEqual([])
    expect(data.sceneCharacters).toEqual([])
    expect(data.properNouns).toEqual([])
  })
})
