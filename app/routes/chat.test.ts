import { beforeEach, describe, expect, it, vi } from "vitest"
import { getDoc } from "firebase/firestore"
import { clientAction, clientLoader } from "~/routes/chat"

const auth = vi.hoisted(() => ({ authStateReady: async () => {}, currentUser: null as { uid: string } | null }))
const batch = vi.hoisted(() => ({ set: vi.fn(), commit: vi.fn() }))
const transaction = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }))
const files = vi.hoisted(() => ({ uploadBytes: vi.fn(), deleteObject: vi.fn() }))

vi.mock("~/lib/firebase", () => ({ auth, db: {}, storage: {} }))
vi.mock("firebase/storage", () => ({
  ref: (_storage: unknown, path: string) => path,
  getDownloadURL: vi.fn(),
  ...files,
}))
vi.mock("firebase/firestore", () => ({
  // a new message doc has no path segments, so it shows up as "chats/new"
  collection: (_db: unknown, name: string) => name,
  doc: (parent: unknown, ...path: string[]) => typeof parent === "string"
    ? { path: `${parent}/new`, id: "new" }
    : { path: path.join("/"), id: path.at(-1) },
  getDoc: vi.fn(),
  onSnapshot: vi.fn(),
  query: vi.fn(),
  runTransaction: (_db: unknown, run: (t: typeof transaction) => unknown) => run(transaction),
  serverTimestamp: () => "now",
  where: vi.fn(),
  writeBatch: () => batch,
}))

function load(uid?: string) {
  return clientLoader({ params: { uid } } as unknown as Parameters<typeof clientLoader>[0])
}

function send(content: string, uid?: string, media?: File) {
  const formData = new FormData()
  formData.set("content", content)
  if (media) formData.set("media", media)
  const request = new Request("http://localhost/chat", { method: "POST", body: formData })
  return clientAction({ request, params: { uid } } as unknown as Parameters<typeof clientAction>[0])
}

function redirectsTo(response: unknown, location: string) {
  expect(response).toBeInstanceOf(Response)
  expect((response as Response).headers.get("Location")).toBe(location)
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.currentUser = { uid: "alice" }
  batch.commit.mockResolvedValue(undefined)
  transaction.get.mockResolvedValue({ data: () => undefined })
  files.uploadBytes.mockResolvedValue(undefined)
  files.deleteObject.mockResolvedValue(undefined)
})

// what each batch.set wrote, by path
function written() {
  return batch.set.mock.calls.map(([ref, data]) => [ref.path, data])
}

describe("chat clientLoader", () => {
  it("sends signed out users to the login page", async () => {
    auth.currentUser = null
    redirectsTo(await load("bob"), "/login")
  })

  it("doesn't open a chat with yourself", async () => {
    redirectsTo(await load("alice"), "/chat")
  })

  it("shows no partner when no chat is open", async () => {
    expect(await load()).toEqual({ partnerUid: null, partnerName: null })
    expect(getDoc).not.toHaveBeenCalled()
  })

  it("shows the partner's full name", async () => {
    vi.mocked(getDoc).mockResolvedValue({ data: () => ({ firstName: "Bob", lastName: "Jones" }) } as never)
    expect(await load("bob")).toEqual({ partnerUid: "bob", partnerName: "Bob Jones" })
  })

  it("names a partner without a profile as unknown", async () => {
    vi.mocked(getDoc).mockResolvedValue({ data: () => undefined } as never)
    expect(await load("bob")).toEqual({ partnerUid: "bob", partnerName: "Unknown user" })
  })
})

describe("chat clientAction", () => {
  it("sends signed out users to the login page", async () => {
    auth.currentUser = null
    redirectsTo(await send("hi", "bob"), "/login")
  })

  it("sends the trimmed message together with the rate limit update", async () => {
    expect(await send("  hi  ", "bob")).toEqual({ error: null })
    expect(written()).toEqual([
      ["chats/new", { chatId: "alicebob", content: "hi", from: "alice", to: "bob", timestamp: "now" }],
      ["rateLimits/alice", { lastMessageAt: "now" }],
    ])
    expect(batch.commit).toHaveBeenCalledOnce()
  })

  it.each([["an empty message", " ", "bob"], ["no open chat", "hi", undefined]])("sends nothing for %s", async (_, content, uid) => {
    expect(await send(content, uid)).toEqual({ error: null })
    expect(batch.commit).not.toHaveBeenCalled()
  })

  it("uploads a photo first, then sends it with the message, which may have no text", async () => {
    const photo = new File(["x"], "photo.jpg", { type: "image/jpeg" })
    expect(await send("", "bob", photo)).toEqual({ error: null })
    expect(files.uploadBytes).toHaveBeenCalledWith("chats/alice/bob/new", expect.any(File), { contentType: "image/jpeg" })
    expect(written()[0]).toEqual(["chats/new", {
      chatId: "alicebob", content: "", from: "alice", to: "bob", timestamp: "now",
      mediaPath: "chats/alice/bob/new", mediaType: "image",
    }])
    expect(files.uploadBytes.mock.invocationCallOrder[0]).toBeLessThan(batch.commit.mock.invocationCallOrder[0])
  })

  it.each([
    ["starts a window with the first one", undefined, { windowStart: "now", count: 1 }],
    ["counts up within the window", { windowStart: "earlier", count: 49 }, { windowStart: "earlier", count: 50 }],
    ["tries a new window once it is full", { windowStart: "earlier", count: 50 }, { windowStart: "now", count: 1 }],
  ])("reserves each upload before making it: %s", async (_, last, next) => {
    transaction.get.mockResolvedValue({ data: () => last })
    await send("", "bob", new File(["x"], "photo.jpg", { type: "image/jpeg" }))
    expect(transaction.set).toHaveBeenCalledWith(expect.objectContaining({ path: "chatUploads/alice" }), { to: "bob", messageId: "new", ...next })
    expect(transaction.set.mock.invocationCallOrder[0]).toBeLessThan(files.uploadBytes.mock.invocationCallOrder[0])
  })

  it("uploads nothing when the reservation is refused", async () => {
    transaction.get.mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const photo = new File(["x"], "photo.jpg", { type: "image/jpeg" })
    expect((await send("", "bob", photo) as { error: string }).error).toMatch(/^Message not sent/)
    expect(files.uploadBytes).not.toHaveBeenCalled()
    expect(batch.commit).not.toHaveBeenCalled()
  })

  it("refuses files that aren't media or are too large, without uploading", async () => {
    const pdf = new File(["x"], "doc.pdf", { type: "application/pdf" })
    expect((await send("", "bob", pdf) as { error: string }).error).toMatch(/Only photos and videos/)
    const big = new File([new Uint8Array(2 * 1024 * 1024)], "big.jpg", { type: "image/jpeg" })
    expect((await send("", "bob", big) as { error: string }).error).toMatch(/2 MB/)
    expect(files.uploadBytes).not.toHaveBeenCalled()
  })

  it("removes the uploaded file when the message is refused", async () => {
    batch.commit.mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const video = new File(["x"], "clip.mp4", { type: "video/mp4" })
    expect((await send("", "bob", video) as { error: string }).error).toMatch(/^Message not sent/)
    expect(files.deleteObject).toHaveBeenCalledWith("chats/alice/bob/new")
  })

  it("explains a rejected message", async () => {
    batch.commit.mockRejectedValue(new Error("permission-denied"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await send("hi", "bob") as { error: string }).error).toMatch(/^Message not sent/)
  })
})
