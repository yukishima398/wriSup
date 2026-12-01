import { db } from '@/db'
import type {
  Character,
  CharacterInput,
  CharacterUpdate,
} from '@/types/character'
import { deleteSceneCharactersByCharacter } from '@/repositories/sceneCharacterRepository'

/**
 * キャラクターを新規作成
 * order は自動採番される(その作品内の最大order + 1 = 一覧の末尾)
 *
 * @param input キャラクターの内容(order を除く全フィールド)
 * @returns 作成されたキャラクターの ID
 */
export async function createCharacter(
  input: CharacterInput
): Promise<number> {
  const now = new Date()
  // 最大orderの取得と追加を1つのトランザクションにして、番号が重ならないようにする
  return await db.transaction('rw', db.characters, async () => {
    const id = await db.characters.add({
      ...input,
      order: (await getMaxOrderInWork(input.workId)) + 1,
      createdAt: now,
      updatedAt: now,
    })
    return id as number
  })
}

/**
 * 指定した作品のキャラクター一覧を取得する(並び順)
 *
 * @param workId 作品 ID
 * @returns キャラクターの配列
 */
export async function listCharactersByWork(
  workId: number
): Promise<Character[]> {
  return await db.characters
    .where('workId')
    .equals(workId)
    .sortBy('order')
}

/**
 * ID を指定して1件のキャラクターを取得する
 *
 * @param id キャラクター ID
 * @returns キャラクター。見つからない場合は undefined
 */
export async function getCharacter(
  id: number
): Promise<Character | undefined> {
  return await db.characters.get(id)
}

/**
 * キャラクターを更新する(部分更新可能)
 *
 * @param update id と更新したいフィールド
 */
export async function updateCharacter(
  update: CharacterUpdate
): Promise<void> {
  const { id, ...changes } = update
  await db.characters.update(id, {
    ...changes,
    updatedAt: new Date(),
  })
}

/**
 * 2つのキャラクターの order を入れ替える(一覧の↑↓ボタンで隣と入れ替えるときに使う)
 *
 * @param characterIdA 入れ替えるキャラA
 * @param characterIdB 入れ替えるキャラB
 */
export async function swapCharacterOrders(
  characterIdA: number,
  characterIdB: number
): Promise<void> {
  const [a, b] = await Promise.all([
    db.characters.get(characterIdA),
    db.characters.get(characterIdB),
  ])
  if (!a || !b) throw new Error('キャラクターが見つかりません')

  const now = new Date()
  await db.transaction('rw', db.characters, async () => {
    await db.characters.update(characterIdA, { order: b.order, updatedAt: now })
    await db.characters.update(characterIdB, { order: a.order, updatedAt: now })
  })
}

/**
 * キャラクター・その登場シーンのつながり
 *
 * @param id 削除するキャラクターの ID
 */
export async function deleteCharacter(id: number): Promise<void> {
  await db.transaction('rw', db.characters, db.sceneCharacters, async () => {
    await deleteSceneCharactersByCharacter(id)
    await db.characters.delete(id)
  })
}

/**
 * 作品に属する全キャラクターを削除する
 * (作品自体を削除するときに使う)
 *
 * @param workId 作品 ID
 */
export async function deleteCharactersByWork(workId: number): Promise<void> {
  await db.characters.where('workId').equals(workId).delete()
}

/**
 * 指定作品内の最大 order 値を取得する
 * キャラがいなければ -1 を返す
 */
async function getMaxOrderInWork(workId: number): Promise<number> {
  const characters = await db.characters.where('workId').equals(workId).toArray()
  if (characters.length === 0) return -1
  return Math.max(...characters.map((c) => c.order))
}
