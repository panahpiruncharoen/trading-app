import { beforeEach, describe, expect, it, vi } from "vitest"
import { getDoc, getDocsFromServer } from "firebase/firestore"
import { BATCH_SIZE, createFeed, getSearchTerms, matchesTerms, type PostList } from "~/lib/feed"
import { toPostLocation } from "~/lib/location"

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
  startAt: (start: string) => ({ start }),
  endAt: (end: string) => ({ end }),
  query: (name: string, ...parts: unknown[]) => ({
    name,
    ...Object.assign({}, ...parts),
  }),
  where: () => null,
}))

type Query = { name: string, after?: string, start?: string, end?: string }
type Post = { id: string, uid: string, title?: string, content?: string, type?: string, status?: string, location?: unknown }

let stored: Post[]

function makePosts(count: number, uid = "alice"): Post[] {
  return Array.from({ length: count }, (_, i) => ({ id: `${uid}${i}`, uid }))
}

function snapshot(posts: Post[]) {
  return { docs: posts.map(({ id, ...data }) => ({ id, data: () => ({ title: id, ...data }) })) }
}

function queries(name: string) {
  return vi.mocked(getDocsFromServer).mock.calls.map(([q]) => q as unknown as Query).filter((q) => q.name === name)
}

function ids(feed: PostList) {
  return feed.getState().posts.map((post) => post.id)
}

beforeEach(() => {
  vi.clearAllMocks()
  stored = []
  vi.mocked(getDoc).mockImplementation(async () => ({ data: () => ({ firstName: "Alice" }) }) as never)
  vi.mocked(getDocsFromServer).mockImplementation(async (q) => {
    const { name, after, start: from, end } = q as unknown as Query
    if (name !== "posts") return snapshot([]) as never
    if (from !== undefined && end !== undefined) {
      return snapshot(stored.filter(({ location }) => {
        const geohash = (location as { geohash?: string } | undefined)?.geohash
        return geohash !== undefined && geohash >= from && geohash <= end
      })) as never
    }
    const start = after ? stored.findIndex((post) => post.id === after) + 1 : 0
    return snapshot(stored.slice(start, start + BATCH_SIZE)) as never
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

it("moves past a batch that is entirely hidden", async () => {
  stored = [...makePosts(BATCH_SIZE, "me"), { id: "visible", uid: "alice" }]
  const feed = createFeed("me")
  await feed.loadMore()
  expect(feed.getState()).toEqual({ posts: [], status: "idle" })
  await feed.loadMore()
  expect(ids(feed)).toEqual(["visible"])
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

async function loadAll(list: PostList) {
  while (list.getState().status !== "done") await list.loadMore()
  return ids(list)
}

describe("search by terms", () => {
  it("splits a search into lowercase words", () => {
    expect(getSearchTerms("  Rice   BAG ")).toEqual(["rice", "bag"])
    expect(getSearchTerms(" \n ")).toEqual([])
  })

  it("needs every word, in the title or the content, in any case and order", () => {
    const post = { title: "Old Bike", content: "I want a LAMP in return" }
    expect(matchesTerms(post, ["lamp", "bike"])).toBe(true)
    expect(matchesTerms(post, ["bik"])).toBe(true)
    expect(matchesTerms(post, ["bike", "rice"])).toBe(false)
    expect(matchesTerms({}, ["undefined"])).toBe(false)
  })

  it("finds every post type and hides your own and reserved posts", async () => {
    stored = [
      { id: "exchange", uid: "alice", type: "exchange", title: "Bike", content: "for rice" },
      { id: "donation", uid: "alice", type: "donation", title: "RICE" },
      { id: "request", uid: "alice", type: "request", title: "Rice please" },
      { id: "reserved", uid: "alice", type: "request", title: "Rice", status: "reserved" },
      { id: "mine", uid: "me", title: "Rice" },
      { id: "other", uid: "alice", title: "Lamp" },
    ]
    expect(await loadAll(createFeed("me").search("rice"))).toEqual(["exchange", "donation", "request"])
  })

  it("reuses the posts already read and only reads the ones after them", async () => {
    stored = [...makePosts(BATCH_SIZE), ...makePosts(3, "bob")]
    const feed = createFeed("me")
    await feed.loadMore()
    expect(await loadAll(feed.search("bob"))).toEqual(["bob0", "bob1", "bob2"])
    expect(queries("posts")).toHaveLength(2)
    expect(await loadAll(feed.search("ALICE1"))).toHaveLength(11)
    expect(await loadAll(feed)).toHaveLength(BATCH_SIZE + 3)
    expect(queries("posts")).toHaveLength(2)
    expect(queries("donations")).toHaveLength(1)
  })

  it("is done and empty when nothing matches", async () => {
    stored = makePosts(3)
    const list = createFeed().search("piano")
    await list.loadMore()
    expect(list.getState()).toEqual({ posts: [], status: "done" })
  })
})

describe("near", () => {
  const origin = { lat: 13.75, lng: 100.5 }
  // roughly km north of the origin
  const at = (km: number) => toPostLocation({ lat: origin.lat + km / 111.2, lng: origin.lng })
  const reads = () => queries("posts").length

  beforeEach(() => {
    stored = [
      { id: "far", uid: "alice", type: "exchange", location: at(80) },
      { id: "close", uid: "alice", type: "donation", location: at(3) },
      { id: "none", uid: "alice" },
      { id: "broken", uid: "alice", location: { geohash: at(1)!.geohash } },
      { id: "middle", uid: "alice", type: "request", location: at(20) },
      { id: "here", uid: "alice", location: at(0) },
      { id: "mine", uid: "me", location: at(1) },
    ]
  })

  it.each([
    [5, ["here", "close"]],
    [25, ["here", "close", "middle"]],
    [100, ["here", "close", "middle", "far"]],
  ])("within %i km finds only the posts that near, nearest first", async (radius, expected) => {
    expect(await loadAll(createFeed("me").near(origin, radius))).toEqual(expected)
  })

  it("adds the distance to each post", async () => {
    const list = createFeed().near(origin, 25)
    await list.loadMore()
    const distances = list.getState().posts.map((post) => Math.round(post.distanceKm!))
    expect(distances).toEqual([0, 1, 3, 20])
  })

  it("reads nothing new for a smaller distance from the same position", async () => {
    const feed = createFeed("me")
    await loadAll(feed.near(origin, 100))
    const before = reads()
    expect(await loadAll(feed.near(origin, 5))).toEqual(["here", "close"])
    expect(reads()).toBe(before)
    // a new search has a new position, and must see new posts
    await loadAll(feed.near({ ...origin }, 5))
    expect(reads()).toBeGreaterThan(before)
  })

  it("shows many results a batch at a time without reading again", async () => {
    stored = makePosts(BATCH_SIZE + 5).map((post, i) => ({ ...post, location: at((BATCH_SIZE + 5 - i) * 2) }))
    const list = createFeed().near(origin, 100)
    await list.loadMore()
    const before = reads()
    expect(list.getState().posts).toHaveLength(BATCH_SIZE)
    expect(list.getState().status).toBe("idle")
    await list.loadMore()
    expect(ids(list)).toEqual(stored.map((post) => post.id).reverse())
    expect(list.getState().status).toBe("done")
    expect(reads()).toBe(before)
  })

  it("can be retried after an error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(getDocsFromServer).mockRejectedValueOnce(new Error("offline"))
    const list = createFeed().near(origin, 5)
    await list.loadMore()
    expect(list.getState().status).toBe("error")
    expect(await loadAll(list)).toEqual(["here", "mine", "close"])
  })
})
