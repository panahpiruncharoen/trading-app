import { beforeEach, expect, it, vi } from "vitest"
import { getDoc, getDocsFromServer } from "firebase/firestore"
import { clientLoader } from "~/routes/home"

const auth = vi.hoisted(() => ({ authStateReady: async () => {}, currentUser: null as { uid: string } | null }))

vi.mock("~/lib/firebase", () => ({ auth, db: {} }))
vi.mock("~/lib/post-media", () => ({
  getPostMedia: async (paths: string[] = [], types: string[] = []) => paths.map((path, i) => ({ url: `url:${path}`, type: types[i] ?? "image" })),
}))
vi.mock("firebase/firestore", () => ({
  // each query is reduced to its collection's name, so getDocsFromServer can answer per collection
  collection: (_db: unknown, name: string) => name,
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  getDoc: vi.fn(),
  getDocsFromServer: vi.fn(),
  limit: vi.fn(),
  orderBy: vi.fn(),
  startAfter: vi.fn(),
  query: (name: string) => name,
  where: vi.fn(),
}))

const names: Record<string, Record<string, string>> = {
  "users/alice": { firstName: "Alice", lastName: "Smith" },
  "users/bob": { firstName: "Bob" },
}

async function loadPosts() {
  return (await clientLoader()).getState().posts
}

function posts(...uids: string[]) {
  return { docs: uids.map((uid, i) => ({ id: `p${i}`, data: () => ({ uid, title: `post ${i}`, mediaPaths: [`posts/${uid}/${i}/0`], mediaTypes: ["image"] }) })) }
}

function snapshot(docs: { id: string, data: Record<string, unknown> }[]) {
  return { docs: docs.map(({ id, data }) => ({ id, data: () => data })) }
}

// the posts query and the signed in user's own gifts
function serve(postResult: unknown, gifts: { postId: string, status: string }[] = []) {
  vi.mocked(getDocsFromServer).mockImplementation(async (name) => (name as unknown as string) === "posts"
    ? postResult as never
    : snapshot(gifts.map((gift, i) => ({ id: `g${i}`, data: { ...gift, giverUid: "me" } }))) as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.currentUser = { uid: "me" }
  vi.mocked(getDoc).mockImplementation(async (path) => ({ data: () => names[path as unknown as string] }) as never)
})

it("hides your own posts and adds each author's name and the media urls", async () => {
  serve(posts("alice", "me", "bob") as never)
  expect(await loadPosts()).toEqual([
    { id: "p0", uid: "alice", status: "open", title: "post 0", media: [{ url: "url:posts/alice/0/0", type: "image" }], username: "Alice Smith" },
    { id: "p2", uid: "bob", status: "open", title: "post 2", media: [{ url: "url:posts/bob/2/0", type: "image" }], username: "Bob" },
  ])
})

it("looks up each author once", async () => {
  serve(posts("alice", "alice", "bob") as never)
  await loadPosts()
  expect(vi.mocked(getDoc).mock.calls.map(([path]) => path)).toEqual(["users/alice", "users/bob"])
})

it("shows signed out visitors every post without reading any profiles", async () => {
  auth.currentUser = null
  serve(posts("alice", "bob") as never)
  const result = await loadPosts()
  expect(result.map((post) => post.username)).toEqual(["Member", "Member"])
  expect(getDoc).not.toHaveBeenCalled()
})

it("hides requests that are reserved for an accepted gift or already completed", async () => {
  serve(snapshot([
    { id: "open", data: { uid: "alice", type: "request", title: "a" } },
    { id: "reserved", data: { uid: "alice", type: "request", title: "b", status: "reserved", reservedBy: "reserved_bob_0" } },
    { id: "completed", data: { uid: "alice", type: "request", title: "c", status: "completed", completedBy: "completed_bob_0" } },
  ]))
  expect((await loadPosts()).map((post) => post.id)).toEqual(["open"])
})

it("hides requests you already have an open gift for, but not ones whose gift was closed", async () => {
  serve(snapshot(["requested", "accepted", "disputed", "rejected", "cancelled", "other"].map((id) =>
    ({ id, data: { uid: "alice", type: "request", title: id } }))),
    ["requested", "accepted", "disputed", "rejected", "cancelled"].map((status) => ({ postId: status, status })))
  expect((await loadPosts()).map((post) => post.id)).toEqual(["rejected", "cancelled", "other"])
})
