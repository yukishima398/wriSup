//TSの仕様として、フォルダ名までを指定してインポートしようとした時、自動的にindex.tsまで読み込む
//上の仕様を生かして、そのフォルダ内にあるファイルをまとめてimportできるように

//Dexieはブラウザ標準のDBを扱いやすくするライブラリ
import Dexie, { type Table } from 'dexie'
import type { Work } from '@/types/work'
import type { Scene } from '@/types/scene'
import type { Foreshadow } from '@/types/foreshadow'
import type { Character } from '@/types/character'
import type { SceneCharacter } from '@/types/sceneCharacter'
import type { Chapter } from '@/types/chapter'

// データベースクラス。Dexieを継承して、その機能を使えるようにしている
export class WriSupDB extends Dexie {
  works!: Table<Work, number>//!は初期化されていないことによる警告の回避。
  scenes!: Table<Scene, number>
  foreshadows!: Table<Foreshadow, number>
  characters!: Table<Character, number>
  sceneCharacters!: Table<SceneCharacter, number>
  chapters!: Table<Chapter, number>

  constructor() {
    super('WriSupDB')//名前

    // version 1: 初期構造。新旧のバージョンを管理することで、バージョンアップしても既存データを壊さない
    this.version(1).stores({
      works: '++id, title, createdAt',//インデックス。このデータをよく使うとdexieに関して教える
    })

    // version 2: scenes テーブルを追加
    this.version(2).stores({
      works: '++id, title, createdAt',
      scenes: '++id, workId, order, createdAt',
    })

    // version 3: foreshadows テーブルを追加
    this.version(3).stores({
      works: '++id, title, createdAt',
      scenes: '++id, workId, order, createdAt',
      foreshadows: '++id, workId, status, placedSceneId, resolvedSceneId, createdAt',
    })

     // version 4: characters テーブルを追加
     this.version(4).stores({
      works: '++id, title, createdAt',
      scenes: '++id, workId, order, createdAt',
      foreshadows: '++id, workId, status, placedSceneId, resolvedSceneId, createdAt',
      characters: '++id, workId, name, createdAt',
    })

    // version 5: sceneCharacters（キャラとシーンの結びつき） 複合インデックスにより、組み合わせを高速検索できる
    this.version(5).stores({
      works: '++id, title, createdAt',
      scenes: '++id, workId, order, createdAt',
      foreshadows: '++id, workId, status, placedSceneId, resolvedSceneId, createdAt',
      characters: '++id, workId, name, createdAt',
      sceneCharacters: '++id, sceneId, characterId, [sceneId+characterId]',
    })

    // version 6: chapters テーブルを追加(シーンを章単位でまとめる)
    this.version(6).stores({
      works: '++id, title, createdAt',
      scenes: '++id, workId, chapterId, order, createdAt',
      foreshadows: '++id, workId, status, placedSceneId, resolvedSceneId, createdAt',
      characters: '++id, workId, name, createdAt',
      sceneCharacters: '++id, sceneId, characterId, [sceneId+characterId]',
      chapters: '++id, workId, order, createdAt',
    })

    // version 7: キャラクターに並び順(order)を追加
    // 既存のキャラには、今までの表示順(作成日時順、同時刻ならID順)どおりに作品ごとに 0,1,2… を振る
    this.version(7)
      .stores({
        works: '++id, title, createdAt',
        scenes: '++id, workId, chapterId, order, createdAt',
        foreshadows: '++id, workId, status, placedSceneId, resolvedSceneId, createdAt',
        characters: '++id, workId, name, order, createdAt',
        sceneCharacters: '++id, sceneId, characterId, [sceneId+characterId]',
        chapters: '++id, workId, order, createdAt',
      })
      .upgrade(async (tx) => {
        const table = tx.table<Character, number>('characters')
        const characters = await table.toArray()
        // 日時が読めないものは末尾に回す
        const time = (c: Character) => {
          const t = new Date(c.createdAt).getTime()
          return Number.isNaN(t) ? Infinity : t
        }
        characters.sort((a, b) => time(a) - time(b) || a.id! - b.id!)

        const nextOrderByWork = new Map<number, number>()
        for (const c of characters) {
          const order = nextOrderByWork.get(c.workId) ?? 0
          nextOrderByWork.set(c.workId, order + 1)
          await table.update(c.id!, { order })
        }
      })
  }
}

// シングルトン（アプリ全体でただ一つ）としてエクスポート
export const db = new WriSupDB()