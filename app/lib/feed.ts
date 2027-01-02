import {
  collection, doc, getDoc, getDocsFromServer, limit, orderBy, query, startAfter, where,
  type QueryDocumentSnapshot, type Timestamp,
} from "firebase/firestore"
import { db } from "~/lib/firebase"
import { fromSnapshot, getRequestStatus, isClosed, type RequestStatus } from "~/lib/donations"
import { getPostMedia, type PostMedia } from "~/lib/post-media"

export const BATCH_SIZE = 20
// batches loaded in a row without the end of the list leaving the screen, before asking to continue;
// otherwise a long run of hidden posts would be read, and billed, on every visit
export const MAX_AUTO_LOADS = 3

export type FeedPost = {
  id: string
  uid: string
  type?: string
  status: RequestStatus
  title: string
  content: string
  timestamp: Timestamp
  media: PostMedia[]
  username: string
}

export type FeedState = {
  posts: FeedPost[]
  // idle: more posts may be left; paused: the same, but only loadMore continues;
  // done: every post has been loaded
  status: "idle" | "paused" | "loading" | "error" | "done"
}

export type Feed = ReturnType<typeof createFeed>

// requests you already have an open gift for; you follow those from your donations instead
async function getGiftedPostIds(uid: string) {
  const gifts = await getDocsFromServer(query(collection(db, "donations"), where("giverUid", "==", uid)))
  return new Set(gifts.docs.map(fromSnapshot)
    .filter((donation) => !isClosed(donation.status))
    .map((donation) => donation.postId))
}

// the home page's posts, newest first, loaded one batch at a time
// uid is the signed in user, if any; a feed is only valid for that user, so the home page
// makes a new one when someone signs in or out
export function createFeed(uid?: string) {
  let state: FeedState = { posts: [], status: "idle" }
  // the last post read, including hidden ones, so the next batch starts right after it
  let cursor: QueryDocumentSnapshot | undefined
  // read once and shared by every batch
  let gifted: Set<string> | undefined
  // batches loaded by reportEnd since the end of the list was last off the screen
  let autoLoads = 0
  const usernames = new Map<string, Promise<string>>()
  const listeners = new Set<() => void>()

  function setState(next: FeedState) {
    state = next
    listeners.forEach((listener) => listener())
  }

  // each author is looked up once, even if they wrote several posts
  function getUsername(author: string) {
    let username = usernames.get(author)
    if (!username) {
      username = getDoc(doc(db, "users", author)).then((user) =>
        `${user.data()?.firstName ?? ""} ${user.data()?.lastName ?? ""}`.trim())
      usernames.set(author, username)
      // a failed lookup is forgotten, so a retry asks again
      username.catch(() => usernames.delete(author))
    }
    return username
  }

  async function toFeedPost(post: QueryDocumentSnapshot): Promise<FeedPost> {
    const data = post.data()
    // posts always have mediaPaths and mediaTypes, the defaults only keep a malformed one from breaking the page
    const media = await getPostMedia(data.mediaPaths, data.mediaTypes)
    // users can only be read when signed in, see firestore.rules
    const username = uid ? await getUsername(data.uid) : "Member"
    return {
      id: post.id,
      uid: data.uid,
      type: data.type,
      status: getRequestStatus(data),
      title: data.title,
      content: data.content,
      timestamp: data.timestamp,
      media,
      username,
    }
  }

  // never rejects: a failure is kept in the state, and calling this again retries the same batch
  // a batch can add no posts when all of them are hidden from this user
  async function loadBatch() {
    if (state.status === "loading" || state.status === "done") return
    setState({ ...state, status: "loading" })
    try {
      // getDocs would answer from its empty cache when offline, which looks like the end of the list
      const [batch, giftedIds] = await Promise.all([
        // requests that are reserved for someone's accepted gift or already completed take no more
        // offers, so they are never read; needs the index in firestore.indexes.json
        getDocsFromServer(query(collection(db, "posts"), where("status", "==", "open"), orderBy("timestamp", "desc"),
          ...(cursor ? [startAfter(cursor)] : []), limit(BATCH_SIZE))),
        gifted ?? (uid ? getGiftedPostIds(uid) : new Set<string>()),
      ])
      gifted = giftedIds
      const loaded = new Set(state.posts.map((post) => post.id))
      // your own posts are on your profile page instead
      const posts = await Promise.all(batch.docs.filter((post) => post.data().uid !== uid
        && !giftedIds.has(post.id)
        && !loaded.has(post.id)).map(toFeedPost))
      cursor = batch.docs.at(-1) ?? cursor
      setState({
        posts: [...state.posts, ...posts],
        status: batch.docs.length < BATCH_SIZE ? "done" : "idle",
      })
    } catch (error) {
      console.error(error)
      setState({ ...state, status: "error" })
    }
  }

  // for the first batch and the buttons, which allow another run of automatic batches
  function loadMore() {
    autoLoads = 0
    return loadBatch()
  }

  // called with whether the end of the list is on or near the screen
  async function reportEnd(near: boolean) {
    if (!near) {
      autoLoads = 0
      return
    }
    if (state.status !== "idle") return
    if (autoLoads >= MAX_AUTO_LOADS) {
      setState({ ...state, status: "paused" })
      return
    }
    autoLoads++
    await loadBatch()
  }

  return {
    uid,
    loadMore,
    reportEnd,
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
