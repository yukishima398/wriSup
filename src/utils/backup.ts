// バックアップファイルの書き出し・読み込みと取り込み
// 取り込みは「追加」:今ある作品はそのまま残し、ファイルの作品を新しい作品として登録する
// (オンライン版WSOの src/utils/backup.ts と同じファイル形式。読み込み・取り込み計画のコードも揃えてある)

import { db } from '@/db'
import type { Work } from '@/types/work'
import type { Scene, SceneHistoryEntry } from '@/types/scene'
import type { Chapter } from '@/types/chapter'
import type { Character } from '@/types/character'
import type { SceneCharacter } from '@/types/sceneCharacter'
import type { Foreshadow, ForeshadowStatus } from '@/types/foreshadow'
import { appendProperNouns } from '@/composables/useProperNouns'

// ─── ファイル形式 ───

export const BACKUP_VERSION = 1

// JSONに入れられないBlob(サムネイル・キャラ写真)を、base64文字列にして持ち回るための型
interface SerializedBlob {
  base64: string
  type: string
}

type BackupWork = Omit<Work, 'thumbnail'> & { thumbnail?: SerializedBlob }
type BackupCharacter = Omit<Character, 'photo'> & { photo?: SerializedBlob }

// オンライン版WSOで書き出したファイルにだけ入っている固有名詞
// (この版では固有名詞をlocalStorageに置いていて、書き出すファイルには入れていない)
export interface BackupProperNoun {
  workId: number
  name: string
  reading: string
}

// 注意: JSONから読み込んだ直後は、createdAt などの日時は Date ではなく文字列になっている
export interface BackupData {
  version: number
  exportedAt: string
  works: BackupWork[]
  scenes: Scene[]
  chapters: Chapter[]
  characters: BackupCharacter[]
  sceneCharacters: SceneCharacter[]
  foreshadows: Foreshadow[]
  properNouns?: BackupProperNoun[]
}

// ─── 書き出し(バックアップファイルのDL) ───

// btoa/atobはNode(vitest)・ブラウザどちらのグローバルにも存在するため、FileReaderやURLに依存せずBlobを変換できる
async function blobToSerialized(blob: Blob): Promise<SerializedBlob> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return { base64: btoa(binary), type: blob.type }
}

/**
 * 全テーブルを読み出し、バックアップ用のデータ構造に変換する
 * (Blobはbase64化するのでJSON.stringifyにそのまま渡せる)
 */
export async function buildBackupData(): Promise<BackupData> {
  const [works, scenes, chapters, characters, sceneCharacters, foreshadows] = await Promise.all([
    db.works.toArray(),
    db.scenes.toArray(),
    db.chapters.toArray(),
    db.characters.toArray(),
    db.sceneCharacters.toArray(),
    db.foreshadows.toArray(),
  ])

  const backupWorks: BackupWork[] = await Promise.all(
    works.map(async ({ thumbnail, ...rest }) => ({
      ...rest,
      thumbnail: thumbnail ? await blobToSerialized(thumbnail) : undefined,
    }))
  )

  const backupCharacters: BackupCharacter[] = await Promise.all(
    characters.map(async ({ photo, ...rest }) => ({
      ...rest,
      photo: photo ? await blobToSerialized(photo) : undefined,
    }))
  )

  return {
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    works: backupWorks,
    scenes,
    chapters,
    characters: backupCharacters,
    sceneCharacters,
    foreshadows,
  }
}

/**
 * バックアップデータをJSONファイルとしてダウンロードする(ブラウザ専用処理)
 */
export function downloadBackupFile(data: BackupData): void {
  const json = JSON.stringify(data)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `sakka-no-ame-backup_${data.exportedAt.slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
}

/**
 * 全データをバックアップ用JSONファイルとしてダウンロードする
 */
export async function exportBackup(): Promise<void> {
  const data = await buildBackupData()
  downloadBackupFile(data)
}

// ─── 読み込み ───

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// 配列でなければ空配列に、配列ならオブジェクトの要素だけを残す
// (古いファイルには chapters など後から増えたキーが無いことがあるため)
function objectArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value.filter(isObject) as T[]) : []
}

/**
 * バックアップファイルの中身(JSON文字列)をパース・検証する
 */
export function parseBackupText(text: string): BackupData {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('ファイルの形式が正しくありません(JSONとして読み込めません)')
  }

  if (!isObject(data) || !Array.isArray(data.works) || !Array.isArray(data.scenes)) {
    throw new Error('バックアップファイルの形式が正しくありません')
  }
  if (typeof data.version === 'number' && data.version > BACKUP_VERSION) {
    throw new Error('このバックアップファイルは新しい形式のため、取り込めません')
  }

  return {
    version: typeof data.version === 'number' ? data.version : BACKUP_VERSION,
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '',
    works: objectArray(data.works),
    scenes: objectArray(data.scenes),
    chapters: objectArray(data.chapters),
    characters: objectArray(data.characters),
    sceneCharacters: objectArray(data.sceneCharacters),
    foreshadows: objectArray(data.foreshadows),
    properNouns: objectArray(data.properNouns),
  }
}

/**
 * バックアップファイル(File)を読み込んでパース・検証する
 */
export async function parseBackupFile(file: File): Promise<BackupData> {
  return parseBackupText(await file.text())
}

// ─── 取り込み計画(DBに触らずに、何をどの順で登録するかを決める) ───

export interface WorkImportPlan {
  work: BackupWork
  // 以下はすべて登録する順に並べ済み
  chapters: Chapter[]
  scenes: Scene[]
  characters: BackupCharacter[]
  sceneCharacters: SceneCharacter[]
  foreshadows: Foreshadow[]
  properNouns: BackupProperNoun[]
}

export interface ImportCounts {
  works: number
  chapters: number
  scenes: number
  characters: number
  sceneCharacters: number
  foreshadows: number
  properNouns: number
}

export interface ImportPlan {
  works: WorkImportPlan[]
  counts: ImportCounts
  // 登録するレコードの総数
  total: number
}

// 日時はファイルでは文字列、テストなどではDateのこともあるので両方受け付ける。読めなければ0(先頭扱い)
function toTime(value: unknown): number {
  const time = new Date(value as string | Date).getTime()
  return Number.isNaN(time) ? 0 : time
}

function byCreatedAt(a: { createdAt: unknown }, b: { createdAt: unknown }): number {
  return toTime(a.createdAt) - toTime(b.createdAt)
}

function byOrder(a: { order: unknown }, b: { order: unknown }): number {
  return (typeof a.order === 'number' ? a.order : 0) - (typeof b.order === 'number' ? b.order : 0)
}

/**
 * 取り込み計画を立てる
 *
 * - 章・シーン・キャラは order 順、紐付け・伏線は作成日時順、作品は古い順に並べる
 *   キャラは並び順(order)の無い古いファイルもあるので、作成日時順に並べてから order 順に並べ直す
 *   (sortは安定ソートなので、order が無い=全員同じ扱いなら作成日時順のまま残る)
 * - 親が見つからないデータ(他作品のキャラとの紐付け、消えたシーンとの紐付けなど)は取り込まない
 */
export function buildImportPlan(data: BackupData): ImportPlan {
  const works = [...data.works].sort(byCreatedAt).map((work): WorkImportPlan => {
    const inWork = <T extends { workId: unknown }>(rows: T[]) =>
      work.id === undefined ? [] : rows.filter((row) => row.workId === work.id)

    const scenes = inWork(data.scenes).sort(byOrder)
    const characters = inWork(data.characters).sort(byCreatedAt).sort(byOrder)
    const sceneIds = new Set(scenes.map((s) => s.id))
    const characterIds = new Set(characters.map((c) => c.id))

    // シーンもキャラもこの作品にある紐付けだけ残す。同じ組み合わせが重複していたら最初の1件だけ
    const seenPairs = new Set<string>()
    const sceneCharacters = data.sceneCharacters
      .filter((sc) => sceneIds.has(sc.sceneId) && characterIds.has(sc.characterId))
      .sort(byCreatedAt)
      .filter((sc) => {
        const key = `${sc.sceneId}:${sc.characterId}`
        if (seenPairs.has(key)) return false
        seenPairs.add(key)
        return true
      })

    return {
      work,
      chapters: inWork(data.chapters).sort(byOrder),
      scenes,
      characters,
      sceneCharacters,
      foreshadows: inWork(data.foreshadows).sort(byCreatedAt),
      // 名前が空の固有名詞はボタンにしても意味がないので取り込まない
      properNouns: inWork(data.properNouns ?? []).filter(
        (n) => typeof n.name === 'string' && n.name.trim() !== ''
      ),
    }
  })

  const counts: ImportCounts = {
    works: works.length,
    chapters: sum(works, (w) => w.chapters.length),
    scenes: sum(works, (w) => w.scenes.length),
    characters: sum(works, (w) => w.characters.length),
    sceneCharacters: sum(works, (w) => w.sceneCharacters.length),
    foreshadows: sum(works, (w) => w.foreshadows.length),
    properNouns: sum(works, (w) => w.properNouns.length),
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0)

  return { works, counts, total }
}

function sum<T>(items: T[], pick: (item: T) => number): number {
  return items.reduce((acc, item) => acc + pick(item), 0)
}

// ─── 取り込みの実行 ───

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

// ファイルの日時をそのまま残す(読めなければ取り込んだ時刻)
function toDate(value: unknown): Date {
  const time = new Date(value as string | Date).getTime()
  return Number.isNaN(time) ? new Date() : new Date(time)
}

function serializedToBlob(serialized: unknown): Blob | undefined {
  if (!isObject(serialized) || typeof serialized.base64 !== 'string') return undefined
  const binary = atob(serialized.base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: typeof serialized.type === 'string' ? serialized.type : '' })
}

function toHistory(entries: unknown): SceneHistoryEntry[] {
  return objectArray<{ value?: unknown; savedAt?: unknown }>(entries).map((entry) => ({
    value: str(entry.value),
    savedAt: toDate(entry.savedAt),
  }))
}

const FORESHADOW_STATUSES: ForeshadowStatus[] = ['planned', 'placed', 'resolved']

/**
 * 計画どおりに、親から順に登録する(今ある作品は残したまま追加する)
 *
 * - IDはファイルのものを使わず新しく振り直す(今ある作品とIDがぶつかるため)
 *   登録のたびに「ファイル内の元のID → 新しいID」を記録し、子データの参照先を付け替える
 * - 全体を1つのトランザクションで行うので、途中で失敗したら何も追加されない
 *   (トランザクション中にDexie以外の非同期処理を待つと勝手に閉じるため、中では同期処理しか使わない)
 * - 固有名詞はlocalStorageに置くのでトランザクションで巻き戻せない。DBへの追加が成功してから入れる
 */
export async function importBackup(plan: ImportPlan): Promise<void> {
  const newWorkIds: number[] = []

  await db.transaction(
    'rw',
    [db.works, db.scenes, db.chapters, db.characters, db.sceneCharacters, db.foreshadows],
    async () => {
      for (const p of plan.works) {
        const workId = (await db.works.add({
          title: str(p.work.title),
          goal: str(p.work.goal),
          theme: str(p.work.theme),
          thumbnail: serializedToBlob(p.work.thumbnail),
          createdAt: toDate(p.work.createdAt),
          updatedAt: toDate(p.work.updatedAt),
        })) as number
        newWorkIds.push(workId)

        const chapterIds = new Map<number | undefined, number>()
        for (const c of p.chapters) {
          const newId = await db.chapters.add({
            workId,
            title: str(c.title),
            order: typeof c.order === 'number' ? c.order : 0,
            createdAt: toDate(c.createdAt),
            updatedAt: toDate(c.updatedAt),
          })
          chapterIds.set(c.id, newId as number)
        }

        const sceneIds = new Map<number | undefined, number>()
        for (const s of p.scenes) {
          const newId = await db.scenes.add({
            workId,
            chapterId: s.chapterId === undefined ? undefined : chapterIds.get(s.chapterId),
            title: str(s.title),
            summary: str(s.summary),
            worldDateTime: str(s.worldDateTime),
            worldState: str(s.worldState),
            todoNotes: str(s.todoNotes),
            customFields: objectArray(s.customFields),
            summaryHistory: toHistory(s.summaryHistory),
            order: typeof s.order === 'number' ? s.order : 0,
            createdAt: toDate(s.createdAt),
            updatedAt: toDate(s.updatedAt),
          })
          sceneIds.set(s.id, newId as number)
        }

        const characterIds = new Map<number | undefined, number>()
        // 並び順は計画の順(0,1,2…)で振り直す(order の無い古いファイルでも連番になる)
        for (const [i, c] of p.characters.entries()) {
          const newId = await db.characters.add({
            workId,
            name: str(c.name),
            customFields: objectArray(c.customFields),
            photo: serializedToBlob(c.photo),
            order: i,
            createdAt: toDate(c.createdAt),
            updatedAt: toDate(c.updatedAt),
          })
          characterIds.set(c.id, newId as number)
        }

        for (const sc of p.sceneCharacters) {
          await db.sceneCharacters.add({
            sceneId: sceneIds.get(sc.sceneId)!,
            characterId: characterIds.get(sc.characterId)!,
            intent: str(sc.intent),
            createdAt: toDate(sc.createdAt),
            updatedAt: toDate(sc.updatedAt),
          })
        }

        // 消えたシーンを指している伏線は「未設定」にする
        for (const f of p.foreshadows) {
          await db.foreshadows.add({
            workId,
            title: str(f.title),
            description: str(f.description),
            status: FORESHADOW_STATUSES.includes(f.status) ? f.status : 'planned',
            placedSceneId:
              f.placedSceneId === undefined ? undefined : sceneIds.get(f.placedSceneId),
            resolvedSceneId:
              f.resolvedSceneId === undefined ? undefined : sceneIds.get(f.resolvedSceneId),
            createdAt: toDate(f.createdAt),
            updatedAt: toDate(f.updatedAt),
          })
        }
      }
    }
  )

  plan.works.forEach((p, i) =>
    appendProperNouns(
      newWorkIds[i],
      p.properNouns.map((n) => ({ name: n.name, reading: str(n.reading) }))
    )
  )
}
