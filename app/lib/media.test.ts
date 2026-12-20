import { describe, expect, it } from "vitest"
import { fitWithin, mediaProblem, mediaTypeOf, needsReencode, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES } from "~/lib/media"

describe("mediaTypeOf", () => {
  it("tells photos and videos apart, and refuses anything else", () => {
    expect(mediaTypeOf("image/jpeg")).toBe("image")
    expect(mediaTypeOf("video/mp4")).toBe("video")
    expect(mediaTypeOf("application/pdf")).toBeNull()
    expect(mediaTypeOf("")).toBeNull()
  })
})

describe("mediaProblem", () => {
  it("accepts photos and videos under their limits, as storage.rules does", () => {
    expect(mediaProblem({ type: "image/jpeg", size: MAX_IMAGE_BYTES - 1 })).toBeNull()
    expect(mediaProblem({ type: "video/mp4", size: MAX_VIDEO_BYTES - 1 })).toBeNull()
  })

  it("explains files that are too large or not media", () => {
    expect(mediaProblem({ type: "image/jpeg", size: MAX_IMAGE_BYTES })).toMatch(/2 MB/)
    expect(mediaProblem({ type: "video/mp4", size: MAX_VIDEO_BYTES })).toMatch(/20 MB/)
    expect(mediaProblem({ type: "text/plain", size: 10 })).toMatch(/Only photos and videos/)
  })
})

describe("fitWithin", () => {
  it("scales the longest side down, keeping the aspect ratio", () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 })
    expect(fitWithin(1080, 1920, 1280)).toEqual({ width: 720, height: 1280 })
  })

  it("never scales up", () => {
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 })
  })

  it("rounds to even sizes for video", () => {
    expect(fitWithin(1001, 333, 1001, true)).toEqual({ width: 1002, height: 334 })
  })
})

describe("needsReencode", () => {
  const small = { width: 1280, height: 720, size: 5 * 1024 * 1024, duration: 60 }

  it("keeps a video that is already small and low bitrate", () => {
    expect(needsReencode(small)).toBe(false)
  })

  it("re-encodes a video that is too big, too sharp or too high bitrate", () => {
    expect(needsReencode({ ...small, width: 1920, height: 1080 })).toBe(true)
    expect(needsReencode({ ...small, size: 15 * 1024 * 1024, duration: 10 })).toBe(true)
    expect(needsReencode({ ...small, size: MAX_VIDEO_BYTES, duration: 1000 })).toBe(true)
  })
})
