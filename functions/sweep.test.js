import { describe, expect, it, vi } from "vitest"
import { MIN_AGE_MS, sweepChatFiles, sweepPostFiles } from "./sweep.js"

const NOW = Date.parse("2026-01-10T00:00:00Z")

// pages of [name, age] pairs, and each message or post by id
function setup(pages, documents) {
  const left = new Set(pages.flat().map(([name]) => name))
  const bucket = {
    getFiles: async ({ pageToken = 0 }) => [
      pages[pageToken].map(([name, age]) => ({
        name,
        metadata: { timeCreated: new Date(NOW - age).toISOString() },
        delete: async () => { left.delete(name) },
      })),
      pageToken + 1 < pages.length ? { pageToken: pageToken + 1 } : null,
    ],
  }
  const db = {
    doc: (path) => path,
    getAll: vi.fn(async (...paths) => paths.map((path) => {
      const id = path.split("/")[1]
      return { id, exists: id in documents, get: (field) => documents[id][field] }
    })),
  }
  return { bucket, db, left }
}

const OLD = MIN_AGE_MS + 1

describe("sweepChatFiles", () => {
  it("deletes old files without a message, on every page, and keeps the rest", async () => {
    const { bucket, db, left } = setup([
      [["chats/a/b/sent", OLD], ["chats/a/b/refused", OLD]],
      [["chats/a/b/new", MIN_AGE_MS - 1], ["chats/a/b/refused2", OLD]],
    ], { sent: { mediaPath: "chats/a/b/sent" } })
    expect(await sweepChatFiles(bucket, db, NOW)).toBe(2)
    expect([...left]).toEqual(["chats/a/b/sent", "chats/a/b/new"])
  })

  it("deletes a file whose id belongs to a message without it", async () => {
    const { bucket, db, left } = setup([[["chats/a/b/m1", OLD], ["chats/a/b/m2", OLD]]], {
      m1: {}, m2: { mediaPath: "chats/c/d/m2" },
    })
    await sweepChatFiles(bucket, db, NOW)
    expect([...left]).toEqual([])
  })

  it("isn't stopped by ids firestore refuses", async () => {
    const { bucket, db, left } = setup([[["chats/a/b/__x__", OLD], ["chats/a/b/..", OLD]]], {})
    expect(await sweepChatFiles(bucket, db, NOW)).toBe(2)
    expect(db.getAll).not.toHaveBeenCalled()
    expect([...left]).toEqual([])
  })

  it("deletes nothing when the messages can't be read", async () => {
    const { bucket, db, left } = setup([[["chats/a/b/m1", OLD]]], {})
    db.getAll.mockRejectedValue(new Error("unavailable"))
    await expect(sweepChatFiles(bucket, db, NOW)).rejects.toThrow("unavailable")
    expect(left.size).toBe(1)
  })
})

describe("sweepPostFiles", () => {
  it("deletes old files whose post doesn't exist or is someone else's, and keeps the rest", async () => {
    const { bucket, db, left } = setup([[
      ["posts/a/p1/0", OLD], ["posts/a/p1/1", OLD],
      ["posts/a/gone/0", OLD], ["posts/a/new/0", MIN_AGE_MS - 1],
      ["posts/b/p1/0", OLD],
    ]], { p1: { uid: "a", mediaPaths: ["posts/a/p1/0", "posts/a/p1/1"] } })
    expect(await sweepPostFiles(bucket, db, NOW)).toBe(2)
    expect([...left]).toEqual(["posts/a/p1/0", "posts/a/p1/1", "posts/a/new/0"])
  })

  it("keeps the files of a post made before mediaPaths existed", async () => {
    const { bucket, db, left } = setup([[["posts/a/p1/0", OLD]]], { p1: { uid: "a" } })
    expect(await sweepPostFiles(bucket, db, NOW)).toBe(0)
    expect(left.size).toBe(1)
  })
})
