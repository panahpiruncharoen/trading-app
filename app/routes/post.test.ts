import { beforeEach, describe, expect, it, vi } from "vitest"
import { getDoc, setDoc } from "firebase/firestore"
import { deleteObject, uploadBytes } from "firebase/storage"
import { clientAction, clientLoader } from "~/routes/post"

const auth = vi.hoisted(() => ({ authStateReady: async () => {}, currentUser: null as { uid: string } | null }))

vi.mock("~/lib/firebase", () => ({
  auth,
  db: {},
  storage: {},
}))
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: (_db: unknown, _collection: string, id: string) => ({ id }),
  getDoc: vi.fn(),
  serverTimestamp: () => "now",
  setDoc: vi.fn(),
}))
vi.mock("firebase/storage", () => ({
  ref: (_storage: unknown, path: string) => path,
  uploadBytes: vi.fn(),
  deleteObject: vi.fn(),
}))

function image(name = "photo.png", size = 10, type = "image/png") {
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
    expect(await submit(valid, [...Array.from({ length: 5 }, () => image()), image("clip.mp4", 10, "video/mp4")]))
      .toBe("You can attach at most 5 photos and videos")
  })

  it("rejects files that aren't photos or videos, photos of 5 MB or more and videos of 20 MB or more", async () => {
    const problem = "Photos must be under 5 MB and videos under 20 MB"
    expect(await submit(valid, [image("notes.txt", 10, "text/plain")])).toBe(problem)
    // storage.rules only accepts files under the limits, so exactly the limit must be caught here too
    expect(await submit(valid, [image("big.png", 5 * 1024 * 1024)])).toBe(problem)
    expect(await submit(valid, [image("big.mp4", 20 * 1024 * 1024, "video/mp4")])).toBe(problem)
    expect(setDoc).not.toHaveBeenCalled()
  })

  it("accepts a video just under 20 MB and records which files are videos", async () => {
    redirectsTo(await submit(valid, [image(), image("clip.mp4", 20 * 1024 * 1024 - 1, "video/mp4")]), "/profile")
    expect(vi.mocked(uploadBytes).mock.calls.map(([path, , metadata]) => [path, metadata])).toEqual([
      ["posts/user1/post1/0", { contentType: "image/png" }],
      ["posts/user1/post1/1", { contentType: "video/mp4" }],
    ])
    expect(vi.mocked(setDoc).mock.calls[0][1]).toMatchObject({ mediaTypes: ["image", "video"] })
  })

  it("accepts 5 images just under 5 MB", async () => {
    redirectsTo(await submit(valid, Array.from({ length: 5 }, () => image("photo.png", 5 * 1024 * 1024 - 1))), "/profile")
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

  it("uploads images by index and creates the post", async () => {
    redirectsTo(await submit(valid, [image(), image()]), "/profile")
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

  it("ignores the empty file an empty input sends", async () => {
    redirectsTo(await submit(valid, [new File([], "")]), "/profile")
    expect(uploadBytes).not.toHaveBeenCalled()
    expect(vi.mocked(setDoc).mock.calls[0][1]).toMatchObject({ mediaPaths: [], mediaTypes: [] })
  })

  it("does nothing when the same request already created the post", async () => {
    vi.mocked(getDoc).mockResolvedValue({ exists: () => true, data: () => ({ uid: "user1" }) } as never)
    redirectsTo(await submit(valid, [image()]), "/profile")
    expect(uploadBytes).not.toHaveBeenCalled()
    expect(setDoc).not.toHaveBeenCalled()
  })

  it("deletes only the images it uploaded when the post can't be created", async () => {
    vi.mocked(uploadBytes)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(new Error("storage/unauthorized"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(await submit(valid, [image(), image()])).toBe("Could not create your post, please try again")
    expect(setDoc).not.toHaveBeenCalled()
    expect(vi.mocked(deleteObject).mock.calls.map(([path]) => path)).toEqual(["posts/user1/post1/0"])
  })

  it("deletes every uploaded image when the post itself can't be saved", async () => {
    vi.mocked(setDoc).mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(await submit(valid, [image(), image()])).toBe("Could not create your post, please try again")
    expect(vi.mocked(deleteObject).mock.calls.map(([path]) => path)).toEqual([
      "posts/user1/post1/0",
      "posts/user1/post1/1",
    ])
  })

  it("keeps the images when a repeat of the request created the post in the meantime", async () => {
    vi.mocked(getDoc)
      .mockResolvedValueOnce({ exists: () => false } as never)
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ uid: "user1" }) } as never)
    vi.mocked(setDoc).mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    redirectsTo(await submit(valid, [image()]), "/profile")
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
    expect(await submit(valid, [image()])).toBe("Could not create your post, please try again")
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
