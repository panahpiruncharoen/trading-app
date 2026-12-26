import { beforeEach, describe, expect, it, vi } from "vitest"
import { getDoc, setDoc } from "firebase/firestore"
import { deleteObject, uploadBytes } from "firebase/storage"
import { clientAction, clientLoader } from "~/routes/post"

const auth = vi.hoisted(() => ({ authStateReady: async () => {}, currentUser: null as { uid: string } | null }))

const transaction = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }))

vi.mock("~/lib/firebase", () => ({
  auth,
  db: {},
  storage: {},
}))
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: (_db: unknown, _collection: string, id: string) => ({ id }),
  getDoc: vi.fn(),
  runTransaction: (_db: unknown, run: (t: typeof transaction) => unknown) => run(transaction),
  serverTimestamp: () => "now",
  setDoc: vi.fn(),
}))
vi.mock("firebase/storage", () => ({
  ref: (_storage: unknown, path: string) => path,
  uploadBytes: vi.fn(),
  deleteObject: vi.fn(),
}))

function file(name = "photo.png", size = 10, type = "image/png") {
  return new File([new Uint8Array(size)], name, { type })
}

function submit(fields: Record<string, string>, files: File[] = []) {
  const formData = new FormData()
  for (const [key, value] of Object.entries(fields)) formData.set(key, value)
  for (const file of files) formData.append("media", file)
  const request = new Request("http://localhost/post", { method: "POST", body: formData })
  return clientAction({ request } as Parameters<typeof clientAction>[0])
}

const valid = { title: "Rice", content: "2 bags of rice", type: "donation", postId: "post1" }

function redirectsTo(response: unknown, location: string) {
  expect(response).toBeInstanceOf(Response)
  expect((response as Response).headers.get("Location")).toBe(location)
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.currentUser = { uid: "user1" }
  vi.mocked(getDoc).mockResolvedValue({ exists: () => false } as never)
  transaction.get.mockResolvedValue({ data: () => undefined })
  vi.mocked(uploadBytes).mockResolvedValue({} as never)
  vi.mocked(setDoc).mockResolvedValue()
})

describe("post clientAction", () => {
  it("sends signed out users to the login page", async () => {
    auth.currentUser = null
    redirectsTo(await submit(valid), "/login")
  })

  it.each(["title", "content", "type"])("asks for a missing %s", async (field) => {
    expect(await submit({ ...valid, [field]: " " })).toBe("Please fill in all fields")
  })

  it("rejects an unknown post type", async () => {
    expect(await submit({ ...valid, type: "sale" })).toBe("Please fill in all fields")
  })

  it("rejects more than 5 photos and videos", async () => {
    expect(await submit(valid, [...Array.from({ length: 5 }, () => file()), file("clip.mp4", 10, "video/mp4")]))
      .toBe("You can attach at most 5 photos and videos")
  })

  it("rejects files that aren't photos or videos, photos of 5 MB or more and videos of 20 MB or more", async () => {
    const problem = "Photos must be under 5 MB and videos under 20 MB"
    expect(await submit(valid, [file("notes.txt", 10, "text/plain")])).toBe(problem)
    // storage.rules only accepts files under the limits, so exactly the limit must be caught here too
    expect(await submit(valid, [file("big.png", 5 * 1024 * 1024)])).toBe(problem)
    expect(await submit(valid, [file("big.mp4", 20 * 1024 * 1024, "video/mp4")])).toBe(problem)
    expect(setDoc).not.toHaveBeenCalled()
  })

  it("accepts a video just under 20 MB and records which files are videos", async () => {
    redirectsTo(await submit(valid, [file(), file("clip.mp4", 20 * 1024 * 1024 - 1, "video/mp4")]), "/profile")
    expect(vi.mocked(uploadBytes).mock.calls.map(([path, , metadata]) => [path, metadata])).toEqual([
      ["posts/user1/post1/0", { contentType: "image/png" }],
      ["posts/user1/post1/1", { contentType: "video/mp4" }],
    ])
    expect(vi.mocked(setDoc).mock.calls[0][1]).toMatchObject({ mediaTypes: ["image", "video"] })
  })

  it("accepts 5 images just under 5 MB", async () => {
    redirectsTo(await submit(valid, Array.from({ length: 5 }, () => file("photo.png", 5 * 1024 * 1024 - 1))), "/profile")
    expect(uploadBytes).toHaveBeenCalledTimes(5)
  })

  it("trims the title and content", async () => {
    await submit({ ...valid, title: "  Rice ", content: "\n2 bags of rice  " })
    expect(vi.mocked(setDoc).mock.calls[0][1]).toMatchObject({ title: "Rice", content: "2 bags of rice" })
  })

  it.each(["", "a/b"])("rejects the post id %j", async (postId) => {
    expect(await submit({ ...valid, postId })).toBe("Could not create your post, please try again")
    expect(setDoc).not.toHaveBeenCalled()
  })

  it("uploads photos and videos by index and creates the post", async () => {
    redirectsTo(await submit(valid, [file(), file()]), "/profile")
    expect(vi.mocked(uploadBytes).mock.calls.map(([path]) => path)).toEqual([
      "posts/user1/post1/0",
      "posts/user1/post1/1",
    ])
    expect(setDoc).toHaveBeenCalledWith({ id: "post1" }, {
      uid: "user1",
      type: "donation",
      title: "Rice",
      content: "2 bags of rice",
      mediaPaths: ["posts/user1/post1/0", "posts/user1/post1/1"],
      mediaTypes: ["image", "image"],
      timestamp: "now",
    })
  })

  it("saves the author's location, rounded so it isn't exact", async () => {
    redirectsTo(await submit({ ...valid, lat: "13.756331", lng: "100.501762" }), "/profile")
    expect(vi.mocked(setDoc).mock.calls[0][1]).toMatchObject({ location: { lat: 13.76, lng: 100.5, geohash: expect.any(String) } })
  })

  it.each<Record<string, string>>([{}, { lat: "13" }, { lat: "north", lng: "100" }, { lat: "91", lng: "0" }])("posts without a location when it is %j", async (location) => {
    redirectsTo(await submit({ ...valid, ...location }), "/profile")
    expect(vi.mocked(setDoc).mock.calls[0][1]).not.toHaveProperty("location")
  })

  it.each([
    ["starts a window with the first files", undefined, { windowStart: "now", count: 2 }],
    ["counts up within the window", { postId: "post0", files: 5, windowStart: "earlier", count: 48 }, { windowStart: "earlier", count: 50 }],
    ["tries a new window when they don't fit", { postId: "post0", files: 5, windowStart: "earlier", count: 49 }, { windowStart: "now", count: 2 }],
  ])("reserves the files before uploading them: %s", async (_, last, next) => {
    transaction.get.mockResolvedValue({ data: () => last })
    redirectsTo(await submit(valid, [file(), file()]), "/profile")
    expect(transaction.set).toHaveBeenCalledWith({ id: "user1" }, { postId: "post1", files: 2, ...next })
    expect(transaction.set.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(uploadBytes).mock.invocationCallOrder[0])
  })

  it("doesn't count the files again when the same post is retried", async () => {
    transaction.get.mockResolvedValue({ data: () => ({ postId: "post1", files: 2, windowStart: "earlier", count: 50 }) })
    redirectsTo(await submit(valid, [file(), file()]), "/profile")
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it("explains a refused reservation, without uploading or posting", async () => {
    transaction.get.mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(await submit(valid, [file()])).toMatch(/limit of 50 a day/)
    expect(uploadBytes).not.toHaveBeenCalled()
    expect(setDoc).not.toHaveBeenCalled()
  })

  it("reserves nothing for a post without files", async () => {
    redirectsTo(await submit(valid), "/profile")
    expect(transaction.get).not.toHaveBeenCalled()
  })

  it("ignores the empty file an empty input sends", async () => {
    redirectsTo(await submit(valid, [new File([], "")]), "/profile")
    expect(uploadBytes).not.toHaveBeenCalled()
    expect(vi.mocked(setDoc).mock.calls[0][1]).toMatchObject({ mediaPaths: [], mediaTypes: [] })
  })

  it("does nothing when the same request already created the post", async () => {
    vi.mocked(getDoc).mockResolvedValue({ exists: () => true, data: () => ({ uid: "user1" }) } as never)
    redirectsTo(await submit(valid, [file()]), "/profile")
    expect(uploadBytes).not.toHaveBeenCalled()
    expect(setDoc).not.toHaveBeenCalled()
  })

  it("deletes only the files it uploaded when the post can't be created", async () => {
    vi.mocked(uploadBytes)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(new Error("storage/unauthorized"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(await submit(valid, [file(), file()])).toBe("Could not create your post, please try again")
    expect(setDoc).not.toHaveBeenCalled()
    expect(vi.mocked(deleteObject).mock.calls.map(([path]) => path)).toEqual(["posts/user1/post1/0"])
  })

  it("deletes every uploaded file when the post itself can't be saved", async () => {
    vi.mocked(setDoc).mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(await submit(valid, [file(), file()])).toBe("Could not create your post, please try again")
    expect(vi.mocked(deleteObject).mock.calls.map(([path]) => path)).toEqual([
      "posts/user1/post1/0",
      "posts/user1/post1/1",
    ])
  })

  it("keeps the files when a repeat of the request created the post in the meantime", async () => {
    vi.mocked(getDoc)
      .mockResolvedValueOnce({ exists: () => false } as never)
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ uid: "user1" }) } as never)
    vi.mocked(setDoc).mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    redirectsTo(await submit(valid, [file()]), "/profile")
    expect(deleteObject).not.toHaveBeenCalled()
  })

  it("still creates the post when checking for an earlier copy fails", async () => {
    vi.mocked(getDoc).mockRejectedValueOnce(new Error("unavailable"))
    redirectsTo(await submit(valid), "/profile")
    expect(setDoc).toHaveBeenCalledOnce()
  })

  it("doesn't treat someone else's post with the same id as already posted", async () => {
    vi.mocked(getDoc).mockResolvedValue({ exists: () => true, data: () => ({ uid: "user2" }) } as never)
    vi.mocked(setDoc).mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(await submit(valid, [file()])).toBe("Could not create your post, please try again")
    expect(vi.mocked(deleteObject).mock.calls.map(([path]) => path)).toEqual(["posts/user1/post1/0"])
  })
})

describe("post clientLoader", () => {
  it("sends signed out users to the login page", async () => {
    auth.currentUser = null
    redirectsTo(await clientLoader(), "/login")
  })

  it("lets signed in users stay", async () => {
    expect(await clientLoader()).toBeUndefined()
  })
})
