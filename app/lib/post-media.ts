import { getDownloadURL, ref } from "firebase/storage";
import { storage } from "~/lib/firebase"
import type { MediaType } from "~/lib/media"

export type PostMedia = { url: string, type: MediaType }

// mediaTypes[i] says whether the file at paths[i] is a photo or a video
// a file that is missing (e.g. its upload never finished) is skipped, so one bad file never breaks a page
export async function getPostMedia(paths: string[] = [], types: MediaType[] = []): Promise<PostMedia[]> {
  const urls = await Promise.allSettled(paths.map((path) => getDownloadURL(ref(storage, path))))
  return urls.flatMap((url, i) => url.status === "fulfilled"
    ? [{ url: url.value, type: types[i] }]
    : [])
}
