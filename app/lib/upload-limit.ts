import { serverTimestamp, type DocumentData } from "firebase/firestore"

// files a user can upload per window of at least a day, counted apart for chats and posts
// keep in sync with countsUploads in firestore.rules
export const MAX_UPLOADS = 50

// what a reservation in /chatUploads or /postUploads counts after adding this many files to the last one;
// when they don't fit, a new window is tried, which the rules refuse until a day has passed
export function countUploads(last: DocumentData | undefined, files: number) {
  return last && last.count + files <= MAX_UPLOADS
    ? { windowStart: last.windowStart, count: last.count + files }
    : { windowStart: serverTimestamp(), count: files }
}
