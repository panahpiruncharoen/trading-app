import { distanceBetween, geohashForLocation, geohashQueryBounds } from "geofire-common"

export type Coordinates = { lat: number, lng: number }
// saved on posts; keep in sync with validLocation in firestore.rules
export type PostLocation = Coordinates & { geohash: string }

// the distances Near Me can search within
export const RadiusList = [5, 10, 25, 50, 100].map((km) => ({ label: `Within ${km} km`, value: km }))
export const DEFAULT_RADIUS = 25

const LOCATION_TIMEOUT = 10_000

// the message is shown to the user as it is
export class LocationError extends Error {}

function validCoordinates(lat: unknown, lng: unknown) {
  return typeof lat === "number" && typeof lng === "number" && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
}

// where the user is now; the browser asks for their permission the first time
export function getPosition(): Promise<Coordinates> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new LocationError("Your browser can't share your location"))
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
      (error) => reject(new LocationError(
        error.code === error.PERMISSION_DENIED
          ? "Location permission is off. Allow it in your browser settings and try again"
          : error.code === error.TIMEOUT
            ? "Finding your location took too long. Please try again"
            : "Your location isn't available right now. Check that location services are on and try again")),
      { timeout: LOCATION_TIMEOUT, maximumAge: 60_000 },
    )
  })
}

// anyone can read posts, so they only keep a position rounded to about 1 km, never the exact one
export function toPostLocation({ lat, lng }: Coordinates): PostLocation | null {
  if (!validCoordinates(lat, lng)) return null
  const round = (degrees: number) => Math.round(degrees * 100) / 100
  const rounded = { lat: round(lat), lng: round(lng) }
  return { ...rounded, geohash: geohashForLocation([rounded.lat, rounded.lng]) }
}

// null when the post has no usable location, like those made before locations existed
export function distanceTo(origin: Coordinates, location: unknown): number | null {
  const { lat, lng } = (location ?? {}) as Partial<Coordinates>
  if (!validCoordinates(lat, lng)) return null
  return distanceBetween([origin.lat, origin.lng], [lat!, lng!])
}

// the geohash ranges that cover the circle; they also cover some area outside it
export function geohashRanges(origin: Coordinates, radiusKm: number) {
  return geohashQueryBounds([origin.lat, origin.lng], radiusKm * 1000)
}

// post locations are rounded, so more detail than whole kilometers would be made up
export function formatDistance(km: number) {
  return km < 1 ? "Less than 1 km away" : `About ${Math.round(km)} km away`
}
