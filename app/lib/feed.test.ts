import { beforeEach, expect, it, vi } from "vitest"
import { getDoc, getDocsFromServer } from "firebase/firestore"
import { BATCH_SIZE, createFeed, MAX_AUTO_LOADS } from "~/lib/feed"

vi.mock("~/lib/firebase", () => ({ db: {} }))
vi.mock("~/lib/post-media", () => ({ getPostMedia: async () => [] }))
vi.mock("firebase/firestore", () => ({
  // queries keep their collection and cursor, so the fake server below can answer them
  collection: (_db: unknown, name: string) => name,
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  getDoc: vi.fn(),
  getDocsFromServer: vi.fn(),
  limit: () => null,
  orderBy: () => null,
  startAfter: (cursor: { id: string }) => ({ after: cursor.id }),
  query: (name: string, ...parts: unknown[]) => ({
    name,
    ...Object.assign({}, ...parts),
  }),
  where: (field: string, _op: string, value: string) => ({ [field]: value }),
}))

type Query = { name: string, after?: string, status?: string }
type Post = { id: string, uid: string, status?: string }

let stored: Post[]

function makePosts(count: number, uid = "alice"): Post[] {
  return Array.from({ length: count }, (_, i) => ({ id: `${uid}${i}`, uid }))
}

function snapshot(posts: Post[]) {
  return { docs: posts.map(({ id, uid }) => ({ id, data: () => ({ uid, title: id }) })) }
}

function queries(name: string) {
  return vi.mocked(getDocsFromServer).mock.calls.map(([q]) => q as unknown as Query).filter((q) => q.name === name)
}

function ids(feed: ReturnType<typeof createFeed>) {
  return feed.getState().posts.map((post) => post.id)
}

beforeEach(() => {
  vi.clearAllMocks()
  stored = []
  vi.mocked(getDoc).mockImplementation(async () => ({ data: () => ({ firstName: "Alice" }) }) as never)
  vi.mocked(getDocsFromServer).mockImplementation(async (q) => {
    const { name, after, status } = q as unknown as Query
    if (name !== "posts") return snapshot([]) as never
    const matching = stored.filter((post) => (post.status ?? "open") === status)
    const start = after ? matching.findIndex((post) => post.id === after) + 1 : 0
    return snapshot(matching.slice(start, start + BATCH_SIZE)) as never
  })
})

it("loads batches in order until there are none left, then stops reading", async () => {
  stored = makePosts(BATCH_SIZE * 2 + 5)
  const feed = createFeed("me")
  await feed.loadMore()
  expect(ids(feed)).toEqual(stored.slice(0, BATCH_SIZE).map((post) => post.id))
  expect(feed.getState().status).toBe("idle")
  await feed.loadMore()
  await feed.loadMore()
  expect(ids(feed)).toEqual(stored.map((post) => post.id))
  expect(feed.getState().status).toBe("done")
  await feed.loadMore()
  expect(queries("posts")).toHaveLength(3)
})

it("reads your gifts and each author once for all batches", async () => {
  stored = makePosts(BATCH_SIZE + 1)
  const feed = createFeed("me")
  await feed.loadMore()
  await feed.loadMore()
  expect(queries("donations")).toHaveLength(1)
  expect(getDoc).toHaveBeenCalledTimes(1)
})

it("makes one request when asked several times at once", async () => {
  stored = makePosts(BATCH_SIZE + 1)
  const feed = createFeed()
  await Promise.all([feed.loadMore(), feed.loadMore(), feed.loadMore()])
  expect(queries("posts")).toHaveLength(1)
  expect(ids(feed)).toHaveLength(BATCH_SIZE)
})

it("never shows the same post twice", async () => {
  const first = makePosts(BATCH_SIZE)
  vi.mocked(getDocsFromServer)
    .mockResolvedValueOnce(snapshot(first) as never)
    .mockResolvedValueOnce(snapshot([first[BATCH_SIZE - 1], { id: "new", uid: "bob" }]) as never)
  const feed = createFeed()
  await feed.loadMore()
  await feed.loadMore()
  expect(ids(feed)).toEqual([...first.map((post) => post.id), "new"])
})

it("never reads requests that are reserved or completed", async () => {
  stored = [
    ...makePosts(BATCH_SIZE, "bob").map((post) => ({ ...post, status: "reserved" })),
    ...makePosts(BATCH_SIZE, "carol").map((post) => ({ ...post, status: "completed" })),
    { id: "visible", uid: "alice" },
  ]
  const feed = createFeed("me")
  await feed.loadMore()
  expect(ids(feed)).toEqual(["visible"])
  expect(queries("posts")).toHaveLength(1)
})

it("moves past a batch that is entirely hidden", async () => {
  stored = [...makePosts(BATCH_SIZE, "me"), { id: "visible", uid: "alice" }]
  const feed = createFeed("me")
  await feed.loadMore()
  expect(feed.getState()).toEqual({ posts: [], status: "idle" })
  await feed.loadMore()
  expect(ids(feed)).toEqual(["visible"])
})

it("pauses when batches keep leaving the end on the screen, even if each adds a post, until asked for more", async () => {
  // one visible post per batch
  stored = Array.from({ length: 20 }, (_, i) => [
    ...makePosts(BATCH_SIZE - 1, "me").map((post) => ({ ...post, id: `${post.id}-${i}` })),
    { id: `visible${i}`, uid: "alice" },
  ]).flat()
  const feed = createFeed("me")
  await feed.loadMore()
  for (let i = 0; i < 10; i++) await feed.reportEnd(true)
  expect(feed.getState().status).toBe("paused")
  expect(queries("posts")).toHaveLength(1 + MAX_AUTO_LOADS)

  await feed.loadMore()
  expect(feed.getState().status).toBe("idle")
  for (let i = 0; i < 10; i++) await feed.reportEnd(true)
  expect(feed.getState().status).toBe("paused")
  expect(queries("posts")).toHaveLength(2 * (1 + MAX_AUTO_LOADS))
  expect(ids(feed)).toEqual(Array.from({ length: 2 * (1 + MAX_AUTO_LOADS) }, (_, i) => `visible${i}`))
})

it("does not pause while each batch pushes the end off the screen", async () => {
  stored = makePosts(BATCH_SIZE * 10)
  const feed = createFeed("me")
  await feed.loadMore()
  for (let i = 0; i < MAX_AUTO_LOADS + 3; i++) {
    await feed.reportEnd(false)
    await feed.reportEnd(true)
  }
  expect(feed.getState().status).toBe("idle")
  expect(ids(feed)).toHaveLength(BATCH_SIZE * (MAX_AUTO_LOADS + 4))
})

it("is done and empty when there are no posts", async () => {
  const feed = createFeed()
  await feed.loadMore()
  expect(feed.getState()).toEqual({ posts: [], status: "done" })
})

it("keeps the loaded posts after an error and retries the same batch", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  stored = makePosts(BATCH_SIZE + 1)
  const feed = createFeed("me")
  await feed.loadMore()
  vi.mocked(getDocsFromServer).mockRejectedValueOnce(new Error("offline"))
  await feed.loadMore()
  expect(feed.getState().status).toBe("error")
  expect(ids(feed)).toHaveLength(BATCH_SIZE)
  await feed.loadMore()
  expect(ids(feed)).toEqual(stored.map((post) => post.id))
  expect(feed.getState().status).toBe("done")
})

it("looks an author up again when the lookup failed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  stored = makePosts(1)
  vi.mocked(getDoc).mockRejectedValueOnce(new Error("offline"))
  const feed = createFeed("me")
  await feed.loadMore()
  expect(feed.getState().status).toBe("error")
  await feed.loadMore()
  expect(feed.getState().posts[0].username).toBe("Alice")
})
