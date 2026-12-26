import { beforeEach, expect, it, vi } from "vitest"
import { getDownloadURL } from "firebase/storage"
import { getPostMedia } from "~/lib/post-media"

vi.mock("~/lib/firebase", () => ({ storage: {} }))
vi.mock("firebase/storage", () => ({
  ref: (_storage: unknown, path: string) => path,
  getDownloadURL: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(getDownloadURL).mockImplementation(async (path) => {
    if (String(path).includes("missing")) throw new Error("object-not-found")
    return `https://example.com/${path}`
  })
})

it("returns a url for every file, in order", async () => {
  expect(await getPostMedia(["a/0", "a/1"], ["image", "video"])).toEqual([
    { url: "https://example.com/a/0", type: "image" },
    { url: "https://example.com/a/1", type: "video" },
  ])
})

it("skips files that can't be found, keeping the others' types", async () => {
  expect(await getPostMedia(["a/0", "missing/1", "a/2"], ["image", "image", "video"])).toEqual([
    { url: "https://example.com/a/0", type: "image" },
    { url: "https://example.com/a/2", type: "video" },
  ])
})

it("returns nothing when there are no files", async () => {
  expect(await getPostMedia()).toEqual([])
})
