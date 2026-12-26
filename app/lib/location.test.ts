import { afterEach, describe, expect, it, vi } from "vitest"
import { distanceTo, formatDistance, geohashRanges, getPosition, LocationError, toPostLocation } from "~/lib/location"

const bangkok = { lat: 13.7563, lng: 100.5018 }
const chiangMai = { lat: 18.7883, lng: 98.9853 }

afterEach(() => vi.unstubAllGlobals())

describe("toPostLocation", () => {
  it("only keeps the position to about 1 km", () => {
    expect(toPostLocation(bangkok)).toMatchObject({ lat: 13.76, lng: 100.5 })
    // the geohash must not give the exact position away either
    expect(toPostLocation(bangkok)?.geohash).toBe(toPostLocation({ lat: 13.76, lng: 100.5 })?.geohash)
  })

  it("rejects impossible positions", () => {
    expect(toPostLocation({ lat: 91, lng: 0 })).toBeNull()
    expect(toPostLocation({ lat: 0, lng: -181 })).toBeNull()
    expect(toPostLocation({ lat: NaN, lng: 0 })).toBeNull()
  })
})

describe("distanceTo", () => {
  it("measures kilometers", () => {
    expect(distanceTo(bangkok, bangkok)).toBe(0)
    expect(distanceTo(bangkok, chiangMai)).toBeGreaterThan(570)
    expect(distanceTo(bangkok, chiangMai)).toBeLessThan(595)
  })

  it("works across the 180th meridian", () => {
    expect(distanceTo({ lat: 0, lng: 179.95 }, { lat: 0, lng: -179.95 })).toBeCloseTo(11.1, 0)
  })

  it.each([undefined, null, {}, "Bangkok", { lat: "13", lng: 100 }, { lat: 13 }])("is null for %j", (location) => {
    expect(distanceTo(bangkok, location)).toBeNull()
  })
})

describe("geohashRanges", () => {
  it.each([5, 25, 100])("covers every post location up to %i km away", (radius) => {
    const ranges = geohashRanges(bangkok, radius)
    const step = Math.max(1, Math.floor(radius / 10)) / 100
    let inside = 0
    for (let lat = bangkok.lat - 1; lat <= bangkok.lat + 1; lat += step) {
      for (let lng = bangkok.lng - 1; lng <= bangkok.lng + 1; lng += step) {
        const location = toPostLocation({ lat, lng })!
        if (distanceTo(bangkok, location)! > radius) continue
        inside++
        expect(ranges.some(([start, end]) => location.geohash >= start && location.geohash <= end), location.geohash).toBe(true)
      }
    }
    expect(inside).toBeGreaterThan(50)
  })
})

it("formats distances in whole kilometers", () => {
  expect(formatDistance(0.4)).toBe("Less than 1 km away")
  expect(formatDistance(1.2)).toBe("About 1 km away")
  expect(formatDistance(24.6)).toBe("About 25 km away")
})

describe("getPosition", () => {
  function stub(getCurrentPosition: (...args: any[]) => void) {
    vi.stubGlobal("navigator", { geolocation: { getCurrentPosition } })
  }

  it("resolves to the user's coordinates", async () => {
    stub((success) => success({ coords: { latitude: 1, longitude: 2 } }))
    expect(await getPosition()).toEqual({ lat: 1, lng: 2 })
  })

  it.each([
    [1, /permission is off/],
    [2, /isn't available/],
    [3, /took too long/],
  ])("explains error code %i", async (code, message) => {
    stub((_success, failure) => failure({ code, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }))
    await expect(getPosition()).rejects.toThrow(message)
    await expect(getPosition()).rejects.toBeInstanceOf(LocationError)
  })

  it("explains browsers without location support", async () => {
    vi.stubGlobal("navigator", {})
    await expect(getPosition()).rejects.toThrow(/can't share/)
  })
})
