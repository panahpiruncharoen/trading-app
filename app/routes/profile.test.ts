import { beforeEach, describe, expect, it, vi } from "vitest"
import { updateProfile } from "firebase/auth"
import { deleteDoc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore"
import { deleteObject } from "firebase/storage"
import { clientAction, clientLoader } from "~/routes/profile"

const auth = vi.hoisted(() => ({
  authStateReady: async () => {},
  currentUser: null as { uid: string, email: string } | null,
}))

vi.mock("~/lib/firebase", () => ({ auth, db: {}, storage: {} }))
vi.mock("~/lib/post-media", () => ({
  getPostMedia: async (paths: string[] = [], types: string[] = []) => paths.map((path, i) => ({ url: `url:${path}`, type: types[i] ?? "image" })),
}))
vi.mock("firebase/auth", () => ({ updateProfile: vi.fn() }))
vi.mock("firebase/storage", () => ({ deleteObject: vi.fn(), ref: (_storage: unknown, path: string) => path }))
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  deleteDoc: vi.fn(),
  // docs are identified by their path, so tests can tell which one was used
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  query: vi.fn(),
  serverTimestamp: () => "now",
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  where: vi.fn(),
}))

function timestamp(millis: number) {
  return { toMillis: () => millis, toDate: () => new Date(millis) }
}

function snapshot(data: Record<string, unknown> | undefined) {
  return { exists: () => data !== undefined, data: () => data }
}

function submit(fields: Record<string, string>, uid?: string) {
  const formData = new FormData()
  for (const [key, value] of Object.entries(fields)) formData.set(key, value)
  const request = new Request("http://localhost/profile", { method: "POST", body: formData })
  return clientAction({ request, params: { uid } } as unknown as Parameters<typeof clientAction>[0])
}

function load(uid?: string) {
  return clientLoader({ params: { uid } } as unknown as Parameters<typeof clientLoader>[0])
}

function redirectsTo(response: unknown, location: string) {
  expect(response).toBeInstanceOf(Response)
  expect((response as Response).headers.get("Location")).toBe(location)
}

let docs: Record<string, Record<string, unknown>>

beforeEach(() => {
  vi.clearAllMocks()
  auth.currentUser = { uid: "user1", email: "user1@example.com" }
  docs = {}
  vi.mocked(getDoc).mockImplementation(async (path) => snapshot(docs[path as unknown as string]) as never)
  vi.mocked(getDocs).mockResolvedValue({ docs: [] } as never)
  vi.mocked(setDoc).mockResolvedValue()
  vi.mocked(updateDoc).mockResolvedValue()
  vi.mocked(deleteDoc).mockResolvedValue()
  vi.mocked(deleteObject).mockResolvedValue()
})

describe("profile clientLoader", () => {
  it("sends signed out users to the login page", async () => {
    auth.currentUser = null
    redirectsTo(await load(), "/login")
  })

  it("shows your own profile, with the email you signed in with", async () => {
    docs["users/user1"] = { firstName: "Alice", lastName: "Smith", country: "Thailand", phoneNumber: "080", email: "old@example.com", createdAt: timestamp(Date.UTC(2026, 0, 2)) }
    expect(await load()).toMatchObject({
      uid: "user1",
      isOwnProfile: true,
      isBlocked: false,
      firstName: "Alice",
      email: "user1@example.com",
      createdAt: "02/01/2026",
    })
    // you can't block yourself, so it isn't looked up
    expect(getDoc).toHaveBeenCalledTimes(1)
  })

  it("shows someone else's profile and whether you blocked them", async () => {
    docs["users/user2"] = { firstName: "Bob", email: "user2@example.com" }
    docs["users/user1/blocked/user2"] = {}
    expect(await load("user2")).toMatchObject({ uid: "user2", isOwnProfile: false, isBlocked: true, email: "user2@example.com" })
  })

  it("visiting your own uid is the same as your own profile", async () => {
    expect(await load("user1")).toMatchObject({ isOwnProfile: true, isBlocked: false })
  })

  it("fills in blanks for a missing profile", async () => {
    expect(await load("ghost")).toMatchObject({ firstName: "", lastName: "", country: "", phoneNumber: "", email: "", createdAt: "", posts: [] })
  })

  it("lists posts newest first, with their media urls and defaults for old posts", async () => {
    vi.mocked(getDocs).mockResolvedValue({ docs: [
      { id: "old", data: () => ({ type: "donation", title: "Old", content: "old", timestamp: timestamp(1000) }) },
      { id: "new", data: () => ({ type: "request", status: "completed", title: "New", content: "new", mediaPaths: ["a/0", "a/1"], mediaTypes: ["image", "video"], timestamp: timestamp(2000) }) },
      { id: "pending", data: () => ({}) },
    ] } as never)
    const { posts } = await load() as { posts: { id: string }[] }
    expect(posts.map((post) => post.id)).toEqual(["new", "old", "pending"])
    expect(posts[0]).toMatchObject({ media: [{ url: "url:a/0", type: "image" }, { url: "url:a/1", type: "video" }], status: "completed" })
    expect(posts[2]).toEqual({ id: "pending", type: undefined, status: "open", title: "", content: "", media: [], timestamp: "" })
  })
})

describe("profile clientAction", () => {
  it("sends signed out users to the login page", async () => {
    auth.currentUser = null
    redirectsTo(await submit({ intent: "editPost" }), "/login")
  })

  describe("editPost", () => {
    const edit = { intent: "editPost", postId: "post1", title: " Beans ", content: " 3 bags " }

    it("saves only the trimmed title and content", async () => {
      redirectsTo(await submit(edit), "/profile")
      expect(updateDoc).toHaveBeenCalledWith("posts/post1", { title: "Beans", content: "3 bags" })
    })

    it.each(["postId", "title", "content"])("asks for a missing %s", async (field) => {
      expect(await submit({ ...edit, [field]: "" })).toBe("Please fill in all fields")
      expect(updateDoc).not.toHaveBeenCalled()
    })

    it("reports a failed save", async () => {
      vi.mocked(updateDoc).mockRejectedValue(new Error("permission-denied"))
      vi.spyOn(console, "error").mockImplementation(() => {})
      expect(await submit(edit)).toBe("Could not save your post, please try again")
    })
  })

  describe("deletePost", () => {
    const remove = { intent: "deletePost", postId: "post1" }

    it.each([
      { type: "donation" },
      { type: "exchange" },
      { type: "request" },
      { type: "request", status: "open" },
      {},
    ])("deletes the post and its files (%o)", async (post) => {
      docs["posts/post1"] = { ...post, mediaPaths: ["posts/user1/post1/0", "posts/user1/post1/1"] }
      redirectsTo(await submit(remove), "/profile")
      expect(deleteDoc).toHaveBeenCalledWith("posts/post1")
      expect(vi.mocked(deleteObject).mock.calls.map(([path]) => path)).toEqual(["posts/user1/post1/0", "posts/user1/post1/1"])
    })

    it.each(["reserved", "completed"])("keeps a %s request", async (status) => {
      docs["posts/post1"] = { type: "request", status, mediaPaths: ["posts/user1/post1/0"] }
      expect(await submit(remove)).toMatch(/can't be deleted/)
      expect(deleteDoc).not.toHaveBeenCalled()
      expect(deleteObject).not.toHaveBeenCalled()
    })

    it("is done when the post is already gone", async () => {
      redirectsTo(await submit(remove), "/profile")
      expect(deleteDoc).not.toHaveBeenCalled()
    })

    it("keeps the files when the delete is refused", async () => {
      docs["posts/post1"] = { type: "request", mediaPaths: ["posts/user1/post1/0"] }
      vi.mocked(deleteDoc).mockRejectedValue(new Error("permission-denied"))
      vi.spyOn(console, "error").mockImplementation(() => {})
      expect(await submit(remove)).toBe("Could not delete your post, please try again")
      expect(deleteObject).not.toHaveBeenCalled()
    })

    it("still succeeds when a file can't be deleted, as it is swept later", async () => {
      docs["posts/post1"] = { type: "donation", mediaPaths: ["posts/user1/post1/0"] }
      vi.mocked(deleteObject).mockRejectedValue(new Error("unavailable"))
      redirectsTo(await submit(remove), "/profile")
    })
  })

  describe("block and unblock", () => {
    it("blocks the user whose profile this is", async () => {
      expect(await submit({ intent: "block" }, "user2")).toBeNull()
      expect(setDoc).toHaveBeenCalledWith("users/user1/blocked/user2", { createdAt: "now" })
    })

    it("unblocks the user whose profile this is", async () => {
      expect(await submit({ intent: "unblock" }, "user2")).toBeNull()
      expect(deleteDoc).toHaveBeenCalledWith("users/user1/blocked/user2")
    })

    it.each([undefined, "user1"])("does nothing on your own profile (%s)", async (uid) => {
      expect(await submit({ intent: "block" }, uid)).toBeNull()
      expect(setDoc).not.toHaveBeenCalled()
    })

    it("reports a failed update", async () => {
      vi.mocked(setDoc).mockRejectedValue(new Error("unavailable"))
      vi.spyOn(console, "error").mockImplementation(() => {})
      expect(await submit({ intent: "block" }, "user2")).toBe("Could not update, please try again")
    })
  })

  describe("profile details", () => {
    const details = { firstName: " Alice ", lastName: "Smith ", country: "Thailand", phoneNumber: " 080 " }

    it("saves the trimmed details without the email and updates the display name", async () => {
      redirectsTo(await submit({ ...details, email: "new@example.com" }), "/profile")
      expect(setDoc).toHaveBeenCalledWith("users/user1", { firstName: "Alice", lastName: "Smith", country: "Thailand", phoneNumber: "080" }, { merge: true })
      expect(updateProfile).toHaveBeenCalledWith(auth.currentUser, { displayName: "Alice Smith" })
    })

    it.each(["firstName", "lastName", "country", "phoneNumber"])("asks for a missing %s", async (field) => {
      expect(await submit({ ...details, [field]: "" })).toBe("Please fill in all fields")
      expect(setDoc).not.toHaveBeenCalled()
    })

    it("reports a failed save", async () => {
      vi.mocked(setDoc).mockRejectedValue(new Error("permission-denied"))
      vi.spyOn(console, "error").mockImplementation(() => {})
      expect(await submit(details)).toBe("Could not save your changes, please try again")
      expect(updateProfile).not.toHaveBeenCalled()
    })
  })
})
