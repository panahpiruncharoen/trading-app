import { beforeEach, expect, it, vi } from "vitest"
import { getDoc, getDocs } from "firebase/firestore"
import { clientLoader } from "~/routes/home"

const auth = vi.hoisted(() => ({ authStateReady: async () => {}, currentUser: null as { uid: string } | null }))

vi.mock("~/lib/firebase", () => ({ auth, db: {} }))
vi.mock("~/lib/images", () => ({ getImageUrls: async (paths: string[] = []) => paths.map((path) => `url:${path}`) }))
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  limit: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
}))

const names: Record<string, Record<string, string>> = {
  "users/alice": { firstName: "Alice", lastName: "Smith" },
  "users/bob": { firstName: "Bob" },
}

function posts(...uids: string[]) {
  return { docs: uids.map((uid, i) => ({ data: () => ({ uid, title: `post ${i}`, images: [`images/${uid}/posts/${i}/0`] }) })) }
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.currentUser = { uid: "me" }
  vi.mocked(getDoc).mockImplementation(async (path) => ({ data: () => names[path as unknown as string] }) as never)
})

it("hides your own posts and adds each author's name and the image urls", async () => {
  vi.mocked(getDocs).mockResolvedValue(posts("alice", "me", "bob") as never)
  expect(await clientLoader()).toEqual([
    { uid: "alice", status: "open", title: "post 0", images: ["url:images/alice/posts/0/0"], username: "Alice Smith" },
    { uid: "bob", status: "open", title: "post 2", images: ["url:images/bob/posts/2/0"], username: "Bob" },
  ])
})

it("looks up each author once", async () => {
  vi.mocked(getDocs).mockResolvedValue(posts("alice", "alice", "bob") as never)
  await clientLoader()
  expect(vi.mocked(getDoc).mock.calls.map(([path]) => path)).toEqual(["users/alice", "users/bob"])
})

it("shows signed out visitors every post without reading any profiles", async () => {
  auth.currentUser = null
  vi.mocked(getDocs).mockResolvedValue(posts("alice", "bob") as never)
  const result = await clientLoader()
  expect(result.map((post) => post.username)).toEqual(["Member", "Member"])
  expect(getDoc).not.toHaveBeenCalled()
})
