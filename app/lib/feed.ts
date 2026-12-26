import {
  collection, doc, endAt, getDoc, getDocsFromServer, limit, orderBy, query, startAfter, startAt, where,
  type QueryDocumentSnapshot, type Timestamp,
} from "firebase/firestore"
import { db } from "~/lib/firebase"
import { fromSnapshot, getRequestStatus, isClosed, type RequestStatus } from "~/lib/donations"
import { getPostMedia, type PostMedia } from "~/lib/post-media"
import { distanceTo, geohashRanges, type Coordinates } from "~/lib/location"

export const BATCH_SIZE = 20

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
  // only set on Near Me results
  distanceKm?: number
}

export type FeedState = {
  posts: FeedPost[]
  // idle: more posts may be left; done: every post has been loaded
  status: "idle" | "loading" | "error" | "done"
}

// one list of posts that loads as you scroll
export type PostList = {
  loadMore: () => Promise<void>
  getState: () => FeedState
  subscribe: (listener: () => void) => () => void
}

// the home page's list, and searches that share what it has already read
export type Feed = PostList & {
  search: (text: string) => PostList
  near: (origin: Coordinates, radiusKm: number) => PostList
}

type Page = { docs: QueryDocumentSnapshot[], last: boolean }

// the words of a search, all of which a post must contain; empty when there is nothing to search for
export function getSearchTerms(text: string) {
  return text.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean)
}

// what is offered and wanted is written in the title and content, posts have no separate fields for them
export function matchesTerms(post: { title?: unknown, content?: unknown }, terms: string[]) {
  const text = `${post.title ?? ""}\n${post.content ?? ""}`.normalize("NFKC").toLowerCase()
  return terms.every((term) => text.includes(term))
}

// requests you already have an open gift for; you follow those from your donations instead
async function getGiftedPostIds(uid: string) {
  const gifts = await getDocsFromServer(query(collection(db, "donations"), where("giverUid", "==", uid)))
  return new Set(gifts.docs.map(fromSnapshot)
    .filter((donation) => !isClosed(donation.status))
    .map((donation) => donation.postId))
}

// the home page's posts, newest first, loaded one batch at a time
// uid is the signed in user, if any
export function createFeed(uid?: string): Feed {
  // read once and shared by every batch and search
  let gifted: Set<string> | undefined
  const usernames = new Map<string, Promise<string>>()
  // every batch read so far, so a search only reads posts that weren't loaded before it
  const pages: Promise<Page>[] = []
  // the last area read, so a smaller distance from the same position needs no new reads
  let area: { origin: Coordinates, radiusKm: number, docs: Promise<QueryDocumentSnapshot[]> } | undefined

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

  // batch number index of all posts, newest first; the one before it must have been read already
  function getPage(index: number): Promise<Page> {
    pages[index] ??= readPage(pages[index - 1]).catch((error) => {
      // a failed batch is forgotten, so a retry asks again
      delete pages[index]
      throw error
    })
    return pages[index]
  }

  async function readPage(previous?: Promise<Page>): Promise<Page> {
    // the last post read, including hidden ones, so the next batch starts right after it
    const cursor = (await previous)?.docs.at(-1)
    // getDocs would answer from its empty cache when offline, which looks like the end of the list
    const { docs } = await getDocsFromServer(query(collection(db, "posts"), orderBy("timestamp", "desc"),
      ...(cursor ? [startAfter(cursor)] : []), limit(BATCH_SIZE)))
    return { docs, last: docs.length < BATCH_SIZE }
  }

  // every post in the area; posts without a location have no geohash, so they are never read here
  function getArea(origin: Coordinates, radiusKm: number) {
    if (area?.origin === origin && area.radiusKm >= radiusKm) return area.docs
    const docs = Promise.all(geohashRanges(origin, radiusKm).map(([start, end]) =>
      getDocsFromServer(query(collection(db, "posts"), orderBy("location.geohash"), startAt(start), endAt(end)))))
      .then((ranges) => [...new Map(ranges.flatMap((range) => range.docs).map((post) => [post.id, post])).values()])
    const read = { origin, radiusKm, docs }
    area = read
    docs.catch(() => { if (area === read) area = undefined })
    return docs
  }

  function createList(
    getPage: (index: number) => Promise<Page>,
    matches: (post: QueryDocumentSnapshot) => boolean = () => true,
    getDistance?: (post: QueryDocumentSnapshot) => number,
  ): PostList {
    let state: FeedState = { posts: [], status: "idle" }
    let nextPage = 0
    const listeners = new Set<() => void>()

    function setState(next: FeedState) {
      state = next
      listeners.forEach((listener) => listener())
    }

    // never rejects: a failure is kept in the state, and calling this again retries the same batch
    // a batch can add no posts when all of them are hidden from this user or don't match the search
    async function loadMore() {
      if (state.status === "loading" || state.status === "done") return
      setState({ ...state, status: "loading" })
      try {
        const [page, giftedIds] = await Promise.all([
          getPage(nextPage),
          gifted ?? (uid ? getGiftedPostIds(uid) : new Set<string>()),
        ])
        gifted = giftedIds
        const loaded = new Set(state.posts.map((post) => post.id))
        // your own posts are on your profile page instead; requests that are reserved for someone's
        // accepted gift or already completed take no more offers, so nobody sees them here
        const posts = await Promise.all(page.docs.filter((post) => post.data().uid !== uid
          && getRequestStatus(post.data()) === "open"
          && !giftedIds.has(post.id)
          && !loaded.has(post.id)
          && matches(post)).map(async (post) => ({
            ...await toFeedPost(post),
            ...(getDistance && { distanceKm: getDistance(post) }),
          })))
        nextPage++
        setState({ posts: [...state.posts, ...posts], status: page.last ? "done" : "idle" })
      } catch (error) {
        console.error(error)
        setState({ ...state, status: "error" })
      }
    }

    return {
      loadMore,
      getState: () => state,
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
  }

  return {
    ...createList(getPage),

    // posts containing every word, newest first
    // firestore can't search inside text, so batches are read and matched here until the screen is full
    search(text) {
      const terms = getSearchTerms(text)
      return createList(getPage, (post) => matchesTerms(post.data(), terms))
    },

    // posts within the radius, nearest first
    // sorting needs the whole area at once, but authors and photos are still only loaded a batch at a time
    near(origin, radiusKm) {
      const distance = (post: QueryDocumentSnapshot) => distanceTo(origin, post.data().location) ?? Infinity
      return createList(async (index) => {
        const sorted = (await getArea(origin, radiusKm))
          .map((post) => ({ post, km: distance(post) }))
          .filter(({ km }) => km <= radiusKm)
          .sort((a, b) => a.km - b.km)
          .map(({ post }) => post)
        const end = (index + 1) * BATCH_SIZE
        return { docs: sorted.slice(end - BATCH_SIZE, end), last: end >= sorted.length }
      }, undefined, distance)
    },
  }
}
